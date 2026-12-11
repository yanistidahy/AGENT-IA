import { readQueue } from "@/lib/api/linkedin-queue";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { jsonOk, serverError } from "@/lib/api/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** La file du jour. Une lecture : elle ne prépare rien et n'appelle aucun modèle. */
export async function GET() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    return jsonOk(await readQueue());
  } catch (error) {
    return serverError("GET /api/linkedin/queue", error);
  }
}
