import { z } from "zod";
import { readContactState, setTutoiement } from "@/lib/api/linkedin-queue";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, invalidPayload, jsonOk, notFound, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ tutoiement: z.boolean() });

/** Ce que la fiche montre de LinkedIn : registre, brouillon en attente, dernier envoi. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const off = linkedinOff();
  if (off !== null) return off;
  const { id } = await context.params;
  try {
    const state = await readContactState(id);
    return state === null ? notFound("Contact introuvable.") : jsonOk(state);
  } catch (error) {
    return serverError("GET /api/linkedin/contact/[id]", error);
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const off = linkedinOff();
  if (off !== null) return off;
  const { id } = await context.params;

  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const done = await setTutoiement(id, parsed.data.tutoiement);
    return done ? jsonOk({ tutoiement: parsed.data.tutoiement }) : notFound("Contact introuvable.");
  } catch (error) {
    return serverError("PUT /api/linkedin/contact/[id]", error);
  }
}
