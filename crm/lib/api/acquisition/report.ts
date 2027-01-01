import "server-only";
import { prisma } from "../../db";
import { pilotageView } from "../pilotage-view";
import type { Metric } from "../../domain/pilotage";
import {
  activityLine,
  AGENT_INFO,
  composeReport,
  noonOf,
  reportSpan,
  type AgentActivity,
  type ReportFigure,
} from "../../domain/acquisition";
import type { AgentWork } from "./work";

/**
 * Les chiffres du rapport, **dans l'ordre de l'entonnoir**.
 *
 * Ce sont des noms de métriques du Pilotage, pas des définitions : chacun est
 * demandé à `pilotageView().metric()`, la porte par laquelle passent les cinq
 * écrans. Le rapport d'un jour et le Pilotage ouvert sur ce jour disent donc le
 * même nombre, par construction.
 */
export const REPORT_METRICS: readonly Metric[] = [
  "messages",
  "new_contacted",
  "replies",
  "positive",
  "replies_uncategorised",
  "demos_sent",
  "qualified",
];

const DAY_LABEL = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  weekday: "long",
  day: "numeric",
  month: "long",
});

function spanLabel(from: string, to: string): string {
  const last = DAY_LABEL.format(noonOf(to));
  return from === to ? last : `${DAY_LABEL.format(noonOf(from))} au ${last}`;
}

/** Le rapport des jours écoulés depuis le dernier : un par matin, jamais deux pour le même jour. */
export async function runReport(day: string, now: Date): Promise<AgentWork> {
  const last = await prisma.acquisitionReport.findFirst({ orderBy: { toDay: "desc" }, select: { toDay: true } });
  const span = reportSpan(day, last?.toDay ?? null);
  if (last !== null && last.toDay >= span.to) {
    return { outcome: "empty", produced: 0, detail: "La veille est déjà rapportée." };
  }

  const view = await pilotageView(new URLSearchParams({ periode: "libre", du: span.from, au: span.to }), now);
  const figures: ReportFigure[] = REPORT_METRICS.map((name) => {
    const result = view.metric(name);
    return { label: result.label, count: result.count };
  });

  const runs = await prisma.acquisitionRun.findMany({
    where: { day: { gte: span.from, lte: span.to }, agentSlug: { in: ["enroll", "replies", "calls"] } },
    orderBy: { startedAt: "asc" },
    select: { agentSlug: true, outcome: true, produced: true, detail: true },
  });
  const activity: AgentActivity[] = (["enroll", "replies", "calls"] as const).map((slug) => ({
    title: AGENT_INFO[slug].title,
    line: activityLine(runs.filter((run) => run.agentSlug === slug)),
  }));

  const body = composeReport(spanLabel(span.from, span.to), figures, activity);
  try {
    await prisma.acquisitionReport.create({ data: { fromDay: span.from, toDay: span.to, body } });
  } catch (error) {
    // Deux passages simultanés : l'unicité de `toDay` a tranché, l'autre a écrit.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return { outcome: "empty", produced: 0, detail: "La veille est déjà rapportée." };
    }
    throw error;
  }
  return { outcome: "ok", produced: 1, detail: `Rapport du ${spanLabel(span.from, span.to)}.` };
}

export interface ReportRecord {
  readonly id: string;
  readonly fromDay: string;
  readonly toDay: string;
  readonly body: string;
  readonly createdAt: string;
}

export async function listReports(limit = 7): Promise<ReportRecord[]> {
  const rows = await prisma.acquisitionReport.findMany({ orderBy: { toDay: "desc" }, take: limit });
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}
