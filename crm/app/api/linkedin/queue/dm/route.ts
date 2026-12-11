import { z } from "zod";
import { prepareDm } from "@/lib/api/linkedin-queue";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, conflict, invalidPayload, jsonOk, notFound, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const schema = z.object({ contactId: z.string().trim().min(1).max(60) });

/** « Préparer un DM » depuis une fiche : une ligne de plus, un appel au modèle. */
export async function POST(request: Request) {
  const off = linkedinOff();
  if (off !== null) return off;

  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const outcome = await prepareDm(parsed.data.contactId);
    if (outcome.ok) return jsonOk(outcome);
    if (outcome.status === 404) return notFound(outcome.message);
    return outcome.status === 409 ? conflict(outcome.message) : badRequest(outcome.message);
  } catch (error) {
    return serverError("POST /api/linkedin/queue/dm", error);
  }
}
