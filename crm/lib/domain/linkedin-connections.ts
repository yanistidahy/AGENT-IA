import { parseGrid } from "./csv";
import { normaliseEmail, normaliseLinkedin } from "./lemlist";
import { fold } from "./text";

/**
 * **Le fichier « Connections » de l'export de données LinkedIn, lu tel qu'il
 * est livré.**
 *
 * C'est un fichier que l'utilisateur télécharge lui-même depuis ses paramètres
 * LinkedIn : le CRM ne lit aucune page linkedin.com, ni ici ni ailleurs.
 *
 * Trois particularités du format, et chacune a sa ligne ci-dessous :
 *
 * 1. il **commence par quelques lignes de notes** (« Notes: », puis une phrase
 *    sur les adresses manquantes). On cherche donc la ligne d'en-tête au lieu
 *    de supposer que c'est la première ;
 * 2. l'adresse est **presque toujours vide** : LinkedIn ne la donne que si le
 *    membre l'a permis. Le rapprochement commence donc par l'URL ;
 * 3. `Connected On` s'écrit « 10 Dec 2026 ». Une date illisible rend `null`,
 *    pas aujourd'hui : dater de l'import ferait remercier comme « nouvelle »
 *    une relation de trois ans.
 *
 * Pur, sans Prisma.
 */

export interface ConnectionRow {
  /** Le rang dans le fichier, en-tête et notes compris, pour nommer une ligne. */
  readonly line: number;
  readonly firstName: string;
  readonly lastName: string;
  readonly url: string;
  /** L'URL réduite à sa forme comparable (`normaliseLinkedin`). */
  readonly urlKey: string;
  readonly email: string;
  readonly company: string;
  readonly position: string;
  readonly connectedOn: Date | null;
}

export interface ConnectionsFile {
  readonly rows: readonly ConnectionRow[];
  /** Lignes de notes passées avant l'en-tête. */
  readonly notes: number;
  /** Lignes sans URL de profil : rien ne permet de les reconnaître demain. */
  readonly withoutUrl: number;
  /** Lignes dont la date de connexion n'a pas pu être lue. */
  readonly unreadableDates: number;
}

export type ConnectionsParse =
  | { readonly ok: true; readonly file: ConnectionsFile }
  | { readonly ok: false; readonly message: string };

const REQUIRED = ["first name", "last name", "url", "connected on"] as const;

const MONTHS: Readonly<Record<string, number>> = {
  jan: 0, janv: 0, january: 0, janvier: 0,
  feb: 1, fev: 1, fevr: 1, february: 1, fevrier: 1,
  mar: 2, mars: 2, march: 2,
  apr: 3, avr: 3, april: 3, avril: 3,
  may: 4, mai: 4,
  jun: 5, juin: 5, june: 5,
  jul: 6, juil: 6, july: 6, juillet: 6,
  aug: 7, aout: 7, august: 7,
  sep: 8, sept: 8, september: 8, septembre: 8,
  oct: 9, october: 9, octobre: 9,
  nov: 10, november: 10, novembre: 10,
  dec: 11, december: 11, decembre: 11,
};

/**
 * « 10 Dec 2026 », « 10 déc. 2026 » ou « 2026-12-10 », à midi UTC.
 *
 * Midi et non minuit : la date n'a pas d'heure, et minuit UTC tomberait la
 * veille dans tout fuseau à l'ouest de Greenwich.
 */
export function parseConnectedOn(value: string): Date | null {
  const text = value.trim();
  if (text === "") return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso !== null) {
    return build(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  }

  const worded = /^(\d{1,2})\s+([^\s\d]+)\s+(\d{4})$/.exec(text);
  if (worded !== null) {
    const month = MONTHS[fold(worded[2] ?? "").replace(/\.$/, "")];
    if (month === undefined) return null;
    return build(Number(worded[3]), month, Number(worded[1]));
  }
  return null;
}

function build(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month, day, 12));
  // `Date.UTC` reporte un 31 février au 3 mars : on refuse ce qui a débordé.
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return date;
}

function headerIndex(grid: readonly (readonly string[])[]): number {
  return grid.findIndex((row) => {
    const cells = row.map((cell) => fold(cell));
    return REQUIRED.every((name) => cells.includes(name));
  });
}

/**
 * Lit le fichier, notes comprises.
 *
 * Le séparateur est **la virgule, imposée** : c'est celui de l'export, et le
 * laisser deviner ferait prendre une note contenant un point-virgule pour la
 * preuve d'un autre format.
 */
export function parseConnections(input: string): ConnectionsParse {
  const grid = parseGrid(input, ",");
  const at = headerIndex(grid);
  if (at === -1) {
    return {
      ok: false,
      message:
        "Ce fichier n'est pas l'export « Connections » de LinkedIn : la ligne d'en-tête (First Name, Last Name, URL, Connected On) est introuvable.",
    };
  }

  const header = (grid[at] ?? []).map((cell) => fold(cell));
  const column = (name: string) => header.indexOf(name);
  const index = {
    firstName: column("first name"),
    lastName: column("last name"),
    url: column("url"),
    email: column("email address"),
    company: column("company"),
    position: column("position"),
    connectedOn: column("connected on"),
  };

  const rows: ConnectionRow[] = [];
  let withoutUrl = 0;
  let unreadableDates = 0;

  for (let offset = at + 1; offset < grid.length; offset += 1) {
    const cells = grid[offset] ?? [];
    const read = (position: number) => (position === -1 ? "" : (cells[position] ?? "").trim());

    const url = read(index.url);
    const urlKey = normaliseLinkedin(url);
    if (urlKey === "") {
      withoutUrl += 1;
      continue;
    }

    const rawDate = read(index.connectedOn);
    const connectedOn = parseConnectedOn(rawDate);
    if (rawDate !== "" && connectedOn === null) unreadableDates += 1;

    rows.push({
      line: offset + 1,
      firstName: read(index.firstName),
      lastName: read(index.lastName),
      url,
      urlKey,
      email: normaliseEmail(read(index.email)),
      company: read(index.company),
      position: read(index.position),
      connectedOn,
    });
  }

  return { ok: true, file: { rows, notes: at, withoutUrl, unreadableDates } };
}

/* ------------------------------------------------------ le rapprochement --- */

export interface KnownContact {
  readonly id: string;
  readonly linkedin: string;
  readonly email: string;
}

export type ConnectionMatch =
  | { readonly kind: "matched_url"; readonly contactId: string }
  | { readonly kind: "matched_email"; readonly contactId: string }
  | { readonly kind: "ambiguous"; readonly on: string; readonly contactIds: readonly string[] }
  | { readonly kind: "none" };

/** Les fiches du CRM, rangées par les deux clés de rapprochement. */
export interface ContactIndex {
  readonly byUrl: Map<string, string[]>;
  readonly byEmail: Map<string, string[]>;
}

function push(map: Map<string, string[]>, key: string, id: string): void {
  if (key === "") return;
  const list = map.get(key);
  if (list === undefined) map.set(key, [id]);
  else if (!list.includes(id)) list.push(id);
}

export function indexContacts(contacts: readonly KnownContact[]): ContactIndex {
  const index: ContactIndex = { byUrl: new Map(), byEmail: new Map() };
  for (const contact of contacts) addToIndex(index, contact);
  return index;
}

/** Une fiche créée pendant l'import entre dans l'index : la ligne suivante la retrouve. */
export function addToIndex(index: ContactIndex, contact: KnownContact): void {
  push(index.byUrl, normaliseLinkedin(contact.linkedin), contact.id);
  push(index.byEmail, normaliseEmail(contact.email), contact.id);
}

/**
 * **Par URL LinkedIn, puis par adresse, et jamais de fusion.**
 *
 * L'ordre est celui du brief, et l'inverse de lemlist (jalon 111) : ici l'URL
 * est toujours présente et l'adresse presque jamais. Deux fiches qui répondent
 * au même critère rendent `ambiguous` : choisir « la première » attribuerait la
 * relation à la mauvaise personne, et deviner n'est pas une décision de
 * programme.
 */
export function matchConnection(
  row: Pick<ConnectionRow, "urlKey" | "email">,
  index: ContactIndex,
): ConnectionMatch {
  const byUrl = index.byUrl.get(row.urlKey) ?? [];
  if (byUrl.length > 1) return { kind: "ambiguous", on: row.urlKey, contactIds: [...byUrl] };
  const urlHit = byUrl[0];
  if (urlHit !== undefined) return { kind: "matched_url", contactId: urlHit };

  if (row.email !== "") {
    const byEmail = index.byEmail.get(row.email) ?? [];
    if (byEmail.length > 1) return { kind: "ambiguous", on: row.email, contactIds: [...byEmail] };
    const emailHit = byEmail[0];
    if (emailHit !== undefined) return { kind: "matched_email", contactId: emailHit };
  }

  return { kind: "none" };
}

/** Le repère que porte une fiche créée par cet import, écrit une fois. */
export const LINKEDIN_SOURCE = "relation LinkedIn";
