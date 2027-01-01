import { z } from "zod";
import { acquisitionOff } from "@/lib/api/acquisition-flag";
import { decideItem } from "@/lib/api/acquisition/items";
import { badRequest, conflict, invalidPayload, jsonOk, notFound, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const actionSchema = z
  .object({
    action: z.enum(["accept", "dismiss"]),
    /** Tri des réponses : la catégorie choisie, si elle diffère de la proposition. */
    category: z.string().max(40).optional(),
  })
  .strict();

/** « Valider » ou « Écarter » une proposition d'un agent. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const off = acquisitionOff();
  if (off !== null) return off;

  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = actionSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const outcome = await decideItem(id, parsed.data.action, parsed.data.category);
    if (outcome.ok) return jsonOk(outcome);
    return outcome.status === 404 ? notFound(outcome.message) : conflict(outcome.message);
  } catch (error) {
    return serverError("POST /api/acquisition/items/[id]", error);
  }
}
