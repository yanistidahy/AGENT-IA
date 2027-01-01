import type { AgentSettings, CampaignChoice } from "@/lib/api/acquisition/agents";
import type { ItemRecord } from "@/lib/api/acquisition/items";
import type { ReportRecord } from "@/lib/api/acquisition/report";
import type { RunRecord } from "@/lib/api/acquisition/runner";

export { BUTTON, FIELD, PRIMARY, QUIET, send, type Feedback } from "@/components/linkedin/shared";

export interface AcquisitionState {
  readonly agents: readonly AgentSettings[];
  readonly campaigns: readonly CampaignChoice[];
  readonly items: { readonly pending: readonly ItemRecord[]; readonly recent: readonly ItemRecord[] };
  readonly runs: readonly RunRecord[];
  readonly reports: readonly ReportRecord[];
}

export type { AgentSettings, CampaignChoice, ItemRecord, ReportRecord, RunRecord };

export const OUTCOME_LABELS: Record<string, string> = {
  running: "En cours",
  ok: "Fait",
  empty: "Rien à faire",
  skipped: "Passé",
  failed: "Échec",
};

const TIME = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatTime(iso: string): string {
  return TIME.format(new Date(iso));
}
