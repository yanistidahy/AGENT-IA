/**
 * **Le texte d'une réponse, tiré d'un message brut** — pur, sans réseau.
 *
 * Le tri des réponses (jalon 121) est le seul endroit du CRM qui lit le corps
 * d'un message reçu ; le relevé du jalon 41 reste aux en-têtes. Ce module prend
 * la source RFC 822 telle qu'IMAP la rend (chaîne « binaire », un caractère par
 * octet) et en tire ce que le correspondant a écrit, **sans ce qu'il cite** :
 * envoyer au modèle notre propre message en plus de sa réponse paierait deux
 * fois, et ferait classer notre prose au lieu de la sienne.
 *
 * Ce qui en sort n'est jamais stocké en entier : seul un extrait **vérifié**
 * (présent mot pour mot dans la réponse) est gardé pour l'écran de validation,
 * et effacé dès la décision.
 */

/** Ce qui part au modèle, au plus. Une réponse de prospection tient en bien moins. */
export const REPLY_TEXT_MAX = 2000;

/** L'extrait gardé pour l'écran, au plus. */
export const REPLY_QUOTE_MAX = 200;

/** Octets lus au plus par message : une pièce jointe ne se télécharge pas. */
export const REPLY_SOURCE_MAX_BYTES = 65_536;

interface Part {
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string;
}

function splitPart(raw: string): Part {
  const match = /\r?\n\r?\n/.exec(raw);
  const head = match === null ? raw : raw.slice(0, match.index);
  const body = match === null ? "" : raw.slice(match.index + match[0].length);
  const headers = new Map<string, string>();
  let last = "";
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && last !== "") {
      headers.set(last, `${headers.get(last) ?? ""} ${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    last = line.slice(0, colon).trim().toLowerCase();
    headers.set(last, line.slice(colon + 1).trim());
  }
  return { headers, body };
}

function param(value: string, name: string): string {
  const match = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(value);
  return (match?.[1] ?? match?.[2] ?? "").trim();
}

function toBytes(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index) & 0xff;
  return bytes;
}

function decodeTransfer(body: string, encoding: string): Uint8Array {
  const kind = encoding.toLowerCase();
  if (kind === "base64") {
    const clean = body.replace(/[^A-Za-z0-9+/=]/g, "");
    try {
      return toBytes(atob(clean));
    } catch {
      return new Uint8Array();
    }
  }
  if (kind === "quoted-printable") {
    const joined = body.replace(/=\r?\n/g, "");
    return toBytes(joined.replace(/=([0-9A-Fa-f]{2})/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16))));
  }
  return toBytes(body);
}

function decodeCharset(bytes: Uint8Array, charset: string): string {
  const label = charset === "" ? "utf-8" : charset.toLowerCase();
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    // Jeu inconnu : l'UTF-8 sans erreur fatale rend le plus lisible.
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

/** Le premier texte lisible : `text/plain` d'abord, `text/html` à défaut. */
function readablePart(raw: string, depth = 0): { readonly kind: "plain" | "html"; readonly text: string } | null {
  if (depth > 6) return null;
  const part = splitPart(raw);
  const type = part.headers.get("content-type") ?? "text/plain";
  const mime = (type.split(";")[0] ?? "").trim().toLowerCase();

  if (mime.startsWith("multipart/")) {
    const boundary = param(type, "boundary");
    if (boundary === "") return null;
    const chunks = part.body.split(`--${boundary}`).slice(1);
    let html: { kind: "plain" | "html"; text: string } | null = null;
    for (const chunk of chunks) {
      if (chunk.startsWith("--")) break;
      const found = readablePart(chunk.replace(/^\r?\n/, ""), depth + 1);
      if (found?.kind === "plain") return found;
      if (found !== null && html === null) html = found;
    }
    return html;
  }

  if (mime !== "text/plain" && mime !== "text/html") return null;
  const disposition = (part.headers.get("content-disposition") ?? "").toLowerCase();
  if (disposition.startsWith("attachment")) return null;
  const bytes = decodeTransfer(part.body, part.headers.get("content-transfer-encoding") ?? "7bit");
  const text = decodeCharset(bytes, param(type, "charset"));
  return mime === "text/html" ? { kind: "html", text: htmlToText(text) } : { kind: "plain", text };
}

/** Une ligne qui ouvre la citation de notre message, en français ou en anglais. */
const QUOTE_OPENERS: readonly RegExp[] = [
  /^le .{3,200} a écrit\s*:?\s*$/i,
  /^on .{3,200} wrote\s*:?\s*$/i,
  /^-{2,}\s*(message d'origine|original message|message transféré|forwarded message)/i,
  /^(de|from)\s*:\s*.+/i,
  /^_{8,}\s*$/,
];

/**
 * Ce que le correspondant a écrit, **sans la citation** de notre message ni sa
 * signature, espaces resserrés, borné à `REPLY_TEXT_MAX`.
 */
export function newReplyText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    // « Le lun. 5 janv. 2027 à 10:00, Yanis <y@a.fr> a » / « écrit : » : un
    // client coupe souvent l'en-tête de citation sur deux lignes.
    const joined = `${line} ${(lines[index + 1] ?? "").trim()}`.trim();
    if (QUOTE_OPENERS.some((opener) => opener.test(line) || opener.test(joined))) break;
    if (line === "--" || line === "-- ") break;
    if (line.startsWith(">")) continue;
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, REPLY_TEXT_MAX);
}

/** Le texte d'une réponse depuis sa source brute. Vide si rien n'est lisible. */
export function replyTextFromSource(binary: string): string {
  const found = readablePart(binary);
  return found === null ? "" : newReplyText(found.text);
}

function squeeze(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * **Un extrait n'est gardé que s'il est dans la réponse, mot pour mot.**
 *
 * Le modèle rend un extrait qui justifie sa catégorie. S'il l'a reformulé ou
 * inventé, il n'est pas montré : l'écran ne doit jamais attribuer à quelqu'un
 * une phrase qu'il n'a pas écrite. Espaces et casse ne comptent pas.
 */
export function verifiedQuote(quote: string, text: string): string {
  const candidate = quote.trim().replace(/^["«“]\s*|\s*["»”]$/g, "").trim();
  if (candidate === "" || !squeeze(text).includes(squeeze(candidate))) return "";
  // Tronqué **après** vérification : un début de phrase reste mot pour mot.
  return candidate.length > REPLY_QUOTE_MAX ? `${candidate.slice(0, REPLY_QUOTE_MAX - 1).trimEnd()}…` : candidate;
}
