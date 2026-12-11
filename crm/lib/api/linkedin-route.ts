import "server-only";
import type { NextResponse } from "next/server";
import { notFound, type ApiErrorBody } from "./errors";
import { linkedinEnabled } from "./linkedin-flag";

/**
 * **La porte des routes LinkedIn** : interrupteur coupé, elles n'existent pas.
 *
 * Chaque gestionnaire de `app/api/linkedin/**` commence par cet appel, et une
 * garde statique (`tests/linkedin-source.test.ts`) échoue si l'un d'eux
 * l'oublie. 404 et non 403 : une route éteinte ne doit pas se distinguer d'une
 * route qui n'a jamais été écrite.
 */
export function linkedinOff(): NextResponse<ApiErrorBody> | null {
  return linkedinEnabled() ? null : notFound("Introuvable.");
}
