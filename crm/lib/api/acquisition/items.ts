import "server-only";
import { prisma } from "../../db";
import { contactTitle } from "../../domain/contact-identity";
import { isAgentSlug, type AgentSlug, type ItemStatus } from "../../domain/acquisition";
import { executeCallItem } from "./calls";
import { executeEnrollItem } from "./enroll";
import { executeReplyItem } from "./replies";

export interface ItemRecord {
  readonly id: string;
  readonly agentSlug: AgentSlug;
  readonly day: string;
  readonly contactId: string;
  readonly contactName: string;
  readonly companyName: string;
  readonly phone: string;
  readonly status: ItemStatus;
  readonly reason: string;
  readonly detail: string;
}

function toStatus(value: string): ItemStatus {
  return value === "done" || value === "dismissed" || value === "failed" ? value : "proposed";
}

/** Les propositions en attente, puis les dernières décidées — l'écran montre les deux. */
export async function listItems(): Promise<{ pending: ItemRecord[]; recent: ItemRecord[] }> {
  const include = {
    contact: { select: { firstName: true, lastName: true, phone: true, company: { select: { name: true } } } },
  } as const;
  const [pending, recent] = await Promise.all([
    prisma.acquisitionItem.findMany({ where: { status: "proposed" }, orderBy: { createdAt: "asc" }, take: 200, include }),
    prisma.acquisitionItem.findMany({
      where: { status: { not: "proposed" } },
      orderBy: { decidedAt: "desc" },
      take: 20,
      include,
    }),
  ]);
  const shape = (row: (typeof pending)[number]): ItemRecord[] =>
    isAgentSlug(row.agentSlug)
      ? [
          {
            id: row.id,
            agentSlug: row.agentSlug,
            day: row.day,
            contactId: row.contactId,
            contactName: contactTitle(row.contact),
            companyName: row.contact.company?.name ?? "",
            phone: row.contact.phone,
            status: toStatus(row.status),
            reason: row.reason,
            detail: row.detail,
          },
        ]
      : [];
  return { pending: pending.flatMap(shape), recent: recent.flatMap(shape) };
}

export type DecideOutcome =
  | { readonly ok: true; readonly status: ItemStatus; readonly detail: string }
  | { readonly ok: false; readonly status: 404 | 409; readonly message: string };

/**
 * « Valider » ou « Écarter » une proposition.
 *
 * Le passage de `proposed` à autre chose est **réclamé** par un `updateMany`
 * conditionné : deux clics simultanés n'exécutent pas deux fois. Écartée, une
 * personne ne revient pas dans cette campagne — l'unicité de la proposition le
 * garantit.
 */
export async function decideItem(
  id: string,
  action: "accept" | "dismiss",
  category?: string,
): Promise<DecideOutcome> {
  const item = await prisma.acquisitionItem.findUnique({ where: { id }, select: { agentSlug: true, status: true } });
  if (item === null) return { ok: false, status: 404, message: "Proposition introuvable." };
  if (item.status !== "proposed") return { ok: false, status: 409, message: "Cette proposition est déjà traitée." };

  if (action === "dismiss") {
    const claimed = await prisma.acquisitionItem.updateMany({
      where: { id, status: "proposed" },
      data: { status: "dismissed", detail: "Écartée.", decidedAt: new Date() },
    });
    if (claimed.count === 0) return { ok: false, status: 409, message: "Cette proposition est déjà traitée." };
    return { ok: true, status: "dismissed", detail: "Écartée." };
  }

  // La réservation : `decidedAt` posé, le statut reste `proposed` jusqu'au résultat.
  const claimed = await prisma.acquisitionItem.updateMany({
    where: { id, status: "proposed", decidedAt: null },
    data: { decidedAt: new Date() },
  });
  if (claimed.count === 0) return { ok: false, status: 409, message: "Cette proposition est déjà en cours." };

  try {
    const result =
      item.agentSlug === "calls"
        ? await executeCallItem(id)
        : item.agentSlug === "replies"
          ? await executeReplyItem(id, category)
          : await executeEnrollItem(id);
    return { ok: true, status: result.status, detail: result.detail };
  } catch (error) {
    // Une panne ne doit pas laisser la proposition réservée pour toujours.
    await prisma.acquisitionItem.updateMany({ where: { id, status: "proposed" }, data: { decidedAt: null } });
    throw error;
  }
}
