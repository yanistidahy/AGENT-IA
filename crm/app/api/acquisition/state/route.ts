import { acquisitionOff } from "@/lib/api/acquisition-flag";
import { readAcquisitionState } from "@/lib/api/acquisition/state";
import { jsonOk, serverError } from "@/lib/api/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** L'état complet de l'écran, relu après chaque geste. Lecture seule. */
export async function GET() {
  const off = acquisitionOff();
  if (off !== null) return off;
  try {
    return jsonOk(await readAcquisitionState());
  } catch (error) {
    return serverError("GET /api/acquisition/state", error);
  }
}
