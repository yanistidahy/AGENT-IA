import "server-only";
import { NextResponse } from "next/server";

/** Le `state` OAuth, le temps d'un aller-retour chez LinkedIn. */
export const OAUTH_STATE_COOKIE = "linkedin_oauth_state";

export function oauthStateCookie() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/linkedin/oauth",
    maxAge: 600,
  };
}

/**
 * Le retour dans Réglages, par une adresse **relative** : derrière le proxy de
 * Railway, l'origine vue par le serveur est interne (`0.0.0.0:…`, jalon 108).
 */
export function settingsReturn(code: string, message = ""): NextResponse {
  const params = new URLSearchParams({ linkedin: code });
  if (message !== "") params.set("linkedinMessage", message);
  return new NextResponse(null, { status: 303, headers: { Location: `/reglages?${params.toString()}#linkedin` } });
}
