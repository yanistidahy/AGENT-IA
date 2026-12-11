import {
  linkedinSettingsSchema,
  readLinkedinSettings,
  updateLinkedinSettings,
} from "@/lib/api/linkedin-config";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, invalidPayload, jsonOk, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    return jsonOk(await readLinkedinSettings());
  } catch (error) {
    return serverError("GET /api/linkedin/settings", error);
  }
}

/** Les réglages LinkedIn : fin de lemlist, plafond, délai de remerciement, voix. */
export async function PUT(request: Request) {
  const off = linkedinOff();
  if (off !== null) return off;

  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = linkedinSettingsSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const outcome = await updateLinkedinSettings(parsed.data);
    return outcome.ok ? jsonOk(outcome.settings) : badRequest(outcome.message);
  } catch (error) {
    return serverError("PUT /api/linkedin/settings", error);
  }
}
