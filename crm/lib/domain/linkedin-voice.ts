import { stripDashes } from "./em-dash";
import { fold } from "./text";

/**
 * **La voix LinkedIn, imposée après le modèle et non seulement demandée.**
 *
 * Une consigne de prompt est une intention : elle tient presque toujours, et
 * « presque » ne suffit pas quand le texte part sous le nom d'une vraie
 * personne (jalons 33 et 58). Tout ce qui est **vérifiable** est donc vérifié
 * ici, au retour du modèle comme à chaque retouche à la main, et un brouillon
 * qui viole une règle n'est jamais présenté comme prêt : il porte la liste de
 * ce qui ne va pas, en clair.
 *
 * Deux gestes, et l'ordre compte : **corriger** ce qui se corrige sans changer
 * le sens (le tiret long, la formule de fin), puis **refuser** le reste en le
 * nommant. Corriger un lien ou un terme interdit reviendrait à réécrire la
 * phrase à la place de son auteur.
 *
 * Pur, sans Prisma : chaque règle se teste sans base ni modèle.
 */

/* ------------------------------------------------- les termes interdits ---- */

/**
 * Les interdits du brief, **écrits dans le code** : ils ne se retirent pas d'un
 * écran. L'utilisateur en ajoute dans `/reglages` (noms de marques, de clients,
 * d'écoles) ; il n'en enlève pas ici.
 *
 * Comparés pliés (sans accents, en minuscules) et par inclusion : « sans code »
 * attrape « sans code » comme « Sans Code », « cosmetique » attrape le
 * singulier et le pluriel.
 */
export const BASE_FORBIDDEN_TERMS: readonly string[] = [
  "sans code",
  "sans-code",
  "no code",
  "no-code",
  "nocode",
  "mes etudes",
  "mon diplome",
  "mon ecole",
  "etudiant",
  "immatricul",
  "cosmetique",
];

/** La liste de l'utilisateur, une valeur par ligne, pliée et dédoublonnée. */
export function parseTerms(raw: string): string[] {
  const seen: string[] = [];
  for (const line of raw.split("\n")) {
    const term = fold(line);
    if (term !== "" && !seen.includes(term)) seen.push(term);
  }
  return seen;
}

/** Les termes de base et ceux de l'utilisateur, dans cet ordre. */
export function forbiddenTerms(userTerms: string): string[] {
  const all = [...BASE_FORBIDDEN_TERMS];
  for (const term of parseTerms(userTerms)) {
    if (!all.includes(term)) all.push(term);
  }
  return all;
}

/* ------------------------------------------------------- les motifs -------- */

const LINK = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|fr|io|net|org|co|ai|app|dev|eu|be|ch)\b/i;
const HASHTAG = /(^|\s)#[\p{L}\p{N}_]+/u;
const BRAND = /aura\s*-?\s*flow/i;
const PLACEHOLDER = /\[[^\]]*\]|\{\{[^}]*\}\}|\bXXX+\b/;

/** Ce qui annonce un produit ou une démonstration : interdit en premier message. */
const PITCH: readonly RegExp[] = [
  /\bd[ée]mo(?:nstration)?s?\b/i,
  /\b(?:notre|nos|mon|mes)\s+(?:produits?|solutions?|outils?|offres?|assistants?|services?|logiciels?|plateformes?)\b/i,
];

/** Les formules qu'un humain sobre n'écrit pas à un inconnu. */
const ENTHUSIASM: readonly string[] = [
  "j'adore",
  "j adore",
  "j’adore",
  "genial",
  "incroyable",
  "fantastique",
  "magnifique",
  "bluffant",
  "coup de coeur",
  "trop bien",
];

/** Un commentaire qui aurait pu être posé sous n'importe quel post. */
const GENERIC_COMMENT: readonly RegExp[] = [
  /\b(?:super|excellent|tres bon|tres beau|bel|beau|top|genial)\s+(?:post|partage|article|contenu)\b/,
  /\bbravo pour (?:ce|cet|le|ton|votre) (?:post|partage|article)\b/,
  /\bmerci pour (?:ce|cet|le|ton|votre) (?:post|partage|article)\b/,
  /^(?:tres interessant|totalement d'accord|tout a fait d'accord|bien dit|bravo)\s*[.!]*$/,
];

const THANKS = /\bmerci\b/;
const THANKS_OBJECT = /connexion|connecte|invitation|accept|ajout|reseau|mise en relation/;

// « ton » est laissé de côté : c'est aussi un nom (« le ton du post »), et un
// tutoiement ne tient jamais sur ce seul mot.
const TU = /(?:^|[^\p{L}])(?:tu|toi|te|ta|tes|t['’](?=\p{L}))(?![\p{L}])/iu;
const VOUS = /(?:^|[^\p{L}])(?:vous|votre|vos)(?![\p{L}])/iu;

export const DM_CLOSING = "À bientôt";

/* ------------------------------------------------------- le verdict -------- */

export interface Verdict {
  /** Le texte après corrections : c'est lui qu'on enregistre et qu'on montre. */
  readonly text: string;
  /** Les règles violées, une phrase chacune. Vide = prêt. */
  readonly issues: readonly string[];
  /** Ce que le serveur a corrigé de lui-même, pour que l'écran le dise. */
  readonly corrections: readonly string[];
}

interface SharedContext {
  readonly forbidden: readonly string[];
  /**
   * Les sociétés clientes du CRM, **hors celle du destinataire** : citer un
   * client sans son accord est interdit, parler à quelqu'un de sa propre maison
   * ne l'est pas.
   */
  readonly clientNames: readonly string[];
}

export interface DmContext extends SharedContext {
  /** Personne ne lui a encore écrit sur LinkedIn. */
  readonly firstMessage: boolean;
  /** La relation est assez récente pour devoir être remerciée d'abord. */
  readonly mustThank: boolean;
  readonly tutoiement: boolean;
  readonly maxChars: number;
}

export interface CommentContext extends SharedContext {
  readonly postText: string;
  /** Les derniers commentaires rédigés, pour ne pas ouvrir deux fois pareil. */
  readonly recent: readonly string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sharedIssues(text: string, context: SharedContext): string[] {
  const issues: string[] = [];
  const folded = fold(text);

  if (LINK.test(text)) issues.push("Contient un lien.");
  if (PLACEHOLDER.test(text)) issues.push("Contient un passage à compléter.");

  for (const term of context.forbidden) {
    if (term !== "" && folded.includes(term)) {
      issues.push(`Contient un terme interdit : « ${term} ».`);
    }
  }
  for (const name of context.clientNames) {
    const needle = fold(name);
    // Un nom trop court (« Io ») se retrouverait dans n'importe quel mot.
    if (needle.length < 3) continue;
    if (new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`).test(folded)) {
      issues.push(`Cite un client : « ${name} ».`);
    }
  }
  return issues;
}

/**
 * Ramène la fin du message à « À bientôt », seule sur sa ligne.
 *
 * Trois formes observées chez un modèle : la formule suivie d'un prénom (il
 * signe), la formule avec une virgule, ou pas de formule du tout. Les deux
 * premières se **coupent** à la formule ; la troisième se **complète**. Le
 * résultat est le même dans les trois cas, et c'est ce qui en fait une
 * garantie.
 */
export function enforceClosing(text: string): { text: string; changed: boolean } {
  const lines = text.trimEnd().split("\n");
  const isClosing = (line: string) => /^a bientot[\s,.!]*$/.test(fold(line));

  // La formule dans les trois dernières lignes : tout ce qui la suit est une
  // signature, et un DM ne se signe pas.
  for (let index = lines.length - 1; index >= Math.max(0, lines.length - 3); index -= 1) {
    if (isClosing(lines[index] ?? "")) {
      const kept = [...lines.slice(0, index), DM_CLOSING].join("\n");
      return { text: kept, changed: kept !== text };
    }
  }

  // La formule en fin de dernière phrase (« … Au plaisir, à bientôt ! »).
  const inline = /[\s,]*[àa] bient[ôo]t[\s,.!]*$/i;
  if (inline.test(text.trimEnd())) {
    const body = text.trimEnd().replace(inline, "").trimEnd();
    const kept = body === "" ? DM_CLOSING : `${body}\n\n${DM_CLOSING}`;
    return { text: kept, changed: true };
  }

  const body = text.trimEnd();
  return { text: body === "" ? "" : `${body}\n\n${DM_CLOSING}`, changed: true };
}

/** La première phrase, une fois l'appel (« Bonjour Léa, ») passé. */
function opening(text: string): string {
  const withoutGreeting = text
    .trimStart()
    .replace(/^(?:bonjour|bonsoir|hello|salut|coucou)[^\n,!.]*[,!.]?\s*/i, "");
  const end = withoutGreeting.search(/[.!?\n]/);
  return end === -1 ? withoutGreeting : withoutGreeting.slice(0, end);
}

/**
 * **Un DM : corrigé, puis jugé.**
 *
 * Le tiret long est retiré par le filtre d'Alex (`stripDashes`, jalon 58) et la
 * formule de fin posée par `enforceClosing` : deux corrections qui ne changent
 * pas le sens. Tout le reste est un refus nommé.
 */
export function finaliseDm(raw: string, context: DmContext): Verdict {
  const corrections: string[] = [];
  let text = raw.trim();

  const dashed = stripDashes(text);
  if (dashed !== text) {
    corrections.push("Tiret long retiré.");
    text = dashed;
  }
  if (text === "") return { text, issues: ["Le brouillon est vide."], corrections };

  const closed = enforceClosing(text);
  if (closed.changed) {
    corrections.push(`Fin ramenée à « ${DM_CLOSING} ».`);
    text = closed.text;
  }

  const issues = sharedIssues(text, context);
  const folded = fold(text);

  if (context.firstMessage) {
    if (BRAND.test(text)) issues.push("Nomme Aura Flow dans un premier message.");
    if (PITCH.some((pattern) => pattern.test(text))) {
      issues.push("Parle de produit ou de démo dans un premier message.");
    }
  }
  for (const formula of ENTHUSIASM) {
    if (folded.includes(fold(formula))) {
      issues.push(`Formule enthousiaste : « ${formula} ».`);
      break;
    }
  }
  if (context.mustThank) {
    const first = fold(opening(text));
    if (!THANKS.test(first) || !THANKS_OBJECT.test(first)) {
      issues.push("Ne commence pas par remercier de la connexion.");
    }
  }
  if (context.tutoiement ? VOUS.test(text) : TU.test(text)) {
    issues.push(
      context.tutoiement
        ? "Vouvoie alors que la fiche est marquée « tutoiement »."
        : "Tutoie alors que la fiche est au vouvoiement.",
    );
  }
  if (text.length > context.maxChars) {
    issues.push(`Trop long : ${text.length} caractères pour un plafond de ${context.maxChars}.`);
  }

  return { text, issues, corrections };
}

/** Les phrases d'un texte court, comptées sur leur ponctuation finale. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/** Les mots porteurs d'un texte : cinq lettres au moins, pliés, réduits à leur tête. */
function stems(text: string): Set<string> {
  const found = new Set<string>();
  for (const word of fold(text).split(/[^a-z0-9]+/)) {
    if (word.length >= 5) found.add(word.slice(0, 5));
  }
  return found;
}

function firstWords(text: string): string {
  return fold(text).split(/[^a-z0-9']+/).filter(Boolean).slice(0, 3).join(" ");
}

/**
 * **Un commentaire : une à trois phrases, sur ce post-là.**
 *
 * « Une vraie réaction au contenu » ne se prouve pas entièrement, mais son
 * contraire se détecte : un commentaire qui ne reprend **aucun** mot porteur du
 * post collé aurait pu être posé n'importe où. C'est la borne basse vérifiable,
 * et les formules passe-partout sont refusées par leur nom.
 */
export function finaliseComment(raw: string, context: CommentContext): Verdict {
  const corrections: string[] = [];
  let text = raw.trim();

  const dashed = stripDashes(text);
  if (dashed !== text) {
    corrections.push("Tiret long retiré.");
    text = dashed;
  }
  if (text === "") return { text, issues: ["Le brouillon est vide."], corrections };

  const issues = sharedIssues(text, context);
  const folded = fold(text);

  if (HASHTAG.test(text)) issues.push("Contient un hashtag.");
  const count = sentencesOf(text).length;
  if (count > 3) issues.push(`Trop long : ${count} phrases pour trois au plus.`);
  if (BRAND.test(text) || PITCH.some((pattern) => pattern.test(text))) {
    issues.push("Fait la promotion d'Aura Flow ou d'un produit.");
  }
  if (GENERIC_COMMENT.some((pattern) => pattern.test(folded))) {
    issues.push("Formule générique, qui irait sous n'importe quel post.");
  }

  const postStems = stems(context.postText);
  let shared = false;
  for (const stem of stems(text)) {
    if (postStems.has(stem)) {
      shared = true;
      break;
    }
  }
  if (!shared) issues.push("Ne reprend rien du post collé.");

  const start = firstWords(text);
  if (start !== "" && context.recent.some((previous) => firstWords(previous) === start)) {
    issues.push("Commence comme un commentaire récent.");
  }

  return { text, issues, corrections };
}

/* ------------------------------------------------ la réponse du modèle ----- */

export interface ModelReply {
  readonly text: string;
  /** Ce que le modèle dit ne pas savoir. Non vide = le brouillon n'est pas prêt. */
  readonly missing: string;
}

/**
 * Lit la réponse du modèle : un objet `{"text": …, "missing": …}`.
 *
 * `missing` est le contrat « aucun fait inventé » : quand le dossier ne suffit
 * pas, le modèle le **dit** au lieu de combler, et la ligne s'affiche comme
 * incomplète. `null` quand la réponse n'est pas lisible : on ne devine pas un
 * texte dans une réponse malformée.
 */
export function parseModelReply(raw: string): ModelReply | null {
  const json = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const bag = parsed as Record<string, unknown>;
  if (typeof bag["text"] !== "string") return null;
  return {
    text: bag["text"],
    missing: typeof bag["missing"] === "string" ? bag["missing"].trim() : "",
  };
}

/** Le verdict complet d'une réponse : les règles, plus le contexte manquant. */
export function withMissing(verdict: Verdict, missing: string): Verdict {
  if (missing === "") return verdict;
  return { ...verdict, issues: [`Contexte manquant : ${missing}`, ...verdict.issues] };
}

/* ------------------------------------------------ les consignes du prompt -- */

/**
 * Les mêmes règles, dites au modèle. Elles vivent à côté des vérifications
 * pour qu'on ne puisse pas en changer une sans voir l'autre.
 */
export function dmRules(context: {
  readonly mustThank: boolean;
  readonly firstMessage: boolean;
  readonly tutoiement: boolean;
  readonly maxChars: number;
}): string {
  return [
    "Tu écris un message privé LinkedIn que l'utilisateur enverra lui-même, de sa main.",
    `Très court (moins de ${context.maxChars} caractères), sobre, humain. Aucune formule enthousiaste (« j'adore », « génial »).`,
    context.tutoiement ? "Tutoie le destinataire." : "Vouvoie le destinataire.",
    context.mustThank
      ? "La connexion est récente : la première phrase le remercie de la connexion."
      : "",
    context.firstMessage
      ? "C'est un premier message : ne nomme jamais Aura Flow AI, aucun produit, aucune démo."
      : "",
    `Termine toujours par « ${DM_CLOSING} », seul sur la dernière ligne. Ne signe pas.`,
    "Aucun lien. Aucun tiret long.",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export const COMMENT_RULES = [
  "Tu écris un commentaire LinkedIn que l'utilisateur publiera lui-même, de sa main.",
  "Une à trois phrases. Une vraie réaction à ce que dit CE post : reprends un point précis du texte.",
  "Jamais générique (« Super post ! »). Aucun pitch, aucun lien, aucun hashtag, aucun tiret long.",
  "Varie la formulation : ne commence pas comme les commentaires récents fournis.",
].join("\n");

export const HONESTY_RULES = [
  "N'invente aucun fait : n'utilise que ce qui est écrit dans le dossier ci-dessous.",
  "Si le dossier ne suffit pas pour écrire quelque chose de vrai, écris le texte le plus simple possible et dis ce qui manque dans `missing`.",
  "N'évoque jamais : « sans code », les études de l'utilisateur, la date d'immatriculation de la société, une marque cosmétique, un client.",
  'Rends exclusivement un objet JSON : {"text": "…", "missing": "…"} (`missing` vide si rien ne manque).',
].join("\n");
