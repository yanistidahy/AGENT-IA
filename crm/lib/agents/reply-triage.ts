import "server-only";
import { anthropic, describeAnthropicError } from "./runtime/client";
import { requestFor } from "./runtime/request";
import { modelFor } from "../api/reference";
import { budgetRefusal, recordUsage, usageOf } from "../api/usage";
import { parseTriage, triageAsk, triageSystem, type TriageVerdict } from "../domain/reply-triage";

/** L'agent au nom duquel le compteur de coût consigne chaque tri. */
export const TRIAGE_AGENT = "acquisition-replies";

export type TriageOutcome =
  | { readonly ok: true; readonly verdict: TriageVerdict }
  /** `budget` : le plafond mensuel est atteint — rien n'est parti, le passage s'arrête. */
  | { readonly ok: false; readonly budget: boolean; readonly message: string };

/**
 * **Un appel par réponse**, avec le socle de tous les appels du CRM : plafond
 * mensuel vérifié avant (`budgetRefusal`), requête composée par `requestFor`,
 * coût consigné par `recordUsage`. Le texte envoyé est celui de la réponse
 * seule, citation retirée ; il n'est ni journalisé ni stocké.
 */
export async function triageReply(text: string): Promise<TriageOutcome> {
  const refusal = await budgetRefusal();
  if (refusal !== null) return { ok: false, budget: true, message: refusal };

  const model = await modelFor("triage");
  try {
    const response = await anthropic().messages.create({
      ...requestFor("triage", model),
      system: triageSystem(),
      messages: [{ role: "user", content: triageAsk(text) }],
    });

    await recordUsage({
      agentId: TRIAGE_AGENT,
      purpose: "triage",
      model,
      usage: usageOf(response.usage),
      detail: "reply-triage",
    });

    const raw = response.content
      .filter((part): part is { type: "text"; text: string } & typeof part => part.type === "text")
      .map((part) => part.text)
      .join("")
      .trim();
    return { ok: true, verdict: parseTriage(raw) };
  } catch (error) {
    return { ok: false, budget: false, message: describeAnthropicError(error) };
  }
}
