import "server-only";
import { anthropic, describeAnthropicError } from "./runtime/client";
import { requestFor } from "./runtime/request";
import { modelFor } from "../api/reference";
import { budgetRefusal, recordUsage, usageOf } from "../api/usage";
import {
  COMMENT_RULES,
  HONESTY_RULES,
  dmRules,
  parseModelReply,
} from "../domain/linkedin-voice";

/**
 * **Les brouillons LinkedIn : un appel, une réponse, aucune boucle.**
 *
 * Le cadre est celui d'Alex (jalon 32) et rien n'y est ajouté : le même client
 * (`anthropic()`), la même forme de requête par usage (`requestFor("draft")`),
 * le même modèle réglable (`modelFor("draft")`), le même plafond mensuel
 * vérifié **avant** l'appel (`budgetRefusal`), et la même ligne de compteur
 * (`recordUsage`). Pas d'outil, pas de tour, pas d'orchestration : le modèle
 * reçoit un dossier borné et rend un objet `{text, missing}`.
 *
 * **Ce module ne juge pas le texte.** Les règles de voix sont appliquées par
 * l'appelant, au retour, avec `finaliseDm` / `finaliseComment` : les mêmes
 * fonctions qui jugent ensuite chaque retouche faite à la main. Une règle
 * vérifiée à deux endroits finit par l'être différemment.
 *
 * Le prompt d'Alex n'est **pas** repris : il porte le discours de l'entreprise,
 * et un premier message LinkedIn ne doit nommer ni Aura Flow AI, ni produit, ni
 * démo. Lui donner ce contexte pour lui demander ensuite de s'en taire serait
 * organiser la fuite.
 */

/** L'agent au nom duquel la dépense est comptée : la rédaction est son usage. */
const DRAFT_AGENT = "alex";

/** Les deux marqueurs que le substitut de recette reconnaît dans la demande. */
export const DM_MARKER = "Canal : message privé LinkedIn";
export const COMMENT_MARKER = "Canal : commentaire LinkedIn";

export interface DmBrief {
  readonly firstName: string;
  readonly lastName: string;
  readonly title: string;
  readonly company: string;
  /** Ce que le CRM sait de l'activité de la société (niche, description). */
  readonly companyActivity: string;
  /** La note que l'utilisateur a laissée pour la rédaction (jalon 53). */
  readonly note: string;
  readonly reasonText: string;
  /** « 10/12/2026 (il y a 3 jours) », ou vide quand la date est inconnue. */
  readonly connectedLabel: string;
  /** Le dernier message LinkedIn déjà envoyé, s'il y en a un. */
  readonly previousMessage: string;
  readonly mustThank: boolean;
  readonly firstMessage: boolean;
  readonly tutoiement: boolean;
  readonly maxChars: number;
  /** Exemples et tournures de l'utilisateur, tels qu'il les a écrits. */
  readonly voice: string;
  readonly forbidden: readonly string[];
}

export interface CommentBrief {
  readonly postText: string;
  readonly authorName: string;
  readonly recent: readonly string[];
  readonly voice: string;
  readonly forbidden: readonly string[];
}

export type DraftOutcome =
  | { readonly ok: true; readonly text: string; readonly missing: string }
  | { readonly ok: false; readonly message: string };

function line(label: string, value: string): string {
  return value.trim() === "" ? "" : `- ${label} : ${value.trim()}`;
}

function block(lines: readonly string[]): string {
  return lines.filter((entry) => entry !== "").join("\n");
}

function voiceBlock(voice: string, forbidden: readonly string[]): string {
  return block([
    voice.trim() === "" ? "" : `Exemples et préférences de l'utilisateur :\n${voice.trim()}`,
    forbidden.length === 0 ? "" : `Termes à ne jamais écrire : ${forbidden.join(", ")}.`,
  ]);
}

export function dmSystem(brief: DmBrief): string {
  return [dmRules(brief), HONESTY_RULES, voiceBlock(brief.voice, brief.forbidden)]
    .filter((part) => part !== "")
    .join("\n\n");
}

export function dmAsk(brief: DmBrief): string {
  return block([
    DM_MARKER,
    "",
    "Destinataire",
    line("Prénom", brief.firstName),
    line("Nom", brief.lastName),
    line("Poste", brief.title),
    line("Société", brief.company),
    line("Activité de la société", brief.companyActivity),
    line("En relation depuis", brief.connectedLabel),
    line("Note de l'utilisateur", brief.note),
    "",
    `Pourquoi ce message : ${brief.reasonText}`,
    `Registre : ${brief.tutoiement ? "tutoiement" : "vouvoiement"}`,
    `Remercier de la connexion : ${brief.mustThank ? "oui" : "non"}`,
    `Premier message : ${brief.firstMessage ? "oui" : "non"}`,
    brief.previousMessage.trim() === ""
      ? ""
      : `\nDernier message déjà envoyé (ne pas le répéter) :\n${brief.previousMessage.trim()}`,
  ]);
}

export function commentSystem(brief: CommentBrief): string {
  return [COMMENT_RULES, HONESTY_RULES, voiceBlock(brief.voice, brief.forbidden)]
    .filter((part) => part !== "")
    .join("\n\n");
}

export function commentAsk(brief: CommentBrief): string {
  return block([
    COMMENT_MARKER,
    "",
    brief.authorName.trim() === "" ? "" : `Auteur du post : ${brief.authorName.trim()}`,
    "Texte du post, collé par l'utilisateur :",
    "<<<",
    brief.postText.trim(),
    ">>>",
    brief.recent.length === 0
      ? ""
      : `\nCommentaires récents (ne pas commencer de la même façon) :\n${brief.recent
          .map((text) => `- ${text.replace(/\s+/g, " ").slice(0, 160)}`)
          .join("\n")}`,
  ]);
}

async function complete(system: string, ask: string, detail: string): Promise<DraftOutcome> {
  // Le plafond mensuel est vérifié avant l'appel, pas pendant (jalon 36).
  const refusal = await budgetRefusal();
  if (refusal !== null) return { ok: false, message: refusal };

  const model = await modelFor("draft");

  try {
    const response = await anthropic().messages.create({
      ...requestFor("draft", model),
      system,
      messages: [{ role: "user", content: ask }],
    });

    await recordUsage({
      agentId: DRAFT_AGENT,
      purpose: "draft",
      model,
      usage: usageOf(response.usage),
      detail,
    });

    const raw = response.content
      .filter((part): part is { type: "text"; text: string } & typeof part => part.type === "text")
      .map((part) => part.text)
      .join("")
      .trim();

    const reply = parseModelReply(raw);
    if (reply === null) {
      return { ok: false, message: "Le modèle n'a pas rendu un brouillon lisible. Régénérez." };
    }
    return { ok: true, text: reply.text, missing: reply.missing };
  } catch (error) {
    return { ok: false, message: describeAnthropicError(error) };
  }
}

export function draftDm(brief: DmBrief): Promise<DraftOutcome> {
  return complete(dmSystem(brief), dmAsk(brief), "linkedin-dm");
}

export function draftComment(brief: CommentBrief): Promise<DraftOutcome> {
  return complete(commentSystem(brief), commentAsk(brief), "linkedin-comment");
}
