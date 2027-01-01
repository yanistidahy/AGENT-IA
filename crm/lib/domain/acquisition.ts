/**
 * **La machine d'acquisition (jalon 120) : les règles, sans base ni horloge.**
 *
 * Trois agents sans coût d'API sont livrés — l'inscription en campagne, la liste
 * d'appels, le rapport quotidien. Trois autres (sourcing, enrichissement, tri des
 * réponses) attendent des décisions qui ne sont pas les nôtres : le fournisseur
 * de sourcing, la lecture du corps des réponses, le plafond mensuel d'API. Ils
 * figurent dans `PENDING_AGENTS` pour que l'écran dise ce qui manque, et nulle
 * part ailleurs.
 *
 * Trois garde-fous tiennent la machine, et chacun vit ici :
 * - **éteint par défaut, et un plafond vide ne produit rien** : aucun volume
 *   n'est décidé à la place de l'utilisateur ;
 * - **proposer avant d'agir** : le mode par défaut prépare, l'utilisateur valide ;
 * - **trois échecs de suite éteignent l'agent** en disant pourquoi.
 */

export const AGENT_SLUGS = ["enroll", "replies", "calls", "report"] as const;
export type AgentSlug = (typeof AGENT_SLUGS)[number];

export const AGENT_MODES = ["propose", "auto"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const RUN_OUTCOMES = ["running", "ok", "empty", "skipped", "failed"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

export const ITEM_STATUSES = ["proposed", "done", "dismissed", "failed"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export function isAgentSlug(value: string): value is AgentSlug {
  return (AGENT_SLUGS as readonly string[]).includes(value);
}

export interface AgentInfo {
  readonly slug: AgentSlug;
  readonly title: string;
  readonly does: string;
  /** L'agent écrit-il des propositions à valider ? Le rapport, non : il constate. */
  readonly proposes: boolean;
  /** Le plafond a-t-il un sens ? Le rapport n'en a pas. */
  readonly capped: boolean;
}

export const AGENT_INFO: Record<AgentSlug, AgentInfo> = {
  enroll: {
    slug: "enroll",
    title: "Inscription en campagne",
    does: "Chaque matin de semaine, prend dans la sélection enregistrée de la campagne les fiches pas encore inscrites.",
    proposes: true,
    capped: true,
  },
  replies: {
    slug: "replies",
    title: "Tri des réponses",
    does: "Chaque matin de semaine, lit dans la boîte les réponses email pas encore classées et propose une catégorie, avec la phrase qui la justifie. Un appel au modèle par réponse, compté dans Réglages → Coûts.",
    proposes: true,
    capped: true,
  },
  calls: {
    slug: "calls",
    title: "Liste d'appels",
    does: "Chaque matin de semaine, propose d'appeler les prospects chauds qui ont un numéro et aucun appel ouvert.",
    proposes: true,
    capped: true,
  },
  report: {
    slug: "report",
    title: "Rapport quotidien",
    does: "Chaque matin, fige les chiffres de la veille tels que le Pilotage les compte, et ce que chaque agent a fait.",
    proposes: false,
    capped: false,
  },
};

/** Ce qui n'est pas construit, et la décision qui le débloquerait. */
export const PENDING_AGENTS: readonly { readonly title: string; readonly waits: string }[] = [
  { title: "Sourcing", waits: "le choix d'un fournisseur de fiches (et son coût)" },
  { title: "Enrichissement", waits: "un plafond mensuel d'API relevé" },
];

/** Après ce nombre d'échecs de suite, l'agent s'éteint. */
export const MAX_AGENT_FAILURES = 3;

/** La borne du plafond qu'on peut saisir — une garde de saisie, pas un volume conseillé. */
export const CAP_INPUT_MAX = 500;

export interface AgentSettingsLike {
  readonly enabled: boolean;
  readonly dailyCap: number | null;
  readonly campaignId: string;
}

/**
 * Pourquoi un agent ne tourne pas — `null` s'il peut tourner.
 *
 * La même question sert l'écran (« Ne tourne pas : … ») et le passage planifié ;
 * deux réponses auraient fini par annoncer un agent prêt qui ne fait rien.
 */
export function notReadyReason(slug: AgentSlug, agent: AgentSettingsLike): string | null {
  if (!agent.enabled) return "Éteint.";
  if (AGENT_INFO[slug].capped && (agent.dailyCap === null || agent.dailyCap <= 0)) {
    return "Aucun plafond quotidien fixé : l'agent ne fait rien tant que vous n'en avez pas choisi un.";
  }
  if (slug === "enroll" && agent.campaignId === "") return "Aucune campagne choisie.";
  return null;
}

/** Combien il reste à produire aujourd'hui, après ce qui l'a déjà été. */
export function remainingToday(cap: number | null, alreadyToday: number): number {
  if (cap === null || cap <= 0) return 0;
  return Math.max(0, cap - alreadyToday);
}

/**
 * Après un passage : le compteur d'échecs, et l'extinction au troisième.
 *
 * Un passage réussi remet le compteur à zéro — « de suite » est la règle, pas
 * « au total » : trois pannes réparties sur un mois ne disent rien.
 */
export function afterRun(
  failures: number,
  failed: boolean,
  detail: string,
): { readonly failures: number; readonly stop: string | null } {
  if (!failed) return { failures: 0, stop: null };
  const next = failures + 1;
  if (next < MAX_AGENT_FAILURES) return { failures: next, stop: null };
  return {
    failures: next,
    stop: `Éteint après ${MAX_AGENT_FAILURES} échecs de suite. Dernier : ${detail}`.slice(0, 500),
  };
}

/** La portée de l'unicité d'une proposition. Voir `AcquisitionItem.scope`. */
export function itemScope(slug: AgentSlug, day: string, campaignId: string): string {
  return slug === "enroll" ? `campaign:${campaignId}` : `day:${day}`;
}

/** La clé de la tâche d'appel : une par personne et par jour, garantie par la base. */
export function callTaskKey(contactId: string, day: string): string {
  return `acq-call:${contactId}:${day}`;
}

/** Le jour de Paris d'avant, `AAAA-MM-JJ` → `AAAA-MM-JJ`. */
export function previousDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const at = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (date ?? 1) - 1, 12));
  return at.toISOString().slice(0, 10);
}

/** Midi UTC du jour donné : un instant sûrement dans ce jour de Paris. */
export function noonOf(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

/* --------------------------------------------------------------- le rapport */

export interface ReportFigure {
  readonly label: string;
  readonly count: number;
}

export interface AgentActivity {
  readonly title: string;
  readonly line: string;
}

/**
 * Le texte du rapport : des chiffres reçus, **aucun calculé ici**.
 *
 * Les nombres viennent de `metricResult` du Pilotage — la garde de source
 * l'exige. Ce qui se compose ici est de la mise en forme : si un nombre du
 * rapport différait de celui du Pilotage pour la même journée, il y aurait deux
 * définitions, et c'est l'écart que les jalons 49 et 78 ont payé.
 */
export function composeReport(
  dayLabel: string,
  figures: readonly ReportFigure[],
  activity: readonly AgentActivity[],
): string {
  const lines = [`Journée du ${dayLabel}`, ""];
  for (const figure of figures) lines.push(`${figure.label} : ${figure.count}`);
  if (activity.length > 0) {
    lines.push("", "Les agents");
    for (const entry of activity) lines.push(`${entry.title} : ${entry.line}`);
  }
  return lines.join("\n");
}

/** Une ligne d'activité, à partir de ce que le journal des passages dit. */
export function activityLine(runs: readonly { readonly outcome: string; readonly produced: number; readonly detail: string }[]): string {
  if (runs.length === 0) return "aucun passage.";
  const last = runs[runs.length - 1];
  if (last === undefined) return "aucun passage.";
  if (last.outcome === "failed") return `échec — ${last.detail}`;
  if (last.outcome === "skipped") return last.detail;
  const produced = runs.map((run) => run.produced).reduce((sum, value) => sum + value, 0);
  return produced === 0 ? "rien à faire." : `${produced} ${produced > 1 ? "lignes produites" : "ligne produite"}.`;
}

/** Une personne proposée à l'appel ne l'est plus pendant ce nombre de jours. */
export const CALL_REPROPOSE_DAYS = 7;

/** Le samedi et le dimanche d'un jour de Paris (`AAAA-MM-JJ`). */
export function isWeekendDay(day: string): boolean {
  const weekday = noonOf(day).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/** Les jours que couvre le rapport : après le dernier rapporté, jusqu'à hier, sept au plus. */
export function reportSpan(today: string, lastReported: string | null): { readonly from: string; readonly to: string } {
  const to = previousDay(today);
  let from = to;
  for (let step = 1; step < 7; step += 1) {
    const candidate = previousDay(from);
    if (lastReported === null || candidate <= lastReported) break;
    from = candidate;
  }
  return { from, to };
}
