import "server-only";
import { prisma } from "../../db";
import { enrollSelection } from "../campaigns";
import { resolveSelectionIds } from "../contact-selection";
import { optedOut, TERMINAL_LIFECYCLES } from "../../domain/lost";
import { filterKeeps } from "../../domain/step-variants";
import { itemScope, remainingToday } from "../../domain/acquisition";
import type { AgentSettings } from "./agents";
import type { AgentWork } from "./work";

/**
 * **L'agent d'inscription : il alimente une campagne, il n'envoie rien.**
 *
 * Il relit la sélection **enregistrée** de la campagne — avec les fonctions de
 * /contacts, par `resolveSelectionIds` — et retient les fiches que l'inscription
 * n'écarterait pas : une adresse, pas d'opposition, pas de fiche close, retenue
 * par le filtre de groupes, jamais inscrite à cette séquence (même retirée :
 * quelqu'un qu'on a retiré l'a été exprès), jamais proposée à cette campagne
 * (même écartée : « non » reste « non »).
 *
 * L'inscription elle-même passe par `enrollSelection`, **la seule porte** — le
 * refus lemlist du jalon 111 et les garde-fous d'envoi s'appliquent donc sans
 * copie. Les départs se composent au passage du matin et la première étape
 * reste manuelle (jalon 45) : aucun message ne part de cet agent.
 */
export async function runEnroll(agent: AgentSettings, day: string): Promise<AgentWork> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: agent.campaignId },
    include: { sequence: { select: { id: true, active: true } } },
  });
  if (campaign === null) return { outcome: "failed", produced: 0, detail: "La campagne choisie n'existe plus." };
  if (campaign.archivedAt !== null) return { outcome: "skipped", produced: 0, detail: "La campagne est archivée." };
  if (campaign.sequence === null) return { outcome: "skipped", produced: 0, detail: "La campagne n'a pas de séquence." };
  if (!campaign.sequence.active) return { outcome: "skipped", produced: 0, detail: "La campagne est en pause." };
  /*
    Une sélection vide se lirait « tous les contacts » : c'est exactement ce
    qu'un agent ne doit jamais décider seul.
  */
  if (campaign.selection.trim() === "") {
    return { outcome: "skipped", produced: 0, detail: "La campagne n'a pas de sélection enregistrée." };
  }

  const scope = itemScope("enroll", day, campaign.id);
  const doneToday = await prisma.acquisitionItem.count({ where: { agentSlug: "enroll", day } });
  const room = remainingToday(agent.dailyCap, doneToday);
  if (room === 0) return { outcome: "empty", produced: 0, detail: "Plafond du jour déjà atteint." };

  const resolved = await resolveSelectionIds(campaign.selection);
  if (!resolved.ok) return { outcome: "failed", produced: 0, detail: resolved.message };

  const [enrolled, proposed, contacts] = await Promise.all([
    prisma.sequenceEnrollment.findMany({
      where: { sequenceId: campaign.sequence.id, contactId: { in: resolved.ids } },
      select: { contactId: true },
    }),
    prisma.acquisitionItem.findMany({
      where: { agentSlug: "enroll", scope, contactId: { in: resolved.ids } },
      select: { contactId: true },
    }),
    prisma.contact.findMany({
      where: { id: { in: resolved.ids } },
      select: { id: true, email: true, lifecycle: true, lostReason: true, contactGroup: true, groupSetBy: true },
    }),
  ]);
  const skip = new Set([...enrolled, ...proposed].map((row) => row.contactId));
  const byId = new Map(contacts.map((contact) => [contact.id, contact]));
  const terminal = TERMINAL_LIFECYCLES as readonly string[];

  const picked: string[] = [];
  for (const id of resolved.ids) {
    if (picked.length >= room) break;
    const contact = byId.get(id);
    if (contact === undefined || skip.has(id)) continue;
    if (contact.email.trim() === "" || optedOut(contact) || terminal.includes(contact.lifecycle)) continue;
    if (!filterKeeps(campaign.groupFilter, contact.contactGroup, contact.groupSetBy)) continue;
    picked.push(id);
  }
  if (picked.length === 0) return { outcome: "empty", produced: 0, detail: "Personne de nouveau dans la sélection." };

  const reason = `Dans la sélection de « ${campaign.name} »`;
  await prisma.acquisitionItem.createMany({
    data: picked.map((contactId) => ({ agentSlug: "enroll", scope, day, contactId, reason, refId: campaign.id })),
    skipDuplicates: true,
  });

  if (agent.mode === "propose") {
    return { outcome: "ok", produced: picked.length, detail: `${picked.length} à valider pour « ${campaign.name} ».` };
  }

  const items = await prisma.acquisitionItem.findMany({
    where: { agentSlug: "enroll", scope, contactId: { in: picked }, status: "proposed" },
    select: { id: true },
  });
  let done = 0;
  for (const item of items) {
    if ((await executeEnrollItem(item.id)).status === "done") done += 1;
  }
  return { outcome: "ok", produced: done, detail: `${done} inscrits à « ${campaign.name} ».` };
}

/**
 * Inscrit la personne d'une proposition — par l'agent en mode « agir », ou par
 * le bouton « Valider ». La même fonction pour les deux, donc le même refus.
 */
export async function executeEnrollItem(itemId: string): Promise<{ status: "done" | "failed"; detail: string }> {
  const item = await prisma.acquisitionItem.findUnique({ where: { id: itemId } });
  if (item === null) return { status: "failed", detail: "Proposition introuvable." };
  const campaign = await prisma.campaign.findUnique({ where: { id: item.refId }, select: { selection: true } });
  if (campaign === null) return settle(itemId, "failed", "La campagne n'existe plus.");

  const result = await enrollSelection(item.refId, campaign.selection, [item.contactId]);
  if (!result.ok) return settle(itemId, "failed", result.message);
  const { outcome } = result;
  if (outcome.enrolled === 1) return settle(itemId, "done", "Inscrit.");
  if (outcome.already === 1) return settle(itemId, "done", "Déjà inscrit.");
  if (outcome.outOfGroup === 1) return settle(itemId, "failed", "Hors du filtre de groupes de la campagne.");
  return settle(itemId, "failed", outcome.refusedReasons.join(" ; ") || "Inscription refusée.");
}

async function settle(
  itemId: string,
  status: "done" | "failed",
  detail: string,
): Promise<{ status: "done" | "failed"; detail: string }> {
  await prisma.acquisitionItem.update({
    where: { id: itemId },
    data: { status, detail: detail.slice(0, 500), decidedAt: new Date() },
  });
  return { status, detail };
}
