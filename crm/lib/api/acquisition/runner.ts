import "server-only";
import { prisma } from "../../db";
import { parisDayKey } from "../../domain/mailbox-cap";
import { afterRun, isWeekendDay, notReadyReason, type AgentSlug } from "../../domain/acquisition";
import { claimDay, readAgent } from "./agents";
import { runCalls } from "./calls";
import { runEnroll } from "./enroll";
import { runReplies } from "./replies";
import { runReport } from "./report";
import type { AgentWork } from "./work";

export interface RunSummary {
  readonly slug: AgentSlug;
  readonly outcome: AgentWork["outcome"] | "not_ready" | "already" | "busy";
  readonly produced: number;
  readonly detail: string;
}

/**
 * Un seul passage à la fois par agent, dans ce processus.
 *
 * Deux clics sur « Lancer maintenant » liraient le même « déjà produit
 * aujourd'hui » et dépasseraient ensemble le plafond. L'unicité de la base
 * empêche déjà la même personne d'être proposée deux fois ; ce verrou empêche
 * le plafond d'être franchi.
 */
const busy = new Set<AgentSlug>();

async function work(slug: AgentSlug, day: string, now: Date): Promise<AgentWork> {
  const agent = await readAgent(slug);
  switch (slug) {
    case "enroll":
      return runEnroll(agent, day);
    case "replies":
      return runReplies(agent, day);
    case "calls":
      return runCalls(agent, day, now);
    case "report":
      return runReport(day, now);
  }
}

/**
 * **Le moteur d'un agent** : vérifier, réserver, journaliser, exécuter, compter.
 *
 * Le passage s'écrit **avant** de s'exécuter (`running`) puis se complète : un
 * processus tué au milieu laisse une ligne « en cours » visible, pas un trou.
 * Trois échecs de suite éteignent l'agent avec la cause.
 */
export async function runAgent(
  slug: AgentSlug,
  options: { readonly manual: boolean; readonly now?: Date },
): Promise<RunSummary> {
  const now = options.now ?? new Date();
  const day = parisDayKey(now);
  const agent = await readAgent(slug);

  const notReady = notReadyReason(slug, agent);
  if (notReady !== null) return { slug, outcome: "not_ready", produced: 0, detail: notReady };
  if (!options.manual && isWeekendDay(day)) {
    return { slug, outcome: "not_ready", produced: 0, detail: "Pas de passage le week-end." };
  }
  if (busy.has(slug)) return { slug, outcome: "busy", produced: 0, detail: "Un passage est déjà en cours." };
  busy.add(slug);

  try {
    if (!options.manual && !(await claimDay(slug, day))) {
      return { slug, outcome: "already", produced: 0, detail: "Déjà passé ce matin." };
    }

    const run = await prisma.acquisitionRun.create({ data: { agentSlug: slug, day, manual: options.manual } });
    let result: AgentWork;
    try {
      result = await work(slug, day, now);
    } catch (error) {
      console.error(`[acquisition] ${slug} :`, error);
      result = { outcome: "failed", produced: 0, detail: "Erreur interne pendant le passage (voir les journaux du serveur)." };
    }

    await prisma.acquisitionRun.update({
      where: { id: run.id },
      data: { outcome: result.outcome, produced: result.produced, detail: result.detail.slice(0, 500), finishedAt: new Date() },
    });
    const next = afterRun(agent.failures, result.outcome === "failed", result.detail);
    await prisma.acquisitionAgent.update({
      where: { slug },
      data: {
        failures: next.failures,
        ...(next.stop !== null ? { enabled: false, stoppedReason: next.stop } : {}),
      },
    });
    return { slug, ...result };
  } finally {
    busy.delete(slug);
  }
}

/**
 * **Le passage du matin**, appelé par `/api/cron/daily` derrière le drapeau.
 *
 * Le rapport d'abord (il décrit la veille, avant que les agents du jour ne
 * s'ajoutent au journal), puis l'inscription — avant la composition des
 * départs, pour que les inscrits du jour aient leur brouillon ce matin —, puis
 * le tri des réponses, puis les appels. Chaque agent a son propre `try` : l'échec de l'un n'arrête pas
 * les autres.
 */
const MORNING_ORDER: readonly AgentSlug[] = ["report", "enroll", "replies", "calls"];

export async function runMorningAgents(now = new Date()): Promise<RunSummary[]> {
  const summaries: RunSummary[] = [];
  for (const slug of MORNING_ORDER) {
    try {
      summaries.push(await runAgent(slug, { manual: false, now }));
    } catch (error) {
      console.error(`[acquisition] ${slug} :`, error);
      summaries.push({ slug, outcome: "failed", produced: 0, detail: "Le passage n'a pas pu démarrer." });
    }
  }
  return summaries;
}

export interface RunRecord {
  readonly id: string;
  readonly agentSlug: string;
  readonly day: string;
  readonly manual: boolean;
  readonly startedAt: string;
  readonly outcome: string;
  readonly produced: number;
  readonly detail: string;
}

export async function listRuns(limit = 30): Promise<RunRecord[]> {
  const rows = await prisma.acquisitionRun.findMany({ orderBy: { startedAt: "desc" }, take: limit });
  return rows.map((row) => ({
    id: row.id,
    agentSlug: row.agentSlug,
    day: row.day,
    manual: row.manual,
    startedAt: row.startedAt.toISOString(),
    outcome: row.outcome,
    produced: row.produced,
    detail: row.detail,
  }));
}
