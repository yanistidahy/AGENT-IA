import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { completeConnection } from "@/lib/api/linkedin-account";
import { linkedinOff } from "@/lib/api/linkedin-route";
import { OAUTH_STATE_COOKIE, settingsReturn } from "@/lib/api/linkedin-oauth-cookie";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function sameState(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/**
 * **Le retour de LinkedIn.** Le `state` doit être celui du cookie posé au
 * départ, sinon rien ne s'écrit (CSRF). Refus du membre, état faux, échange
 * raté : chaque cas revient dans Réglages avec sa phrase.
 */
export async function GET(request: Request) {
  const off = linkedinOff();
  if (off !== null) return off;

  const url = new URL(request.url);
  const jar = await cookies();
  const expected = jar.get(OAUTH_STATE_COOKIE)?.value ?? "";
  const state = url.searchParams.get("state") ?? "";

  const respond = (code: string, message = "") => {
    const response = settingsReturn(code, message);
    response.cookies.delete({ name: OAUTH_STATE_COOKIE, path: "/api/linkedin/oauth" });
    return response;
  };

  if (!sameState(state, expected)) return respond("state");
  const denied = url.searchParams.get("error");
  if (denied !== null) {
    return respond("denied", (url.searchParams.get("error_description") ?? denied).slice(0, 200));
  }
  const code = url.searchParams.get("code") ?? "";
  if (code === "") return respond("failed", "LinkedIn n'a pas rendu de code d'autorisation.");

  try {
    const outcome = await completeConnection(code);
    return outcome.ok ? respond("connected") : respond("failed", outcome.message);
  } catch (error) {
    console.error("GET /api/linkedin/oauth/callback", error instanceof Error ? error.name : "erreur");
    return respond("failed", "Erreur serveur pendant la connexion.");
  }
}
