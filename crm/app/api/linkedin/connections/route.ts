import { z } from "zod";
import {
  MAX_CSV_BYTES,
  deleteConnections,
  importConnections,
  readConnectionsOverview,
} from "@/lib/api/linkedin-import";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { badRequest, invalidPayload, jsonOk, serverError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const schema = z.object({ csv: z.string().min(1).max(MAX_CSV_BYTES) });

export async function GET() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    const overview = await readConnectionsOverview();
    return jsonOk({ ...overview, lastImportAt: overview.lastImportAt?.toISOString() ?? null });
  } catch (error) {
    return serverError("GET /api/linkedin/connections", error);
  }
}

/**
 * Import du fichier « Connections » de l'export de données LinkedIn, que
 * l'utilisateur télécharge lui-même. Le fichier n'est pas conservé.
 */
export async function POST(request: Request) {
  const off = linkedinOff();
  if (off !== null) return off;

  const body = await readJson(request);
  if (!body.ok) return badRequest("Le corps de la requête n'est pas un JSON valide.");
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const report = await importConnections(parsed.data.csv);
    return report.ok ? jsonOk(report) : badRequest(report.message);
  } catch (error) {
    return serverError("POST /api/linkedin/connections", error);
  }
}

/** Efface les relations importées. Les fiches du CRM ne sont pas touchées. */
export async function DELETE() {
  const off = linkedinOff();
  if (off !== null) return off;
  try {
    return jsonOk({ deleted: await deleteConnections() });
  } catch (error) {
    return serverError("DELETE /api/linkedin/connections", error);
  }
}
