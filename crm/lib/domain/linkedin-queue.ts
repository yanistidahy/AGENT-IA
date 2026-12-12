import { parisDayKey } from "./mailbox-cap";
import { fold } from "./text";

/**
 * **La file LinkedIn du jour : qui, dans quel ordre, et pourquoi.**
 *
 * Plus aucun outil n'envoie d'invitation ni de message LinkedIn à la place de
 * l'utilisateur : les DM partent de sa main. Ce module décide seulement **qui
 * mérite un brouillon aujourd'hui**, et le dit en une phrase sur chaque ligne.
 *
 * Trois règles structurent tout, et aucune ne se règle ici :
 *
 * 1. **le plafond est celui de l'utilisateur.** Vide par défaut, et tant qu'il
 *    est vide il n'y a ni brouillon ni appel au modèle. Ce module ne connaît
 *    aucune valeur « raisonnable » ;
 * 2. **l'ordre est celui du brief** : nouvelles relations pas encore
 *    remerciées, puis partenaires, puis prospects jamais contactés sur
 *    LinkedIn ;
 * 3. **personne n'entre deux fois.** Quelqu'un à qui un message LinkedIn est
 *    déjà parti, ou qui a déjà une ligne ouverte, n'est plus candidat.
 *
 * Pur, sans Prisma : l'horloge est injectée.
 */

export const QUEUE_KINDS = ["dm", "comment"] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

export const QUEUE_REASONS = ["new_connection", "partner", "prospect", "manual", "comment"] as const;
export type QueueReason = (typeof QUEUE_REASONS)[number];

/**
 * L'état de la ligne : ce que l'utilisateur en a fait. `posting` et
 * `uncertain` n'existent que pour un commentaire publié par l'API (jalon 119) :
 * réclamée avant l'appel, puis incertaine si l'appel n'a pas dit s'il avait
 * publié. Une ligne incertaine n'est **jamais** retentée.
 */
export const QUEUE_STATES = ["open", "sent", "skipped", "published", "posting", "uncertain"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

/** L'état du texte : ce que le serveur en pense. */
export const DRAFT_STATES = ["pending", "ready", "flagged", "failed"] as const;
export type DraftState = (typeof DRAFT_STATES)[number];

export const DRAFT_STATE_LABELS: Readonly<Record<DraftState, string>> = {
  pending: "Rédaction en cours",
  ready: "Prêt",
  flagged: "À corriger",
  failed: "Rédaction échouée",
};

/** Les cycles de vie à qui l'on n'écrit pas un premier message de prospection. */
const NOT_PROSPECTS: readonly string[] = ["Client", "Ancien Client", "Perdu"];

export interface QueueCandidateInput {
  readonly contactId: string;
  readonly lifecycle: string;
  readonly tag: string;
  /** La fiche s'oppose au démarchage (`optedOut`, jalon 10). */
  readonly optedOut: boolean;
  /** Date de connexion lue dans l'export LinkedIn, si la relation y figure. */
  readonly connectedOn: Date | null;
  /** La relation est attestée : export importé, ou invitation acceptée au journal. */
  readonly connected: boolean;
  /** Un message LinkedIn lui est déjà parti (journal du jalon 109). */
  readonly messaged: boolean;
  /** Une ligne DM l'attend déjà, ou a déjà été traitée. */
  readonly queued: boolean;
}

export interface QueueCandidate {
  readonly contactId: string;
  readonly reason: Exclude<QueueReason, "manual" | "comment">;
  readonly reasonText: string;
  readonly mustThank: boolean;
}

const DAY_MS = 86_400_000;

/**
 * Nombre de jours **calendaires** entre la connexion et aujourd'hui à Paris,
 * jamais négatif.
 *
 * L'export ne donne qu'une date, rangée à midi UTC par `parseConnectedOn` : son
 * jour UTC est donc le jour de l'export. Compter des tranches de 24 h depuis ce
 * midi faisait dire « il y a 2 jours » le matin à une relation du 9 lue le 12
 * (défaut du jalon 118, trouvé par la recette lancée avant midi).
 */
export function daysSince(connectedOn: Date, now: Date): number {
  const [year, month, day] = parisDayKey(now).split("-").map(Number);
  const today = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  const connected = Date.UTC(connectedOn.getUTCFullYear(), connectedOn.getUTCMonth(), connectedOn.getUTCDate());
  return Math.max(0, Math.round((today - connected) / DAY_MS));
}

/**
 * La relation est-elle assez récente pour être remerciée d'abord ?
 *
 * Borne **incluse** : à 14 jours réglés, une relation de 14 jours se remercie
 * encore. Sans date lisible, la réponse est non — on ne remercie pas d'une
 * connexion dont on ignore l'âge.
 */
export function isRecentConnection(connectedOn: Date | null, now: Date, thanksDays: number): boolean {
  if (connectedOn === null) return false;
  return daysSince(connectedOn, now) <= thanksDays;
}

/**
 * Un partenaire, tel que le CRM peut le reconnaître aujourd'hui.
 *
 * Il n'existe pas de champ « partenaire » : la marque est l'étiquette ou le
 * cycle de vie, tous deux libres et réglables. On lit donc le mot, plié, dans
 * l'un ou l'autre — « Partenaire », « partenaires », « Partenaire potentiel ».
 */
export function isPartner(contact: { readonly lifecycle: string; readonly tag: string }): boolean {
  return fold(contact.lifecycle).includes("partenaire") || fold(contact.tag).includes("partenaire");
}

function ageLabel(days: number): string {
  if (days === 0) return "aujourd'hui";
  if (days === 1) return "hier";
  return `il y a ${days} jours`;
}

/**
 * Range les candidats du jour, dans l'ordre du brief.
 *
 * À l'intérieur d'un groupe, l'ordre est **déterministe** : la connexion la
 * plus récente d'abord, puis l'identifiant. Un rejeu du même travail doit
 * proposer les mêmes personnes — c'est ce qui rend « exactement trois
 * brouillons, même après rejeu » vérifiable.
 */
export function rankCandidates(
  inputs: readonly QueueCandidateInput[],
  now: Date,
  thanksDays: number,
): QueueCandidate[] {
  const eligible = inputs.filter(
    (input) => !input.optedOut && !input.messaged && !input.queued && input.lifecycle !== "Perdu",
  );

  const byRecency = (a: QueueCandidateInput, b: QueueCandidateInput) => {
    const left = a.connectedOn?.getTime() ?? 0;
    const right = b.connectedOn?.getTime() ?? 0;
    if (left !== right) return right - left;
    return a.contactId < b.contactId ? -1 : a.contactId > b.contactId ? 1 : 0;
  };

  const fresh: QueueCandidate[] = [];
  const partners: QueueCandidate[] = [];
  const prospects: QueueCandidate[] = [];

  for (const input of [...eligible].sort(byRecency)) {
    if (isRecentConnection(input.connectedOn, now, thanksDays) && input.connectedOn !== null) {
      fresh.push({
        contactId: input.contactId,
        reason: "new_connection",
        reasonText: `Nouvelle relation (${ageLabel(daysSince(input.connectedOn, now))}), pas encore remerciée.`,
        mustThank: true,
      });
      continue;
    }
    if (isPartner(input)) {
      partners.push({
        contactId: input.contactId,
        reason: "partner",
        reasonText: "Partenaire, jamais contacté sur LinkedIn.",
        mustThank: false,
      });
      continue;
    }
    // Un prospect n'entre que si la relation est **attestée** : sans elle, le
    // message ne peut pas partir, et la ligne mangerait une place du plafond.
    if (input.connected && !NOT_PROSPECTS.includes(input.lifecycle)) {
      prospects.push({
        contactId: input.contactId,
        reason: "prospect",
        reasonText: "Prospect en relation, jamais contacté sur LinkedIn.",
        mustThank: false,
      });
    }
  }

  return [...fresh, ...partners, ...prospects];
}

/**
 * Le plafond saisi dans `/reglages` : vide, ou un entier positif.
 *
 * **Vide rend `null`, et `null` veut dire « rien »** — ni brouillon ni appel.
 * Zéro est refusé plutôt que lu comme « vide » : quelqu'un qui tape 0 doit
 * savoir que le champ se vide, pas découvrir qu'il a coupé la file par accident.
 */
export function parseCap(
  raw: string,
): { readonly ok: true; readonly cap: number | null } | { readonly ok: false; readonly message: string } {
  const text = raw.trim();
  if (text === "") return { ok: true, cap: null };
  if (!/^\d{1,3}$/.test(text)) {
    return { ok: false, message: "Le plafond est un nombre entier, ou vide pour ne rien préparer." };
  }
  const cap = Number.parseInt(text, 10);
  if (cap < 1) {
    return { ok: false, message: "Laissez le champ vide pour ne rien préparer : 0 n'est pas un plafond." };
  }
  return { ok: true, cap };
}

/** Les emplacements libres du jour : 1 à `cap`, moins ceux déjà pris. */
export function freeSlots(cap: number | null, taken: readonly number[]): number[] {
  if (cap === null) return [];
  const free: number[] = [];
  for (let slot = 1; slot <= cap; slot += 1) {
    if (!taken.includes(slot)) free.push(slot);
  }
  return free;
}

/** La clé qui interdit deux lignes DM pour la même personne le même jour. */
export function dmDedupeKey(contactId: string, day: string): string {
  return `dm:${contactId}:${day}`;
}

/**
 * L'adresse d'un post réduite à ce qui l'identifie : sans schéma, sans `www.`,
 * sans paramètres de suivi, sans barre finale. Deux collages du même lien
 * donnent la même clé, donc jamais deux brouillons pour un même post.
 */
export function postKey(url: string): string {
  const trimmed = url.trim().toLowerCase();
  const withoutScheme = trimmed.replace(/^https?:\/\//, "").replace(/^www\./, "");
  const withoutQuery = (withoutScheme.split("?")[0] ?? "").split("#")[0] ?? "";
  return withoutQuery.replace(/\/+$/, "");
}

export function commentDedupeKey(url: string): string {
  return `comment:${postKey(url)}`;
}

/**
 * Le lien collé désigne-t-il bien un post LinkedIn ?
 *
 * On ne **charge** jamais cette adresse : on la lit comme une chaîne, pour
 * refuser un collage manifestement faux et pour ouvrir le bon onglet.
 */
export function isLinkedinPostUrl(url: string): boolean {
  const key = postKey(url);
  return /^([a-z]{2,3}\.)?linkedin\.com\/(posts|feed\/update|pulse)\//.test(key);
}

/** L'adresse à ouvrir dans un nouvel onglet, avec son schéma. */
export function openableUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, "")}`;
}

/* -------------------------------------------- les réponses LinkedIn -------- */

/**
 * Les quatre catégories d'une réponse LinkedIn, telles que le brief les nomme.
 *
 * Elles s'**ajoutent** aux catégories du jalon 109 sans les modifier : deux y
 * existaient déjà (`interested`, `not_interested`), deux sont propres à ce
 * canal. `outcome` est l'issue d'échange que le journal comprend déjà
 * (jalon 13) : c'est par elle que le prédicat du jalon 106 voit la réponse.
 */
export const LINKEDIN_REPLY_CHOICES = [
  { category: "interested", label: "Intéressé", outcome: "interested" },
  { category: "question", label: "Question", outcome: "replied" },
  { category: "not_interested", label: "Refus", outcome: "not-interested" },
  { category: "partner", label: "Partenaire", outcome: "replied" },
] as const;

export type LinkedinReplyCategory = (typeof LINKEDIN_REPLY_CHOICES)[number]["category"];

export function replyChoice(category: string) {
  return LINKEDIN_REPLY_CHOICES.find((choice) => choice.category === category) ?? null;
}
