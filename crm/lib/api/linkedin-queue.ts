import "server-only";
import { z } from "zod";
import { prisma } from "../db";
import { parisDayKey } from "../domain/mailbox-cap";
import { optedOut } from "../domain/lost";
import { contactTitle } from "../domain/contact-identity";
import {
  DRAFT_STATE_LABELS,
  QUEUE_STATES,
  commentDedupeKey,
  daysSince,
  dmDedupeKey,
  freeSlots,
  isLinkedinPostUrl,
  isRecentConnection,
  openableUrl,
  rankCandidates,
  replyChoice,
  type DraftState,
  type QueueCandidate,
  type QueueCandidateInput,
  type QueueKind,
  type QueueState,
} from "../domain/linkedin-queue";
import {
  finaliseComment,
  finaliseDm,
  forbiddenTerms,
  withMissing,
  type Verdict,
} from "../domain/linkedin-voice";
import { replyCategoryLabel } from "../domain/outreach";
import { draftComment, draftDm } from "../agents/linkedin-draft";
import { readLinkedinSettings, type LinkedinSettings } from "./linkedin-config";
import { recordOutreachEvent } from "./outreach-events";
import { logActivity } from "./activities";
import { ownerOrDefault } from "./automation";
import { stopSequences } from "./inbox";

/**
 * **La file LinkedIn : préparer, montrer, et consigner ce que l'utilisateur a
 * fait de sa main.**
 *
 * Ce module n'envoie rien et ne lit aucune page LinkedIn. Il prépare des
 * brouillons, garde ce que le serveur pense de chacun, et écrit **un** fait au
 * journal quand l'utilisateur dit « Envoyé » ou « Publié ».
 *
 * ## Les trois garanties, et où elles vivent
 *
 * 1. **Plafond vide : rien.** `prepareDay` sort avant toute requête de
 *    candidats et avant tout appel au modèle. `api_usage` ne peut pas bouger.
 * 2. **Exactement N brouillons par jour.** Chaque brouillon du jour occupe un
 *    emplacement `(jour, rang)` **unique en base**, réservé avant l'appel au
 *    modèle. Rejouer le travail, ou le lancer deux fois en même temps, bute sur
 *    la contrainte : la base tranche, pas une vérification que deux passages
 *    simultanés contourneraient (la posture d'`autoKey`, jalon 8).
 * 3. **Au plus un appel par geste.** Le compteur `calls` passe de 0 à 1 par un
 *    `updateMany` conditionné, avant l'appel. Un brouillon dont l'appel a été
 *    interrompu devient « Rédaction échouée » : il se régénère sur demande, il
 *    ne se relance jamais seul.
 */

/* ----------------------------------------------------------- les formes ---- */

export interface QueueLine {
  readonly id: string;
  readonly kind: QueueKind;
  readonly day: string;
  readonly reason: string;
  readonly reasonText: string;
  readonly contactId: string | null;
  readonly person: string;
  readonly company: string;
  readonly title: string;
  /** Le profil à ouvrir, avec son schéma ; vide quand la fiche n'en porte pas. */
  readonly profileUrl: string;
  readonly text: string;
  readonly draftState: DraftState;
  readonly draftLabel: string;
  readonly issues: readonly string[];
  readonly corrections: readonly string[];
  readonly state: QueueState;
  readonly calls: number;
  readonly firstMessage: boolean;
  readonly mustThank: boolean;
  readonly tutoiement: boolean;
  readonly postUrl: string;
  readonly postText: string;
  readonly authorName: string;
  readonly doneAt: string | null;
  readonly repliedAt: string | null;
  readonly replyLabel: string;
  /** `api` quand le commentaire est parti par l'API LinkedIn (jalon 119). */
  readonly postedVia: string;
  readonly commentUrn: string;
  /** La dernière réponse de l'API, refus nommé ou résultat incertain. */
  readonly apiDetail: string;
}

export interface QueueView {
  readonly day: string;
  /** `null` = plafond vide : aucun brouillon n'est préparé. */
  readonly cap: number | null;
  readonly open: readonly QueueLine[];
  /** Traitées aujourd'hui : envoyées, publiées, passées. */
  readonly done: readonly QueueLine[];
  /** DM envoyés les jours précédents, sans réponse consignée. */
  readonly awaiting: readonly QueueLine[];
}

const lineInclude = {
  contact: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      title: true,
      linkedin: true,
      company: { select: { name: true } },
      linkedinPref: { select: { tutoiement: true } },
    },
  },
} as const;

type LineRow = Awaited<ReturnType<typeof loadRow>>;

function loadRow(id: string) {
  return prisma.linkedinQueueItem.findUnique({ where: { id }, include: lineInclude });
}

/** `issues` porte les refus, et les corrections préfixées d'un tilde. */
const CORRECTION_PREFIX = "~ ";

function encodeVerdict(verdict: Verdict): string {
  return [...verdict.issues, ...verdict.corrections.map((text) => `${CORRECTION_PREFIX}${text}`)].join("\n");
}

function toLine(row: NonNullable<LineRow>): QueueLine {
  const lines = row.issues.split("\n").filter((entry) => entry.trim() !== "");
  const contact = row.contact;
  return {
    id: row.id,
    kind: row.kind === "comment" ? "comment" : "dm",
    day: row.day,
    reason: row.reason,
    reasonText: row.reasonText,
    contactId: row.contactId,
    person: contact === null ? row.authorName : contactTitle(contact),
    company: contact?.company?.name ?? "",
    title: contact?.title ?? "",
    profileUrl: contact === null ? "" : openableUrl(contact.linkedin),
    text: row.text,
    draftState: (["pending", "ready", "flagged", "failed"] as const).includes(row.draftState as DraftState)
      ? (row.draftState as DraftState)
      : "failed",
    draftLabel: DRAFT_STATE_LABELS[row.draftState as DraftState] ?? row.draftState,
    issues: lines.filter((entry) => !entry.startsWith(CORRECTION_PREFIX)),
    corrections: lines
      .filter((entry) => entry.startsWith(CORRECTION_PREFIX))
      .map((entry) => entry.slice(CORRECTION_PREFIX.length)),
    state: QUEUE_STATES.includes(row.state as QueueState) ? (row.state as QueueState) : "open",
    calls: row.calls,
    firstMessage: row.firstMessage,
    mustThank: row.mustThank,
    tutoiement: contact?.linkedinPref?.tutoiement === true,
    postUrl: row.postUrl,
    postText: row.postText,
    authorName: row.authorName,
    doneAt: row.doneAt?.toISOString() ?? null,
    repliedAt: row.repliedAt?.toISOString() ?? null,
    replyLabel: row.replyCategory === "" ? "" : replyCategoryLabel(row.replyCategory),
    postedVia: row.postedVia,
    commentUrn: row.commentUrn,
    apiDetail: row.apiDetail,
  };
}

/* ------------------------------------------------------------ la lecture --- */

/**
 * Les lignes qui attendent encore un geste : ouvertes, en cours de publication
 * par l'API, ou incertaines (à vérifier sur LinkedIn, puis « Publié » ou « Passer »).
 */
const STILL_OPEN = ["open", "posting", "uncertain"] as const;

/** Combien de DM envoyés sans réponse l'écran montre : une borne d'affichage. */
const AWAITING_SHOWN = 30;

export async function readQueue(now = new Date()): Promise<QueueView> {
  const day = parisDayKey(now);
  const settings = await readLinkedinSettings();
  await markInterrupted(now);

  const [open, done, awaiting] = await Promise.all([
    prisma.linkedinQueueItem.findMany({
      where: { state: { in: [...STILL_OPEN] } },
      include: lineInclude,
      orderBy: [{ kind: "desc" }, { day: "asc" }, { slot: "asc" }, { createdAt: "asc" }],
    }),
    prisma.linkedinQueueItem.findMany({
      where: { state: { notIn: [...STILL_OPEN] }, day },
      include: lineInclude,
      orderBy: { doneAt: "desc" },
    }),
    prisma.linkedinQueueItem.findMany({
      where: { kind: "dm", state: "sent", repliedAt: null, day: { lt: day } },
      include: lineInclude,
      orderBy: { doneAt: "desc" },
      take: AWAITING_SHOWN,
    }),
  ]);

  return {
    day,
    cap: settings.dmDailyCap,
    open: open.map(toLine),
    done: done.map(toLine),
    awaiting: awaiting.map(toLine),
  };
}

/* ----------------------------------------------------- les règles de voix -- */

/**
 * Les sociétés clientes, **hors celle du destinataire** : un client ne se cite
 * pas, mais on peut parler à quelqu'un de sa propre maison.
 */
async function clientNames(exceptCompany: string): Promise<string[]> {
  const rows = await prisma.company.findMany({
    where: {
      OR: [
        { contacts: { some: { lifecycle: { in: ["Client", "Ancien Client"] } } } },
        { deals: { some: { status: "won" } } },
      ],
    },
    select: { name: true },
  });
  const except = exceptCompany.trim().toLowerCase();
  return rows.map((row) => row.name).filter((name) => name.trim().toLowerCase() !== except);
}

async function judge(row: NonNullable<LineRow>, text: string, settings: LinkedinSettings): Promise<Verdict> {
  const forbidden = forbiddenTerms(settings.forbiddenTerms);
  const clients = await clientNames(row.contact?.company?.name ?? "");

  if (row.kind === "comment") {
    const recent = await prisma.linkedinQueueItem.findMany({
      where: { kind: "comment", id: { not: row.id }, text: { not: "" } },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { text: true },
    });
    return finaliseComment(text, {
      forbidden,
      clientNames: clients,
      postText: row.postText,
      recent: recent.map((entry) => entry.text),
    });
  }

  return finaliseDm(text, {
    forbidden,
    clientNames: clients,
    firstMessage: row.firstMessage,
    mustThank: row.mustThank,
    tutoiement: row.contact?.linkedinPref?.tutoiement === true,
    maxChars: settings.dmMaxChars,
  });
}

/* ---------------------------------------------------------- la rédaction --- */

/** Au-delà, un brouillon « en cours » est tenu pour interrompu. */
const INTERRUPTED_AFTER_MS = 5 * 60_000;

/**
 * Un brouillon resté « en cours » trop longtemps n'aboutira plus : le processus
 * qui l'écrivait est mort. Il devient « échoué », **jamais relancé seul** : un
 * appel dont on ignore l'issue ne se retente pas sans qu'on le demande.
 */
async function markInterrupted(now: Date): Promise<void> {
  const before = new Date(now.getTime() - INTERRUPTED_AFTER_MS);
  await prisma.linkedinQueueItem.updateMany({
    where: { draftState: "pending", updatedAt: { lt: before } },
    data: { draftState: "failed", issues: "Rédaction interrompue : utilisez « Régénérer »." },
  });
  // Une publication par l'API réclamée et jamais conclue (serveur arrêté en
  // plein appel) : on ne sait pas si elle est partie. Incertaine, jamais retentée.
  await prisma.linkedinQueueItem.updateMany({
    where: { state: "posting", updatedAt: { lt: before } },
    data: {
      state: "uncertain",
      apiDetail:
        "Publication interrompue : le commentaire est peut-être parti. Rien ne sera retenté. Vérifiez sur LinkedIn ; s'il y est, marquez « Publié ».",
    },
  });
}

function connectedLabel(connectedOn: Date | null, now: Date): string {
  if (connectedOn === null) return "";
  const date = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris" }).format(connectedOn);
  const days = daysSince(connectedOn, now);
  return `${date} (${days === 0 ? "aujourd'hui" : days === 1 ? "hier" : `il y a ${days} jours`})`;
}

/**
 * Écrit le brouillon d'une ligne **déjà réclamée** (`calls` incrémenté).
 *
 * Tout ce que le modèle reçoit vient de la base : nom, poste, société, ce que
 * la fiche société dit de son activité, la note laissée pour la rédaction, la
 * date de connexion. Rien d'autre : ce que le dossier ne porte pas, le modèle
 * doit le signaler dans `missing`, et la ligne s'affiche alors « À corriger ».
 */
async function writeDraft(id: string, now: Date): Promise<void> {
  const row = await loadRow(id);
  if (row === null) return;
  const settings = await readLinkedinSettings();
  const forbidden = forbiddenTerms(settings.forbiddenTerms);

  let outcome;
  if (row.kind === "comment") {
    const recent = await prisma.linkedinQueueItem.findMany({
      where: { kind: "comment", id: { not: row.id }, text: { not: "" } },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { text: true },
    });
    outcome = await draftComment({
      postText: row.postText,
      authorName: row.authorName,
      recent: recent.map((entry) => entry.text),
      voice: settings.voiceComment,
      forbidden,
    });
  } else {
    if (row.contactId === null) return;
    const [contact, connection, previous] = await Promise.all([
      prisma.contact.findUnique({
        where: { id: row.contactId },
        select: {
          firstName: true,
          lastName: true,
          title: true,
          alexNote: true,
          company: { select: { name: true, niche: true, industry: true, desc: true } },
        },
      }),
      prisma.linkedinConnection.findFirst({
        where: { contactId: row.contactId },
        select: { connectedOn: true },
      }),
      prisma.activity.findFirst({
        where: { contactId: row.contactId, type: "linkedin" },
        orderBy: { date: "desc" },
        select: { notes: true },
      }),
    ]);
    if (contact === null) return;
    const company = contact.company;
    outcome = await draftDm({
      firstName: contact.firstName,
      lastName: contact.lastName,
      title: contact.title,
      company: company?.name ?? "",
      companyActivity: [company?.niche, company?.industry, company?.desc]
        .filter((part): part is string => typeof part === "string" && part.trim() !== "")
        .join(" · ")
        .slice(0, 600),
      note: contact.alexNote,
      reasonText: row.reasonText,
      connectedLabel: connectedLabel(connection?.connectedOn ?? null, now),
      previousMessage: row.firstMessage ? "" : (previous?.notes ?? "").slice(0, 600),
      mustThank: row.mustThank,
      firstMessage: row.firstMessage,
      tutoiement: row.contact?.linkedinPref?.tutoiement === true,
      maxChars: settings.dmMaxChars,
      voice: settings.voiceDm,
      forbidden,
    });
  }

  if (!outcome.ok) {
    await prisma.linkedinQueueItem.update({
      where: { id },
      data: { draftState: "failed", issues: outcome.message },
    });
    return;
  }

  const verdict = withMissing(await judge(row, outcome.text, settings), outcome.missing);
  await prisma.linkedinQueueItem.update({
    where: { id },
    data: {
      text: verdict.text,
      // **Jamais « prêt » avec une règle violée** : c'est la phrase du brief.
      draftState: verdict.issues.length === 0 ? "ready" : "flagged",
      issues: encodeVerdict(verdict),
    },
  });
}

/** Le premier appel d'une ligne : réclamé par `calls` 0 → 1, une seule fois. */
async function firstDraft(id: string, now: Date): Promise<void> {
  const claimed = await prisma.linkedinQueueItem.updateMany({
    where: { id, calls: 0, draftState: "pending", state: "open" },
    data: { calls: 1 },
  });
  if (claimed.count !== 1) return;
  await writeDraft(id, now);
}

/* ------------------------------------------------- la préparation du jour -- */

async function candidates(now: Date, thanksDays: number): Promise<QueueCandidate[]> {
  const [connections, accepted] = await Promise.all([
    prisma.linkedinConnection.findMany({
      where: { contactId: { not: null } },
      select: { contactId: true, connectedOn: true },
    }),
    prisma.outreachEvent.findMany({
      where: { type: "linkedin_invite_accepted", contactId: { not: null } },
      select: { contactId: true },
      distinct: ["contactId"],
    }),
  ]);

  const connectedOn = new Map<string, Date | null>();
  for (const row of connections) {
    if (row.contactId !== null) connectedOn.set(row.contactId, row.connectedOn);
  }
  const connected = new Set<string>(connectedOn.keys());
  for (const row of accepted) {
    if (row.contactId !== null) connected.add(row.contactId);
  }

  const contacts = await prisma.contact.findMany({
    where: {
      OR: [
        { id: { in: [...connected] } },
        { tag: { contains: "partenaire", mode: "insensitive" } },
        { lifecycle: { contains: "partenaire", mode: "insensitive" } },
      ],
    },
    select: { id: true, lifecycle: true, tag: true, lostReason: true },
  });
  if (contacts.length === 0) return [];
  const ids = contacts.map((contact) => contact.id);

  const [messaged, queued] = await Promise.all([
    prisma.outreachEvent.findMany({
      where: { contactId: { in: ids }, channel: "linkedin_message", type: "message_sent" },
      select: { contactId: true },
      distinct: ["contactId"],
    }),
    prisma.linkedinQueueItem.findMany({
      // Une ligne passée compte aussi : « Passer » retire la personne des
      // propositions automatiques. « Préparer un DM » sur sa fiche reste ouvert.
      where: { kind: "dm", contactId: { in: ids }, state: { in: ["open", "sent", "skipped"] } },
      select: { contactId: true },
      distinct: ["contactId"],
    }),
  ]);
  const messagedIds = new Set(messaged.map((row) => row.contactId));
  const queuedIds = new Set(queued.map((row) => row.contactId));

  const inputs: QueueCandidateInput[] = contacts.map((contact) => ({
    contactId: contact.id,
    lifecycle: contact.lifecycle,
    tag: contact.tag,
    optedOut: optedOut(contact),
    connectedOn: connectedOn.get(contact.id) ?? null,
    connected: connected.has(contact.id),
    messaged: messagedIds.has(contact.id),
    queued: queuedIds.has(contact.id),
  }));
  return rankCandidates(inputs, now, thanksDays);
}

/** Sur quelle contrainte l'insertion a-t-elle buté ? */
function uniqueTarget(error: unknown): "slot" | "key" | null {
  if (typeof error !== "object" || error === null) return null;
  const bag = error as { code?: unknown; meta?: { target?: unknown } };
  if (bag.code !== "P2002") return null;
  const target = Array.isArray(bag.meta?.target) ? bag.meta.target.join(",") : String(bag.meta?.target ?? "");
  return target.includes("slot") ? "slot" : "key";
}

export interface PrepareOutcome {
  readonly status: "no_cap" | "prepared";
  readonly created: number;
  readonly message: string;
}

/**
 * **Prépare les brouillons du jour**, dans la limite du plafond.
 *
 * Appelée par le passage quotidien et par « Préparer maintenant ». Jamais par
 * l'ouverture de l'écran : afficher la file ne doit rien coûter.
 *
 * Un brouillon d'un jour précédent encore à traiter **occupe une place** : le
 * plafond borne ce que l'utilisateur a devant lui, pas seulement ce qui est
 * écrit depuis minuit. Sans cela, trois jours sans ouvrir l'écran empileraient
 * trois plafonds de brouillons payés et non lus.
 */
export async function prepareDay(now = new Date()): Promise<PrepareOutcome> {
  const settings = await readLinkedinSettings();
  // **Plafond vide : on sort ici**, avant toute lecture de candidats et bien
  // avant le modèle. C'est la garantie « aucun brouillon, aucun appel ».
  if (settings.dmDailyCap === null) {
    return {
      status: "no_cap",
      created: 0,
      message: "Plafond quotidien vide : aucun brouillon n'est préparé. Il se règle dans Réglages, section LinkedIn.",
    };
  }

  const day = parisDayKey(now);
  await markInterrupted(now);

  const [today, carried] = await Promise.all([
    prisma.linkedinQueueItem.findMany({
      where: { kind: "dm", day, slot: { not: null } },
      select: { slot: true },
    }),
    prisma.linkedinQueueItem.count({ where: { kind: "dm", state: "open", day: { lt: day } } }),
  ]);
  const taken = today.map((row) => row.slot).filter((slot): slot is number => slot !== null);
  const slots = freeSlots(Math.max(0, settings.dmDailyCap - carried), taken);
  if (slots.length === 0) {
    return { status: "prepared", created: 0, message: "La file du jour est déjà préparée." };
  }

  const pool = await candidates(now, settings.thanksDays);
  let created = 0;

  for (const slot of slots) {
    let placed: string | null = null;
    while (placed === null) {
      const candidate = pool.shift();
      if (candidate === undefined) break;
      try {
        const item = await prisma.linkedinQueueItem.create({
          data: {
            kind: "dm",
            day,
            slot,
            dedupeKey: dmDedupeKey(candidate.contactId, day),
            reason: candidate.reason,
            reasonText: candidate.reasonText,
            contactId: candidate.contactId,
            firstMessage: true,
            mustThank: candidate.mustThank,
          },
          select: { id: true },
        });
        placed = item.id;
      } catch (error) {
        const target = uniqueTarget(error);
        if (target === null) throw error;
        if (target === "slot") {
          // Un autre passage a pris cette place : la personne reste candidate
          // pour la suivante.
          pool.unshift(candidate);
          break;
        }
        // La personne a déjà une ligne aujourd'hui : on passe à la suivante.
      }
    }
    if (placed === null) {
      if (pool.length === 0) break;
      continue;
    }
    created += 1;
    await firstDraft(placed, now);
  }

  return {
    status: "prepared",
    created,
    message:
      created === 0
        ? "Personne à proposer aujourd'hui : aucune nouvelle relation, aucun partenaire ni prospect en relation sans message."
        : `${created} brouillon${created > 1 ? "s" : ""} préparé${created > 1 ? "s" : ""} (${created} appel${created > 1 ? "s" : ""} au modèle).`,
  };
}

/* ------------------------------------------------------ les gestes --------- */

export type GestureOutcome =
  | { readonly ok: true; readonly message: string; readonly line: QueueLine | null }
  | { readonly ok: false; readonly status: 400 | 404 | 409; readonly message: string };

const GONE: GestureOutcome = { ok: false, status: 404, message: "Ligne introuvable." };

async function lineOf(id: string): Promise<QueueLine | null> {
  const row = await loadRow(id);
  return row === null ? null : toLine(row);
}

/**
 * **« Préparer un DM »**, depuis une fiche.
 *
 * Refusé plafond vide : c'est le réglage qui autorise les appels au modèle, et
 * un bouton ne le contourne pas. Hors des places du jour en revanche : c'est un
 * geste explicite, pour une personne nommée, et l'écran dit qu'il coûte un
 * appel. Une ligne déjà ouverte pour cette personne est rendue telle quelle.
 */
export async function prepareDm(contactId: string, now = new Date()): Promise<GestureOutcome> {
  const settings = await readLinkedinSettings();
  if (settings.dmDailyCap === null) {
    return {
      ok: false,
      status: 409,
      message:
        "Plafond quotidien vide : aucun brouillon n'est préparé tant qu'il n'est pas fixé dans Réglages, section LinkedIn.",
    };
  }
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    select: { id: true, lostReason: true },
  });
  if (contact === null) return { ok: false, status: 404, message: "Contact introuvable." };
  if (optedOut(contact)) {
    return { ok: false, status: 409, message: "Cette personne ne souhaite plus être contactée." };
  }

  const existing = await prisma.linkedinQueueItem.findFirst({
    where: { kind: "dm", contactId, state: "open" },
    select: { id: true },
  });
  if (existing !== null) {
    return { ok: true, message: "Un brouillon attend déjà dans la file LinkedIn.", line: await lineOf(existing.id) };
  }

  const [messaged, connection] = await Promise.all([
    prisma.outreachEvent.count({
      where: { contactId, channel: "linkedin_message", type: "message_sent" },
    }),
    prisma.linkedinConnection.findFirst({ where: { contactId }, select: { connectedOn: true } }),
  ]);
  const firstMessage = messaged === 0;
  const mustThank = firstMessage && isRecentConnection(connection?.connectedOn ?? null, now, settings.thanksDays);
  const day = parisDayKey(now);

  let id: string;
  try {
    const item = await prisma.linkedinQueueItem.create({
      data: {
        kind: "dm",
        day,
        slot: null,
        // Suffixée : la clé du jour peut déjà être prise par une ligne traitée
        // ce matin, et le geste reste légitime l'après-midi.
        dedupeKey: `${dmDedupeKey(contactId, day)}:manual:${now.getTime()}`,
        reason: "manual",
        reasonText: firstMessage
          ? "Demandé depuis la fiche : premier message LinkedIn."
          : "Demandé depuis la fiche : un message LinkedIn est déjà parti.",
        contactId,
        firstMessage,
        mustThank,
      },
      select: { id: true },
    });
    id = item.id;
  } catch (error) {
    if (uniqueTarget(error) === null) throw error;
    return { ok: false, status: 409, message: "Ce brouillon vient déjà d'être demandé." };
  }

  await firstDraft(id, now);
  return { ok: true, message: "Brouillon ajouté à la file LinkedIn (un appel au modèle).", line: await lineOf(id) };
}

export const commentSchema = z.object({
  postUrl: z.string().trim().max(600),
  postText: z.string().max(12_000),
  authorContactId: z.string().trim().max(60).optional(),
  authorName: z.string().trim().max(160).optional(),
});

/**
 * **Un commentaire « à coller »** : l'utilisateur colle le lien du post et son
 * texte. Le CRM ne charge jamais le lien.
 *
 * Sans texte collé, refus **avant** tout appel : rédiger « une vraie réaction »
 * à un contenu qu'on n'a pas lu serait fabriquer un commentaire générique, ce
 * que les règles de voix interdisent.
 */
export async function prepareComment(
  input: z.infer<typeof commentSchema>,
  now = new Date(),
): Promise<GestureOutcome> {
  const postText = input.postText.trim();
  if (postText === "") {
    return {
      ok: false,
      status: 400,
      message:
        "Collez le texte du post : sans lui, aucun commentaire n'est rédigé (le CRM ne lit pas la page LinkedIn).",
    };
  }
  if (input.postUrl === "" || !isLinkedinPostUrl(input.postUrl)) {
    return { ok: false, status: 400, message: "Collez le lien du post LinkedIn (linkedin.com/posts/… ou /feed/update/…)." };
  }

  const key = commentDedupeKey(input.postUrl);
  const existing = await prisma.linkedinQueueItem.findUnique({ where: { dedupeKey: key }, select: { id: true, state: true } });
  if (existing !== null) {
    if (existing.state === "open") {
      return { ok: true, message: "Un brouillon existe déjà pour ce post.", line: await lineOf(existing.id) };
    }
    return { ok: false, status: 409, message: "Ce post a déjà une ligne traitée : jamais deux commentaires sur le même post." };
  }

  let authorName = input.authorName ?? "";
  let contactId: string | null = null;
  if (input.authorContactId !== undefined && input.authorContactId !== "") {
    const author = await prisma.contact.findUnique({
      where: { id: input.authorContactId },
      select: { id: true, firstName: true, lastName: true, email: true, company: { select: { name: true } } },
    });
    if (author === null) return { ok: false, status: 404, message: "Auteur introuvable parmi les contacts." };
    contactId = author.id;
    authorName = contactTitle(author);
  }

  let id: string;
  try {
    const item = await prisma.linkedinQueueItem.create({
      data: {
        kind: "comment",
        day: parisDayKey(now),
        slot: null,
        dedupeKey: key,
        reason: "comment",
        reasonText: authorName === "" ? "Commentaire sur un post collé." : `Commentaire sur un post de ${authorName}.`,
        contactId,
        firstMessage: false,
        mustThank: false,
        postUrl: openableUrl(input.postUrl),
        postText,
        authorName,
      },
      select: { id: true },
    });
    id = item.id;
  } catch (error) {
    if (uniqueTarget(error) === null) throw error;
    return { ok: false, status: 409, message: "Ce post vient déjà d'être ajouté à la file." };
  }

  await firstDraft(id, now);
  return { ok: true, message: "Commentaire rédigé (un appel au modèle).", line: await lineOf(id) };
}

/**
 * **« Régénérer »** : un appel de plus, et l'écran le dit.
 *
 * Réclamé comme le premier : la ligne passe « en cours » par un `updateMany`
 * conditionné, donc deux clics ne font pas deux appels.
 */
export async function regenerate(id: string, now = new Date()): Promise<GestureOutcome> {
  const claimed = await prisma.linkedinQueueItem.updateMany({
    where: { id, state: "open", draftState: { in: ["ready", "flagged", "failed"] } },
    data: { draftState: "pending", issues: "", calls: { increment: 1 } },
  });
  if (claimed.count !== 1) {
    const row = await loadRow(id);
    if (row === null) return GONE;
    return {
      ok: false,
      status: 409,
      message: row.state !== "open" ? "Cette ligne est déjà traitée." : "Une rédaction est déjà en cours pour cette ligne.",
    };
  }
  await writeDraft(id, now);
  const line = await lineOf(id);
  return {
    ok: true,
    message: `Brouillon régénéré (${line?.calls ?? 1} appels au modèle pour cette ligne).`,
    line,
  };
}

/**
 * Une retouche à la main : **les mêmes règles** que pour le modèle.
 *
 * Le texte enregistré est le texte corrigé (tiret long retiré, fin ramenée à
 * « À bientôt ») : c'est lui que l'écran affiche ensuite, donc lui que « Copier
 * et ouvrir » copie. Aucun appel au modèle.
 */
export async function saveText(id: string, text: string): Promise<GestureOutcome> {
  const row = await loadRow(id);
  if (row === null) return GONE;
  if (row.state !== "open") return { ok: false, status: 409, message: "Cette ligne est déjà traitée." };
  if (row.draftState === "pending") {
    return { ok: false, status: 409, message: "La rédaction est en cours : attendez qu'elle aboutisse." };
  }

  const verdict = await judge(row, text, await readLinkedinSettings());
  // Conditionné à « ouverte » : une ligne réclamée entre-temps par la
  // publication API ne voit pas son texte changer sous elle.
  const saved = await prisma.linkedinQueueItem.updateMany({
    where: { id, state: "open" },
    data: {
      text: verdict.text,
      draftState: verdict.issues.length === 0 ? "ready" : "flagged",
      issues: encodeVerdict(verdict),
    },
  });
  if (saved.count !== 1) return { ok: false, status: 409, message: "Cette ligne est déjà traitée." };
  return {
    ok: true,
    message: verdict.issues.length === 0 ? "Texte vérifié : prêt." : "Texte enregistré, mais à corriger.",
    line: await lineOf(id),
  };
}

/**
 * **« Envoyé »** : un événement, et un seul.
 *
 * La ligne passe de « ouverte » à « envoyée » par un `updateMany` conditionné,
 * **dans la transaction qui écrit le journal** : un double clic trouve la ligne
 * déjà envoyée et n'écrit rien. L'événement porte la clé `activity:<id>`, celle
 * que `logActivity` et la reprise du jalon 109 posent pour la même interaction :
 * rejouer la reprise ne peut donc pas le doubler.
 *
 * Le message compte dans « messages envoyés », et dans « nouvelles personnes
 * contactées » si c'est le premier fait de prospection de cette personne : ce
 * sont les fonctions du Pilotage qui le décident, pas ce module.
 */
export async function markSent(id: string, now = new Date()): Promise<GestureOutcome> {
  const row = await loadRow(id);
  if (row === null) return GONE;
  if (row.kind !== "dm" || row.contactId === null) {
    return { ok: false, status: 400, message: "Seul un DM se marque « Envoyé »." };
  }
  const contactId = row.contactId;

  const written = await prisma.$transaction(async (tx) => {
    const claimed = await tx.linkedinQueueItem.updateMany({
      where: { id, state: "open" },
      data: { state: "sent", doneAt: now },
    });
    if (claimed.count !== 1) return false;

    const contact = await tx.contact.findUnique({
      where: { id: contactId },
      select: { owner: true, companyId: true, lastContact: true },
    });
    const owner = await ownerOrDefault(tx, contact?.owner ?? "");
    const activity = await tx.activity.create({
      data: { type: "linkedin", date: now, owner, notes: row.text, contactId },
      select: { id: true },
    });
    await recordOutreachEvent(tx, {
      contactId,
      companyId: contact?.companyId ?? null,
      channel: "linkedin_message",
      type: "message_sent",
      occurredAt: now,
      owner,
      source: "crm",
      externalId: `activity:${activity.id}`,
      detail: "File LinkedIn",
    });
    if (contact !== null && (contact.lastContact === null || contact.lastContact < now)) {
      await tx.contact.update({ where: { id: contactId }, data: { lastContact: now } });
    }
    await tx.linkedinQueueItem.update({ where: { id }, data: { activityId: activity.id } });
    return true;
  });

  if (!written) {
    return { ok: true, message: "Déjà marqué : rien n'a été écrit une seconde fois.", line: await lineOf(id) };
  }
  return {
    ok: true,
    message: "Message consigné au journal. Ne le recomptez pas dans le compteur manuel du Pilotage.",
    line: await lineOf(id),
  };
}

/** « Passer » : la ligne se ferme, rien n'est écrit au journal. */
export async function markSkipped(id: string, now = new Date()): Promise<GestureOutcome> {
  const claimed = await prisma.linkedinQueueItem.updateMany({
    where: { id, state: { in: ["open", "uncertain"] } },
    data: { state: "skipped", doneAt: now },
  });
  if (claimed.count !== 1) {
    return (await loadRow(id)) === null ? GONE : { ok: true, message: "Déjà traitée.", line: await lineOf(id) };
  }
  return { ok: true, message: "Ligne passée.", line: await lineOf(id) };
}

/**
 * **« Publié »** : un événement `comment_posted`, à part.
 *
 * Il n'entre pas dans « messages envoyés » : ce chiffre additionne
 * `message_sent` et `linkedin_invite_sent`, et un commentaire n'est ni l'un ni
 * l'autre. Aucune interaction n'est écrite : `logActivity` en ferait un message.
 */
export async function markPublished(id: string, now = new Date()): Promise<GestureOutcome> {
  const row = await loadRow(id);
  if (row === null) return GONE;
  if (row.kind !== "comment") return { ok: false, status: 400, message: "Seul un commentaire se marque « Publié »." };

  const written = await prisma.$transaction(async (tx) => {
    // « Ouverte », ou « incertaine » : l'utilisateur a vérifié sur LinkedIn que
    // l'appel interrompu avait bien publié.
    const claimed = await tx.linkedinQueueItem.updateMany({
      where: { id, state: { in: ["open", "uncertain"] } },
      data: { state: "published", doneAt: now },
    });
    if (claimed.count !== 1) return false;
    await writeCommentPosted(tx, row, now);
    return true;
  });

  return {
    ok: true,
    message: written
      ? "Commentaire consigné : il n'entre pas dans « messages envoyés »."
      : "Déjà marqué : rien n'a été écrit une seconde fois.",
    line: await lineOf(id),
  };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * **Le seul écrivain de `comment_posted`**, qu'il vienne de « Publié » ou de
 * la publication par l'API : la clé `linkedin-comment:<ligne>` est la même,
 * donc un commentaire ne peut pas compter deux fois quel que soit le chemin.
 * Appelé dans la transaction qui a réclamé la ligne.
 */
export async function writeCommentPosted(
  tx: Tx,
  row: { readonly id: string; readonly contactId: string | null; readonly postUrl: string },
  now: Date,
): Promise<void> {
  const author =
    row.contactId === null
      ? null
      : await tx.contact.findUnique({ where: { id: row.contactId }, select: { companyId: true } });
  await recordOutreachEvent(tx, {
    contactId: row.contactId,
    companyId: author?.companyId ?? null,
    channel: "other",
    type: "comment_posted",
    occurredAt: now,
    owner: await ownerOrDefault(tx, ""),
    source: "crm",
    externalId: `linkedin-comment:${row.id}`,
    detail: row.postUrl,
  });
}

/** La ligne telle que l'écran la montre, pour les modules voisins. */
export async function queueLine(id: string): Promise<QueueLine | null> {
  return lineOf(id);
}

/* ------------------------------------------------------- « A répondu » ----- */

export const replySchema = z.object({
  contactId: z.string().trim().min(1).max(60),
  itemId: z.string().trim().max(60).optional(),
  text: z.string().max(8000).optional(),
  category: z.string().trim().min(1).max(40),
});

export type ReplyOutcome =
  | { readonly ok: true; readonly message: string; readonly stopped: number }
  | { readonly ok: false; readonly status: 400 | 404 | 409; readonly message: string };

/**
 * **« A répondu »**, depuis la ligne ou depuis la fiche.
 *
 * Trois écritures, et aucune règle nouvelle :
 *
 * 1. la réponse est **consignée par `logActivity`**, comme une note portant une
 *    issue. C'est cette issue que le prédicat du jalon 106 lit (`repliedAfter`) :
 *    tout envoi d'email à cette personne, envoi forcé compris, est refusé « Le
 *    contact a répondu » sans qu'une ligne de ce module y soit pour quelque
 *    chose. Une *note*, pas une interaction LinkedIn : cette dernière écrirait
 *    un `message_sent` pour un message que personne n'a envoyé ;
 * 2. l'événement `reply_received` que `logActivity` vient d'écrire reçoit son
 *    canal (message LinkedIn) et la catégorie choisie ;
 * 3. les séquences en cours sont arrêtées **par `stopSequences`**, la fonction
 *    du relevé de réponses (jalon 41).
 */
export async function markReplied(
  input: z.infer<typeof replySchema>,
  now = new Date(),
): Promise<ReplyOutcome> {
  const choice = replyChoice(input.category);
  if (choice === null) {
    return { ok: false, status: 400, message: "Choisissez la catégorie : intéressé, question, refus ou partenaire." };
  }
  const contact = await prisma.contact.findUnique({
    where: { id: input.contactId },
    select: { id: true, owner: true },
  });
  if (contact === null) return { ok: false, status: 404, message: "Contact introuvable." };

  // La ligne, si elle est nommée, se réclame d'abord : un double clic ne
  // consigne pas deux réponses.
  if (input.itemId !== undefined && input.itemId !== "") {
    const claimed = await prisma.linkedinQueueItem.updateMany({
      where: { id: input.itemId, contactId: contact.id, repliedAt: null },
      data: { repliedAt: now, replyCategory: choice.category },
    });
    if (claimed.count !== 1) {
      return { ok: false, status: 409, message: "La réponse est déjà consignée sur cette ligne." };
    }
  }

  const owner = await prisma.$transaction((tx) => ownerOrDefault(tx, contact.owner));
  const said = (input.text ?? "").trim();
  const logged = await logActivity({
    type: "note",
    date: now,
    owner,
    notes: said === "" ? `Réponse LinkedIn (${choice.label}).` : `Réponse LinkedIn (${choice.label}) : ${said}`,
    outcome: choice.outcome,
    contactId: contact.id,
  });

  await prisma.outreachEvent.updateMany({
    where: { source: "crm", externalId: `activity-reply:${logged.activity.id}` },
    data: { channel: "linkedin_message", replyCategory: choice.category, detail: "Réponse LinkedIn" },
  });

  const stopped = await stopSequences(contact.id);

  if (input.itemId === undefined || input.itemId === "") {
    // Depuis la fiche : le dernier DM envoyé à cette personne porte la réponse.
    const last = await prisma.linkedinQueueItem.findFirst({
      where: { kind: "dm", contactId: contact.id, state: "sent", repliedAt: null },
      orderBy: { doneAt: "desc" },
      select: { id: true },
    });
    if (last !== null) {
      await prisma.linkedinQueueItem.update({
        where: { id: last.id },
        data: { repliedAt: now, replyCategory: choice.category },
      });
    }
  }

  return {
    ok: true,
    stopped,
    message:
      stopped > 0
        ? `Réponse consignée (${choice.label}). ${stopped} séquence${stopped > 1 ? "s" : ""} email arrêtée${stopped > 1 ? "s" : ""}.`
        : `Réponse consignée (${choice.label}). Aucune séquence email n'était en cours.`,
  };
}

/* --------------------------------------------------------- la fiche -------- */

export interface ContactLinkedinState {
  readonly tutoiement: boolean;
  readonly hasCap: boolean;
  readonly openItemId: string | null;
  readonly lastSentAt: string | null;
  readonly connectedOn: string | null;
}

export async function readContactState(contactId: string): Promise<ContactLinkedinState | null> {
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { id: true } });
  if (contact === null) return null;
  const [pref, open, sent, connection, settings] = await Promise.all([
    prisma.linkedinPref.findUnique({ where: { contactId }, select: { tutoiement: true } }),
    prisma.linkedinQueueItem.findFirst({ where: { kind: "dm", contactId, state: "open" }, select: { id: true } }),
    prisma.linkedinQueueItem.findFirst({
      where: { kind: "dm", contactId, state: "sent" },
      orderBy: { doneAt: "desc" },
      select: { doneAt: true },
    }),
    prisma.linkedinConnection.findFirst({ where: { contactId }, select: { connectedOn: true } }),
    readLinkedinSettings(),
  ]);
  return {
    tutoiement: pref?.tutoiement === true,
    hasCap: settings.dmDailyCap !== null,
    openItemId: open?.id ?? null,
    lastSentAt: sent?.doneAt?.toISOString() ?? null,
    connectedOn: connection?.connectedOn?.toISOString() ?? null,
  };
}

/** « Tutoiement » se marque sur la fiche ; le défaut reste le vouvoiement. */
export async function setTutoiement(contactId: string, tutoiement: boolean): Promise<boolean> {
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { id: true } });
  if (contact === null) return false;
  await prisma.linkedinPref.upsert({
    where: { contactId },
    create: { contactId, tutoiement },
    update: { tutoiement },
  });
  return true;
}
