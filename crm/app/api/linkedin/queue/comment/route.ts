import { commentSchema, prepareComment } from "@/lib/api/linkedin-queue";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, conflict, invalidPayload, jsonOk, notFound, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Un commentaire « à coller » : le lien du post et son texte, collés par
 * l'utilisateur. Le serveur ne charge jamais le lien.
 */
export async function POST(request: Request) {
  const off = linkedinOff();
  if (off !== null) return off;

  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = commentSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const outcome = await prepareComment(parsed.data);
    if (outcome.ok) return jsonOk(outcome);
    if (outcome.status === 404) return notFound(outcome.message);
    return outcome.status === 409 ? conflict(outcome.message) : badRequest(outcome.message);
  } catch (error) {
    return serverError("POST /api/linkedin/queue/comment", error);
  }
}
