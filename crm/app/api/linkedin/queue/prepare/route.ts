import { prepareDay } from "@/lib/api/linkedin-queue";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { jsonOk, serverError } from "@/lib/api/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * « Préparer maintenant » : le même travail que le passage quotidien.
 * Plafond vide, il répond sans rien créer ni rien appeler.
 */
export async function POST() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    return jsonOk(await prepareDay());
  } catch (error) {
    return serverError("POST /api/linkedin/queue/prepare", error);
  }
}
