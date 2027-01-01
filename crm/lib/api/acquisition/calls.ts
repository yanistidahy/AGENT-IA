import "server-only";
import { prisma } from "../../db";
import { readHotProspects } from "../hot-prospects";
import { ownerOrDefault } from "../automation";
import { optedOut } from "../../domain/lost";
import { contactTitle } from "../../domain/contact-identity";
import { parisDayRange } from "../../domain/mailbox-cap";
import { callTaskKey, CALL_REPROPOSE_DAYS, itemScope, remainingToday } from "../../domain/acquisition";
import type { AgentSettings } from "./agents";
import type { AgentWork } from "./work";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Ce que l'écran dit à côté du nom : la règle du jalon 92, sans rien y ajouter. */
const HOT_REASON = "Prospect chaud : une réponse, un clic ou un passage en Qualifié ces 14 derniers jours";

/**
 * **L'agent d'appels : il prépare la liste, il n'appelle personne.**
 *
 * Les candidats sont **les prospects chauds**, lus par `readHotProspects` — la
 * même fonction que le lien de /taches et que `/contacts?chauds=1` : une
 * seconde définition aurait fini par proposer des gens que la liste ne montre
 * pas. Ne restent que ceux qui ont un numéro, pas d'opposition, aucun appel
 * ouvert, et qui n'ont pas été proposés ces sept derniers jours.
 *
 * Valider crée une tâche de type « appel » : elle tombe dans l'onglet
 * « Appels » de /taches, qui existe déjà, avec son bouton « Appelé ».
 */
export async function runCalls(agent: AgentSettings, day: string, now: Date): Promise<AgentWork> {
  const doneToday = await prisma.acquisitionItem.count({ where: { agentSlug: "calls", day } });
  const room = remainingToday(agent.dailyCap, doneToday);
  if (room === 0) return { outcome: "empty", produced: 0, detail: "Plafond du jour déjà atteint." };

  const hot = await readHotProspects(now);
  if (hot.ids.length === 0) return { outcome: "empty", produced: 0, detail: "Aucun prospect chaud." };

  const since = new Date(now.getTime() - CALL_REPROPOSE_DAYS * DAY_MS);
  const [contacts, openCalls, recent] = await Promise.all([
    prisma.contact.findMany({
      where: { id: { in: [...hot.ids] }, phone: { not: "" } },
      select: { id: true, lostReason: true },
      orderBy: [{ lastEmailAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
    }),
    prisma.task.findMany({
      where: { contactId: { in: [...hot.ids] }, kind: "appel", done: false },
      select: { contactId: true },
    }),
    prisma.acquisitionItem.findMany({
      where: { agentSlug: "calls", contactId: { in: [...hot.ids] }, createdAt: { gte: since } },
      select: { contactId: true },
    }),
  ]);
  const skip = new Set([...openCalls.map((row) => row.contactId), ...recent.map((row) => row.contactId)]);
  const picked = contacts
    .filter((contact) => !skip.has(contact.id) && !optedOut(contact))
    .slice(0, room)
    .map((contact) => contact.id);
  if (picked.length === 0) return { outcome: "empty", produced: 0, detail: "Aucun prospect chaud à appeler de nouveau." };

  const scope = itemScope("calls", day, "");
  await prisma.acquisitionItem.createMany({
    data: picked.map((contactId) => ({ agentSlug: "calls", scope, day, contactId, reason: HOT_REASON })),
    skipDuplicates: true,
  });

  if (agent.mode === "propose") {
    return { outcome: "ok", produced: picked.length, detail: `${picked.length} appels à valider.` };
  }
  const items = await prisma.acquisitionItem.findMany({
    where: { agentSlug: "calls", scope, contactId: { in: picked }, status: "proposed" },
    select: { id: true },
  });
  for (const item of items) await executeCallItem(item.id, now);
  return { outcome: "ok", produced: items.length, detail: `${items.length} appels ajoutés à /taches.` };
}

/**
 * Crée la tâche d'appel d'une proposition. `autoKey` la rend unique par
 * personne et par jour : valider deux fois ne crée pas deux tâches.
 */
export async function executeCallItem(itemId: string, now = new Date()): Promise<{ status: "done" | "failed"; detail: string }> {
  return prisma.$transaction(async (tx) => {
    const item = await tx.acquisitionItem.findUnique({
      where: { id: itemId },
      include: { contact: { select: { id: true, firstName: true, lastName: true, owner: true, companyId: true } } },
    });
    if (item === null) return { status: "failed" as const, detail: "Proposition introuvable." };
    const owner = await ownerOrDefault(tx, item.contact.owner);
    const title = `Appeler ${contactTitle(item.contact)}`;
    const task = await tx.task.upsert({
      where: { autoKey: callTaskKey(item.contactId, item.day) },
      create: {
        autoKey: callTaskKey(item.contactId, item.day),
        auto: true,
        kind: "appel",
        title,
        due: parisDayRange(now).start,
        priority: "haute",
        owner,
        contactId: item.contactId,
        companyId: item.contact.companyId,
      },
      update: {},
      select: { id: true },
    });
    await tx.acquisitionItem.update({
      where: { id: itemId },
      data: { status: "done", detail: "Tâche d'appel créée.", refId: task.id, decidedAt: now },
    });
    return { status: "done" as const, detail: "Tâche d'appel créée." };
  });
}
