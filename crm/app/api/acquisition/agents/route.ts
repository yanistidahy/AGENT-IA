import { acquisitionOff } from "@/lib/api/acquisition-flag";
import { agentPatchSchema, readAgents, updateAgent } from "@/lib/api/acquisition/agents";
import { badRequest, invalidPayload, jsonOk, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const off = acquisitionOff();
  if (off !== null) return off;
  try {
    return jsonOk({ agents: await readAgents() });
  } catch (error) {
    return serverError("GET /api/acquisition/agents", error);
  }
}

/** Allumer, choisir le mode, fixer le plafond, choisir la campagne. */
export async function PATCH(request: Request) {
  const off = acquisitionOff();
  if (off !== null) return off;

  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = agentPatchSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const outcome = await updateAgent(parsed.data);
    return outcome.ok ? jsonOk(outcome) : badRequest(outcome.message);
  } catch (error) {
    return serverError("PATCH /api/acquisition/agents", error);
  }
}
