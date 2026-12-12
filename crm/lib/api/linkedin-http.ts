import "server-only";
import { LINKEDIN_API_VERSION } from "../domain/linkedin-oauth";

/**
 * **Le seul module du copilote qui parle au réseau** (jalon 119).
 *
 * Trois appels, et aucun autre — une garde statique le vérifie :
 *
 * 1. `POST /oauth/v2/accessToken` : échanger le code contre un jeton ;
 * 2. `GET /v2/userinfo` : savoir qui s'est connecté (l'auteur des commentaires) ;
 * 3. `POST /rest/socialActions/{urn}/comments` : publier **un** commentaire.
 *
 * Jamais une page de linkedin.com, jamais un post (`/rest/posts`, `ugcPosts`,
 * `shares`) : le CRM ne publie pas de post. Les racines viennent de
 * `LINKEDIN_OAUTH_BASE_URL` et `LINKEDIN_API_BASE_URL`, vides en production
 * (comme `LEMLIST_BASE_URL`) et pointées sur `scripts/mock-linkedin.ts` en
 * recette.
 */

const TIMEOUT_MS = 20_000;

function base(variable: string, fallback: string): string {
  const value = (process.env[variable] ?? "").trim();
  return (value === "" ? fallback : value).replace(/\/+$/, "");
}

export function oauthBase(): string {
  return base("LINKEDIN_OAUTH_BASE_URL", "https://www.linkedin.com");
}

function apiBase(): string {
  return base("LINKEDIN_API_BASE_URL", "https://api.linkedin.com");
}

export type HttpResult =
  | { readonly reached: true; readonly status: number; readonly body: unknown; readonly restliId: string | null }
  /** Pas de réponse : coupure, délai dépassé. On ne sait pas ce qui s'est passé. */
  | { readonly reached: false; readonly error: string };

async function call(url: string, init: RequestInit): Promise<HttpResult> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (error) {
    return { reached: false, error: error instanceof Error ? error.name : "erreur réseau" };
  }
  const body: unknown = await response.json().catch(() => null);
  return { reached: true, status: response.status, body, restliId: response.headers.get("x-restli-id") };
}

export function exchangeCode(input: {
  readonly code: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}): Promise<HttpResult> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    client_secret: input.clientSecret,
  });
  return call(`${oauthBase()}/oauth/v2/accessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

export function fetchUserinfo(accessToken: string): Promise<HttpResult> {
  return call(`${apiBase()}/v2/userinfo`, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function postComment(input: {
  readonly accessToken: string;
  readonly postUrn: string;
  readonly actorUrn: string;
  readonly text: string;
}): Promise<HttpResult> {
  return call(`${apiBase()}/rest/socialActions/${encodeURIComponent(input.postUrn)}/comments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
      "Linkedin-Version": LINKEDIN_API_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
    },
    body: JSON.stringify({ actor: input.actorUrn, object: input.postUrn, message: { text: input.text } }),
  });
}
