import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { startUrl } from "@/lib/api/linkedin-account";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { OAUTH_STATE_COOKIE, oauthStateCookie, settingsReturn } from "@/lib/api/linkedin-oauth-cookie";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * **« Connecter LinkedIn »** : un lien suivi par l'utilisateur, qui l'envoie
 * sur la page d'autorisation de LinkedIn avec un `state` imprévisible, gardé
 * dans un cookie `HttpOnly` dix minutes. Le retour le compare à temps constant :
 * sans lui, un tiers pourrait faire connecter son propre compte à ce CRM.
 */
export async function GET() {
  const off = linkedinOff();
  if (off !== null) return off;

  const state = randomBytes(24).toString("base64url");
  const target = startUrl(state);
  if (target === null) return settingsReturn("missing");

  const response = NextResponse.redirect(target, 303);
  response.cookies.set(OAUTH_STATE_COOKIE, state, oauthStateCookie());
  return response;
}
