import { z } from "zod";
import {
  markPublished,
  markSent,
  markSkipped,
  regenerate,
  saveText,
  type GestureOutcome,
} from "@/lib/api/linkedin-queue";
import { publishViaApi } from "@/lib/api/linkedin-publish";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, conflict, invalidPayload, jsonOk, notFound, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const textSchema = z.object({ text: z.string().max(8000) });
const actionSchema = z.object({ action: z.enum(["sent", "skip", "regenerate", "published", "api"]) });

function respond(outcome: GestureOutcome) {
  if (outcome.ok) return jsonOk(outcome);
  if (outcome.status === 404) return notFound(outcome.message);
  return outcome.status === 409 ? conflict(outcome.message) : badRequest(outcome.message);
}

/** Une retouche à la main : enregistrée et jugée par les mêmes règles de voix. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const off = linkedinOff();
  if (off !== null) return off;

  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = textSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    return respond(await saveText(id, parsed.data.text));
  } catch (error) {
    return serverError("PATCH /api/linkedin/queue/[id]", error);
  }
}

/**
 * Les gestes d'une ligne : « Envoyé », « Passer », « Régénérer », « Publié »,
 * et pour un commentaire prêt, « Publier par l'API » (jalon 119).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const off = linkedinOff();
  if (off !== null) return off;

  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = actionSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    switch (parsed.data.action) {
      case "sent":
        return respond(await markSent(id));
      case "skip":
        return respond(await markSkipped(id));
      case "regenerate":
        return respond(await regenerate(id));
      case "published":
        return respond(await markPublished(id));
      case "api":
        return respond(await publishViaApi(id));
    }
  } catch (error) {
    return serverError("POST /api/linkedin/queue/[id]", error);
  }
}
