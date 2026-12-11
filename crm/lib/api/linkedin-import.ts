import "server-only";
import { prisma } from "../db";
import { searchText } from "../domain/text";
import { groupOfTitle } from "../domain/contact-group";
import { contactTitle, personName } from "../domain/contact-identity";
import {
  LINKEDIN_SOURCE,
  addToIndex,
  indexContacts,
  matchConnection,
  parseConnections,
  type ConnectionRow,
} from "../domain/linkedin-connections";
import { contactNameKey } from "./name-keys";
import { resolveCompanyByName } from "./company-resolve";
import { ownerOrDefault } from "./automation";

/**
 * **L'import des relations LinkedIn**, depuis le fichier que l'utilisateur
 * télécharge lui-même dans ses paramètres LinkedIn.
 *
 * Quatre issues par ligne, et aucune cinquième :
 *
 * - **reconnue** par URL LinkedIn, puis par adresse : la relation est rattachée
 *   à la fiche, rien d'autre n'est modifié sur elle ;
 * - **absente** : une fiche est créée et marquée « relation LinkedIn » ;
 * - **ambiguë** (deux fiches répondent au même critère) : la ligne est listée,
 *   **jamais fusionnée, jamais attribuée** à l'une des deux ;
 * - **déjà connue** : la relation a déjà été importée, rien n'est créé. C'est
 *   ce qui fait qu'un second import du même fichier ne produit rien.
 *
 * ## Ce qui est stocké, et ce qui ne l'est pas
 *
 * La table `linkedin_connections` garde l'URL, le nom, la société, le poste et
 * la date de connexion : ce qu'il faut pour reconnaître la relation demain et
 * savoir si elle est récente. **L'adresse électronique du fichier n'y entre
 * pas** : elle sert au rapprochement, et à remplir la fiche créée, puis c'est
 * tout. Les relations importées se suppriment d'un geste (`deleteConnections`).
 *
 * ## Une fiche supprimée ne revient pas
 *
 * Une relation dont la fiche a été supprimée depuis garde sa ligne, détachée.
 * Au réimport, on tente de la **rattacher** (après une restauration de
 * sauvegarde, les fiches reviennent avec leur URL), mais on ne **recrée** pas :
 * quelqu'un qui a supprimé une fiche ne veut pas la voir renaître au prochain
 * export.
 */

export interface AmbiguousRow {
  readonly line: number;
  readonly name: string;
  readonly url: string;
  /** L'URL ou l'adresse sur laquelle plusieurs fiches répondent. */
  readonly on: string;
  readonly candidates: readonly { readonly id: string; readonly name: string }[];
}

export interface ImportReport {
  readonly ok: boolean;
  readonly message: string;
  readonly total: number;
  readonly matchedUrl: number;
  readonly matchedEmail: number;
  readonly created: number;
  readonly alreadyKnown: number;
  /** Relations dont la fiche a été supprimée depuis : laissées détachées. */
  readonly detached: number;
  readonly ambiguous: readonly AmbiguousRow[];
  readonly notes: number;
  readonly withoutUrl: number;
  readonly unreadableDates: number;
}

const EMPTY: Omit<ImportReport, "ok" | "message"> = {
  total: 0,
  matchedUrl: 0,
  matchedEmail: 0,
  created: 0,
  alreadyKnown: 0,
  detached: 0,
  ambiguous: [],
  notes: 0,
  withoutUrl: 0,
  unreadableDates: 0,
};

/** Garde-fou de taille : un export réel pèse quelques centaines de Ko. */
export const MAX_CSV_BYTES = 5 * 1024 * 1024;

/** Le nom d'une relation, par la seule fonction qui compose un nom (jalon 50). */
function nameOf(row: { readonly firstName: string; readonly lastName: string }): string {
  return personName(row);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count > 1 ? many : one}`;
}

export async function importConnections(csv: string): Promise<ImportReport> {
  const parsed = parseConnections(csv);
  if (!parsed.ok) return { ok: false, message: parsed.message, ...EMPTY };
  const file = parsed.file;

  const [contacts, known] = await Promise.all([
    prisma.contact.findMany({
      select: { id: true, linkedin: true, email: true, firstName: true, lastName: true },
    }),
    prisma.linkedinConnection.findMany({ select: { urlKey: true, contactId: true, match: true } }),
  ]);

  const index = indexContacts(contacts);
  const names = new Map(contacts.map((contact) => [contact.id, contactTitle(contact)]));
  const linkedinOf = new Map(contacts.map((contact) => [contact.id, contact.linkedin]));
  const existing = new Map(known.map((row) => [row.urlKey, row]));

  let matchedUrl = 0;
  let matchedEmail = 0;
  let created = 0;
  let alreadyKnown = 0;
  let detached = 0;
  const ambiguous: AmbiguousRow[] = [];

  for (const row of file.rows) {
    const before = existing.get(row.urlKey);
    const shared = {
      url: row.url,
      firstName: row.firstName,
      lastName: row.lastName,
      company: row.company,
      position: row.position,
      connectedOn: row.connectedOn,
    };

    // Déjà importée et toujours rattachée : rien à faire, sinon rafraîchir ce
    // que LinkedIn dit d'elle (un poste change, une date se précise).
    if (before !== undefined && before.contactId !== null) {
      alreadyKnown += 1;
      await prisma.linkedinConnection.update({ where: { urlKey: row.urlKey }, data: shared });
      continue;
    }

    const match = matchConnection(row, index);

    if (match.kind === "ambiguous") {
      const candidates = match.contactIds.map((id) => ({ id, name: names.get(id) ?? "Fiche" }));
      ambiguous.push({ line: row.line, name: nameOf(row), url: row.url, on: match.on, candidates });
      const detail = `Plusieurs fiches répondent à « ${match.on} » : ${candidates
        .map((candidate) => candidate.name)
        .join(", ")}.`;
      await prisma.linkedinConnection.upsert({
        where: { urlKey: row.urlKey },
        create: { urlKey: row.urlKey, ...shared, contactId: null, match: "ambiguous", detail },
        update: { ...shared, contactId: null, match: "ambiguous", detail },
      });
      existing.set(row.urlKey, { urlKey: row.urlKey, contactId: null, match: "ambiguous" });
      continue;
    }

    if (match.kind === "matched_url" || match.kind === "matched_email") {
      if (match.kind === "matched_url") matchedUrl += 1;
      else matchedEmail += 1;
      await prisma.$transaction(async (tx) => {
        await tx.linkedinConnection.upsert({
          where: { urlKey: row.urlKey },
          create: { urlKey: row.urlKey, ...shared, contactId: match.contactId, match: match.kind, detail: "" },
          update: { ...shared, contactId: match.contactId, match: match.kind, detail: "" },
        });
        // Reconnue par son adresse, la fiche n'avait pas d'URL LinkedIn : on la
        // pose, parce que « Copier et ouvrir » en a besoin. Un champ **vide**
        // seulement : une URL saisie à la main n'est jamais remplacée.
        if (match.kind === "matched_email" && (linkedinOf.get(match.contactId) ?? "").trim() === "") {
          await tx.contact.update({ where: { id: match.contactId }, data: { linkedin: row.url } });
        }
      });
      if (match.kind === "matched_email") {
        linkedinOf.set(match.contactId, row.url);
        addToIndex(index, { id: match.contactId, linkedin: row.url, email: "" });
      }
      existing.set(row.urlKey, { urlKey: row.urlKey, contactId: match.contactId, match: match.kind });
      continue;
    }

    // Aucune fiche. Si la relation était connue, sa fiche a été supprimée
    // depuis : on ne la recrée pas.
    if (before !== undefined && before.match !== "ambiguous") {
      detached += 1;
      continue;
    }

    const contactId = await prisma.$transaction(async (tx) => {
      const companyId = row.company === "" ? null : await resolveCompanyByName(tx, row.company);
      const contact = await tx.contact.create({
        data: {
          firstName: row.firstName,
          lastName: row.lastName,
          email: row.email,
          linkedin: row.url,
          title: row.position,
          lifecycle: "Lead",
          source: LINKEDIN_SOURCE,
          owner: await ownerOrDefault(tx, ""),
          notes: "Importé des relations LinkedIn.",
          companyId,
          searchText: searchText([row.firstName, row.lastName, row.email, row.position]),
          nameKey: contactNameKey({ firstName: row.firstName, lastName: row.lastName }),
          contactGroup: groupOfTitle(row.position),
          groupSetBy: "auto",
        },
        select: { id: true },
      });
      await tx.linkedinConnection.upsert({
        where: { urlKey: row.urlKey },
        create: { urlKey: row.urlKey, ...shared, contactId: contact.id, match: "created", detail: "" },
        update: { ...shared, contactId: contact.id, match: "created", detail: "" },
      });
      return contact.id;
    });

    created += 1;
    addToIndex(index, { id: contactId, linkedin: row.url, email: row.email });
    names.set(contactId, nameOf(row));
    linkedinOf.set(contactId, row.url);
    existing.set(row.urlKey, { urlKey: row.urlKey, contactId, match: "created" });
  }

  const parts = [
    `${plural(file.rows.length, "relation lue", "relations lues")}`,
    `${matchedUrl + matchedEmail} reconnue${matchedUrl + matchedEmail > 1 ? "s" : ""} (${matchedUrl} par URL, ${matchedEmail} par adresse)`,
    `${plural(created, "fiche créée", "fiches créées")}`,
    `${alreadyKnown} déjà connue${alreadyKnown > 1 ? "s" : ""}`,
  ];
  if (ambiguous.length > 0) {
    parts.push(`${plural(ambiguous.length, "ambiguë, listée et non rattachée", "ambiguës, listées et non rattachées")}`);
  }
  if (detached > 0) {
    parts.push(`${detached} dont la fiche a été supprimée depuis, non recréée${detached > 1 ? "s" : ""}`);
  }
  if (file.withoutUrl > 0) parts.push(`${plural(file.withoutUrl, "ligne sans URL ignorée", "lignes sans URL ignorées")}`);
  if (file.unreadableDates > 0) {
    parts.push(`${plural(file.unreadableDates, "date de connexion illisible", "dates de connexion illisibles")}`);
  }

  return {
    ok: true,
    message: `${parts.join(", ")}.`,
    total: file.rows.length,
    matchedUrl,
    matchedEmail,
    created,
    alreadyKnown,
    detached,
    ambiguous,
    notes: file.notes,
    withoutUrl: file.withoutUrl,
    unreadableDates: file.unreadableDates,
  };
}

/* --------------------------------------------------------------- l'écran --- */

export interface ConnectionsOverview {
  readonly total: number;
  readonly linked: number;
  readonly lastImportAt: Date | null;
  readonly ambiguous: readonly {
    readonly id: string;
    readonly name: string;
    readonly url: string;
    readonly detail: string;
  }[];
}

export async function readConnectionsOverview(): Promise<ConnectionsOverview> {
  const [total, linked, last, ambiguous] = await Promise.all([
    prisma.linkedinConnection.count(),
    prisma.linkedinConnection.count({ where: { contactId: { not: null } } }),
    prisma.linkedinConnection.findFirst({ orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
    prisma.linkedinConnection.findMany({
      where: { match: "ambiguous", contactId: null },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      select: { id: true, firstName: true, lastName: true, url: true, detail: true },
      take: 100,
    }),
  ]);
  return {
    total,
    linked,
    lastImportAt: last?.updatedAt ?? null,
    ambiguous: ambiguous.map((row) => ({
      id: row.id,
      name: nameOf(row),
      url: row.url,
      detail: row.detail,
    })),
  };
}

/**
 * **Efface les relations importées**, et elles seules.
 *
 * Les fiches créées par l'import restent : ce sont des contacts du CRM, avec
 * leur propre suppression, leur historique et leur consentement. Ce geste
 * retire la copie de l'export LinkedIn, c'est-à-dire la donnée personnelle que
 * ce jalon a fait entrer.
 */
export async function deleteConnections(): Promise<number> {
  const result = await prisma.linkedinConnection.deleteMany({});
  return result.count;
}
