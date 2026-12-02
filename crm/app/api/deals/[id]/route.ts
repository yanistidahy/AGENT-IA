import { updateDealSchema } from "@/lib/api/deal-schemas";
import { dealDeletionReport, deleteDeal, getDeal, updateDeal } from "@/lib/api/deals";
import {
  badRequest,
  conflict,
  invalidPayload,
  jsonOk,
  notFound,
  serverError,
} from "@/lib/api/errors";
import { readJson } from "@/lib/api/request";

export const dynamic = "force-dynamic";

interface RouteContext {
  readonly params: Promise<{ readonly id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  try {
    // `?suppression=1` rend les faits qui décident **avant** de demander
    // confirmation : une confirmation qui ignore ce qu'elle va détruire ne vaut
    // pas mieux qu'un « Êtes-vous sûr ? ».
    if (new URL(request.url).searchParams.get("suppression") !== null) {
      const report = await dealDeletionReport(id);
      if (report === null) return notFound("Affaire introuvable.");
      return jsonOk({ suppression: report });
    }

    const deal = await getDeal(id);
    if (deal === null) return notFound("Affaire introuvable.");
    return jsonOk({ deal });
  } catch (error) {
    return serverError(`GET /api/deals/${id}`, error);
  }
}

/**
 * Suppression — immédiate pour une saisie d'essai, **au nom tapé** pour une
 * affaire qui a vécu (jalon 117).
 *
 * Sans le bon nom, la réponse est un **409 qui nomme ce qui retient** et ce
 * qu'il faut taper, pas un 403 muet : c'est une règle métier, pas un défaut de
 * droit. Le verdict et le nom sont relus ici, au moment d'écrire, et non repris
 * de l'affichage — la confirmation peut rester ouverte pendant qu'un appel se
 * consigne ailleurs, et un bouton grisé n'est pas une garantie.
 *
 * Le nom voyage en paramètre d'URL, comme pour une campagne (jalon 61) : un
 * `DELETE` n'a pas de corps fiable à travers tous les intermédiaires.
 */
export async function DELETE(request: Request, context: RouteContext) {
  const { id } = await context.params;
  try {
    const confirmName = new URL(request.url).searchParams.get("confirmName") ?? "";
    const result = await deleteDeal(id, confirmName);
    if (result.ok) return jsonOk({ deleted: true });
    if (result.reason === "not_found") return notFound("Affaire introuvable.");
    return conflict(result.message);
  } catch (error) {
    return serverError(`DELETE /api/deals/${id}`, error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const { id } = await context.params;

  const body = await readJson(request);
  if (body.ok === false) return badRequest("Corps de requête JSON illisible.");

  const parsed = updateDealSchema.safeParse(body.value);
  if (!parsed.success) return invalidPayload(parsed.error);

  try {
    const deal = await updateDeal(id, parsed.data);
    if (deal === null) return notFound("Affaire introuvable.");
    return jsonOk({ deal });
  } catch (error) {
    return serverError(`PATCH /api/deals/${id}`, error);
  }
}
