import { z } from "zod";
import { clearHalt, disconnect, readAccountStatus } from "@/lib/api/linkedin-account";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, invalidPayload, jsonOk, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** L'état de la connexion : jamais le jeton. */
export async function GET() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    return jsonOk(await readAccountStatus());
  } catch (error) {
    return serverError("GET /api/linkedin/oauth", error);
  }
}

/** « Déconnecter » : la ligne et son jeton disparaissent. */
export async function DELETE() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    await disconnect();
    return jsonOk({ message: "LinkedIn déconnecté : le jeton est effacé du CRM.", status: await readAccountStatus() });
  } catch (error) {
    return serverError("DELETE /api/linkedin/oauth", error);
  }
}

const patchSchema = z.object({ clearHalt: z.literal(true) });

/** « Lever l'arrêt » : une décision de l'utilisateur, jamais automatique. */
export async function PATCH(request: Request) {
  const off = linkedinOff();
  if (off !== null) return off;
  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = patchSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);
  try {
    const cleared = await clearHalt();
    return jsonOk({
      message: cleared ? "Arrêt levé : la publication par l'API est de nouveau possible." : "Aucun arrêt n'était posé.",
      status: await readAccountStatus(),
    });
  } catch (error) {
    return serverError("PATCH /api/linkedin/oauth", error);
  }
}
