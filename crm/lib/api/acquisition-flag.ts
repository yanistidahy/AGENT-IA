import "server-only";
import type { NextResponse } from "next/server";
import { notFound, type ApiErrorBody } from "./errors";

/**
 * **L'interrupteur de la machine d'acquisition (jalon 120).**
 *
 * Coupé (la valeur par défaut), rien n'existe : ni l'entrée de navigation, ni
 * l'écran, ni les routes (404), ni le passage dans le cron du matin. C'est ce qui
 * rend le jalon sans régression : tant que la variable n'est pas posée sur
 * Railway, le CRM se comporte exactement comme avant.
 */
export const ACQUISITION_FLAG = "ACQUISITION_ENABLED";

export function acquisitionEnabled(): boolean {
  return process.env[ACQUISITION_FLAG] === "true";
}

/** La première ligne de chaque route `/api/acquisition/**`. */
export function acquisitionOff(): NextResponse<ApiErrorBody> | null {
  return acquisitionEnabled() ? null : notFound("Introuvable.");
}
