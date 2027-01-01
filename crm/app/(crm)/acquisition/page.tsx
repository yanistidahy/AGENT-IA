import { notFound } from "next/navigation";
import { acquisitionEnabled } from "@/lib/api/acquisition-flag";
import { readAcquisitionState } from "@/lib/api/acquisition/state";
import { AcquisitionView } from "@/components/acquisition/acquisition-view";

export const dynamic = "force-dynamic";

/**
 * **La machine d'acquisition (jalon 120).**
 *
 * Derrière `ACQUISITION_ENABLED` : interrupteur absent, l'écran n'existe pas
 * (404), comme ses routes. L'ouvrir **lit** ; aucun agent ne tourne au
 * chargement.
 */
export default async function AcquisitionPage() {
  if (!acquisitionEnabled()) notFound();

  return <AcquisitionView initial={await readAcquisitionState()} />;
}
