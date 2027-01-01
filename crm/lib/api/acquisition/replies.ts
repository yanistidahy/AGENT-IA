import "server-only";
import { prisma } from "../../db";
import { triageReply } from "../../agents/reply-triage";
import { setReplyCategory } from "../reply-category";
import { budgetRefusal } from "../usage";
import { isReplyCategory, replyCategoryLabel } from "../../domain/outreach";
import { remainingToday } from "../../domain/acquisition";
import { activityIdOfReplyEvent, replyScope } from "../../domain/reply-triage";
import { replyTextFromSource, verifiedQuote } from "../../domain/reply-text";
import { readReplySources } from "./reply-source";
import type { AgentSettings } from "./agents";
import type { AgentWork } from "./work";

/** Réponses examinées au plus par passage avant le plafond : une borne de lecture. */
const CANDIDATE_WINDOW = 200;

interface Candidate {
  readonly eventId: string;
  readonly contactId: string;
  readonly messageId: string;
  readonly mailboxId: string;
}

/**
 * Les réponses email **relevées par la boîte** (jalon 41) et jamais classées.
 *
 * Une réponse consignée à la main, venue de lemlist ou de LinkedIn n'a pas de
 * message dans la boîte : elle n'entre pas ici. Une réponse déjà passée au tri
 * a sa ligne (`reply:<événement>`), quel qu'en soit le sort : **elle ne repart
 * jamais au modèle**, donc rien ne se paie deux fois.
 */
async function readCandidates(room: number): Promise<Candidate[]> {
  const events = await prisma.outreachEvent.findMany({
    where: {
      type: "reply_received",
      channel: "email",
      source: "crm",
      replyCategory: "",
      contactId: { not: null },
      externalId: { startsWith: "activity-reply:" },
    },
    orderBy: { occurredAt: "desc" },
    take: CANDIDATE_WINDOW,
    select: { id: true, contactId: true, externalId: true },
  });
  if (events.length === 0) return [];

  const seen = await prisma.acquisitionItem.findMany({
    where: { agentSlug: "replies", scope: { in: events.map((event) => replyScope(event.id)) } },
    select: { scope: true },
  });
  const done = new Set(seen.map((row) => row.scope));
  const fresh = events.filter((event) => !done.has(replyScope(event.id)));

  const activityIds = fresh.flatMap((event) => {
    const id = activityIdOfReplyEvent(event.externalId);
    return id === null ? [] : [id];
  });
  const replies = await prisma.emailReply.findMany({
    where: { activityId: { in: activityIds } },
    select: { activityId: true, replyMessageId: true, emailSend: { select: { mailboxId: true } } },
  });
  const byActivity = new Map(replies.map((reply) => [reply.activityId ?? "", reply]));

  const picked: Candidate[] = [];
  for (const event of fresh) {
    if (picked.length >= room) break;
    const reply = byActivity.get(activityIdOfReplyEvent(event.externalId) ?? "");
    if (reply === undefined || event.contactId === null) continue;
    picked.push({
      eventId: event.id,
      contactId: event.contactId,
      messageId: reply.replyMessageId,
      mailboxId: reply.emailSend?.mailboxId ?? "",
    });
  }
  return picked;
}

async function createItem(
  candidate: Candidate,
  day: string,
  fields: { status: "proposed" | "failed"; reason: string; detail: string },
): Promise<string | null> {
  try {
    const row = await prisma.acquisitionItem.create({
      data: {
        agentSlug: "replies",
        scope: replyScope(candidate.eventId),
        day,
        contactId: candidate.contactId,
        refId: candidate.eventId,
        status: fields.status,
        reason: fields.reason,
        detail: fields.detail.slice(0, 500),
        ...(fields.status === "failed" ? { decidedAt: new Date() } : {}),
      },
      select: { id: true },
    });
    return row.id;
  } catch {
    // Un autre passage l'a déjà prise : la contrainte d'unicité fait son travail.
    return null;
  }
}

export async function runReplies(agent: AgentSettings, day: string): Promise<AgentWork> {
  const doneToday = await prisma.acquisitionItem.count({ where: { agentSlug: "replies", day } });
  const room = remainingToday(agent.dailyCap, doneToday);
  if (room === 0) return { outcome: "empty", produced: 0, detail: "Plafond du jour déjà atteint." };

  const candidates = await readCandidates(room);
  if (candidates.length === 0) return { outcome: "empty", produced: 0, detail: "Aucune réponse à classer." };

  // Plafond mensuel atteint : on ne lit même pas la boîte. Un corps ne se lit
  // que s'il va réellement être trié.
  const refusal = await budgetRefusal();
  if (refusal !== null) return { outcome: "skipped", produced: 0, detail: refusal };

  const read = await readReplySources(candidates);
  if (read.error !== null) return { outcome: "failed", produced: 0, detail: read.error };

  let proposed = 0;
  let classified = 0;
  let manual = 0;
  let stop: AgentWork | null = null;

  for (const candidate of candidates) {
    const source = read.sources.get(candidate.messageId);
    const text = source === undefined ? "" : replyTextFromSource(source);
    if (text === "") {
      // Pas d'appel au modèle : il n'y a rien à lui montrer.
      const why = source === undefined ? "Message introuvable dans la boîte de réception" : "Corps du message illisible";
      await createItem(candidate, day, { status: "failed", reason: "", detail: `${why} : à classer à la main.` });
      manual += 1;
      continue;
    }

    const triage = await triageReply(text);
    if (!triage.ok) {
      stop = triage.budget
        ? { outcome: "skipped", produced: proposed + classified, detail: triage.message }
        : { outcome: "failed", produced: proposed + classified, detail: triage.message };
      break;
    }
    const verdict = triage.verdict;
    if (verdict.kind !== "category") {
      const detail =
        verdict.kind === "unclear" ? "Classement incertain : à classer à la main." : "Réponse du modèle illisible : à classer à la main.";
      await createItem(candidate, day, { status: "failed", reason: "", detail });
      manual += 1;
      continue;
    }

    const quote = verifiedQuote(verdict.quote, text);
    const id = await createItem(candidate, day, { status: "proposed", reason: verdict.category, detail: quote });
    if (id === null) continue;
    if (agent.mode === "auto") {
      if ((await executeReplyItem(id)).status === "done") classified += 1;
    } else {
      proposed += 1;
    }
  }

  if (stop !== null) return stop;
  const parts = [
    proposed > 0 ? `${proposed} à valider` : "",
    classified > 0 ? `${classified} classée${classified > 1 ? "s" : ""}` : "",
    manual > 0 ? `${manual} à classer à la main` : "",
  ].filter((part) => part !== "");
  return {
    outcome: parts.length === 0 ? "empty" : "ok",
    produced: proposed + classified,
    detail: parts.length === 0 ? "Rien de nouveau." : `${parts.join(", ")}.`,
  };
}

/**
 * Pose la catégorie par **la seule écriture** des catégories (`setReplyCategory`).
 *
 * `category` remplace la proposition quand l'utilisateur l'a changée avant de
 * valider. Une réponse classée à la main entre-temps **n'est pas écrasée**. Dans
 * tous les cas l'extrait gardé pour l'écran est effacé : la décision prise, il
 * n'a plus d'usage.
 */
export async function executeReplyItem(
  itemId: string,
  category?: string,
): Promise<{ status: "done" | "failed"; detail: string }> {
  const item = await prisma.acquisitionItem.findUnique({ where: { id: itemId } });
  if (item === null) return { status: "failed", detail: "Proposition introuvable." };
  const chosen = category ?? item.reason;
  if (!isReplyCategory(chosen)) return settle(itemId, "failed", "Catégorie inconnue.");

  const event = await prisma.outreachEvent.findUnique({ where: { id: item.refId }, select: { replyCategory: true } });
  if (event === null) return settle(itemId, "failed", "La réponse n'existe plus.");
  if (event.replyCategory !== "") {
    return settle(itemId, "done", `Déjà classée à la main (« ${replyCategoryLabel(event.replyCategory)} »).`);
  }
  const result = await setReplyCategory(item.refId, chosen);
  return result.ok ? settle(itemId, "done", result.message, chosen) : settle(itemId, "failed", result.message);
}

async function settle(
  itemId: string,
  status: "done" | "failed",
  detail: string,
  reason?: string,
): Promise<{ status: "done" | "failed"; detail: string }> {
  await prisma.acquisitionItem.update({
    where: { id: itemId },
    data: { status, detail: detail.slice(0, 500), decidedAt: new Date(), ...(reason !== undefined ? { reason } : {}) },
  });
  return { status, detail };
}
