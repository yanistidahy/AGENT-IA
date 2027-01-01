import { acquisitionOff } from "@/lib/api/acquisition-flag";
import { runAgent } from "@/lib/api/acquisition/runner";
import { isAgentSlug } from "@/lib/domain/acquisition";
import { jsonOk, notFound, serverError } from "@/lib/api/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * « Lancer maintenant » : le même moteur que le cron, sans la réservation du
 * jour. Le plafond du jour et l'unicité des propositions tiennent quand même.
 */
export async function POST(_request: Request, context: { params: Promise<{ slug: string }> }) {
  const off = acquisitionOff();
  if (off !== null) return off;

  const { slug } = await context.params;
  if (!isAgentSlug(slug)) return notFound("Agent inconnu.");
  try {
    return jsonOk(await runAgent(slug, { manual: true }));
  } catch (error) {
    return serverError("POST /api/acquisition/agents/[slug]/run", error);
  }
}
