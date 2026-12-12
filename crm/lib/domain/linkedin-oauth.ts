/**
 * **La connexion OAuth LinkedIn et l'appel « commenter », en règles pures**
 * (jalon 119).
 *
 * Tout ce qui se décide sans réseau vit ici : l'adresse d'autorisation, la
 * lecture des réponses de LinkedIn, l'identifiant d'un post tiré d'un lien
 * collé, le sens d'un code d'erreur, l'échéance du jeton. Les appels eux-mêmes
 * sont dans `lib/api/linkedin-http.ts`, seul module du copilote qui parle au
 * réseau.
 *
 * Sources, toutes sous learn.microsoft.com/en-us/linkedin/ :
 * `shared/authentication/authorization-code-flow` (autorisation, échange du
 * code, `expires_in`), `consumer/integrations/self-serve/sign-in-with-linkedin-v2`
 * (`openid`, `/v2/userinfo`, `sub`), `consumer/integrations/self-serve/share-on-linkedin`
 * (`w_member_social`), `marketing/community-management/shares/comments-api`
 * (`POST /rest/socialActions/{urn}/comments`, `actor`, `object`, `message.text`,
 * en-têtes `Linkedin-Version` et `X-Restli-Protocol-Version`), `marketing/versioning`.
 */

/**
 * Les droits demandés, et pas un de plus : se connecter (`openid`, `profile`,
 * pour connaître l'auteur) et agir au nom du membre (`w_member_social`).
 * Aucun droit de lecture du fil : LinkedIn ne l'ouvre pas aux comptes ordinaires.
 */
export const LINKEDIN_SCOPES = ["openid", "profile", "w_member_social"] as const;

/**
 * La version d'API envoyée. « 202611 » était la dernière publiée à la lecture
 * de `marketing/versioning` (décembre 2026) ; une version reste servie au moins
 * un an. LinkedIn n'applique pas la dernière par défaut : l'en-tête est obligatoire.
 */
export const LINKEDIN_API_VERSION = "202611";

/** En deçà, le jeton est signalé comme bientôt expiré. */
export const EXPIRY_WARNING_DAYS = 7;

const DAY_MS = 86_400_000;

export function authorizeUrl(input: {
  readonly base: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
}): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    state: input.state,
    scope: LINKEDIN_SCOPES.join(" "),
  });
  return `${input.base}/oauth/v2/authorization?${params.toString()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type TokenReading =
  | { readonly ok: true; readonly accessToken: string; readonly expiresIn: number; readonly scope: string }
  | { readonly ok: false; readonly message: string };

/** La réponse de `/oauth/v2/accessToken`, lue sans rien supposer. */
export function readTokenResponse(body: unknown): TokenReading {
  if (!isRecord(body)) return { ok: false, message: "LinkedIn a répondu sans jeton lisible." };
  const token = body["access_token"];
  const expires = body["expires_in"];
  if (typeof token !== "string" || token === "") {
    const described = body["error_description"] ?? body["error"];
    return {
      ok: false,
      message:
        typeof described === "string" && described !== ""
          ? `LinkedIn a refusé l'échange du code : ${described.slice(0, 200)}`
          : "LinkedIn a répondu sans jeton.",
    };
  }
  if (typeof expires !== "number" || !Number.isFinite(expires) || expires <= 0) {
    return { ok: false, message: "LinkedIn n'a pas dit quand le jeton expire : il n'est pas enregistré." };
  }
  const scope = typeof body["scope"] === "string" ? body["scope"] : "";
  return { ok: true, accessToken: token, expiresIn: expires, scope };
}

export type MemberReading =
  | { readonly ok: true; readonly sub: string; readonly name: string }
  | { readonly ok: false; readonly message: string };

/** La réponse de `/v2/userinfo` : `sub` est obligatoire, c'est l'auteur. */
export function readUserinfo(body: unknown): MemberReading {
  if (!isRecord(body) || typeof body["sub"] !== "string" || body["sub"] === "") {
    return { ok: false, message: "LinkedIn n'a pas rendu l'identifiant du membre (userinfo)." };
  }
  const name =
    typeof body["name"] === "string"
      ? body["name"]
      : [body["given_name"], body["family_name"]].filter((part) => typeof part === "string").join(" ");
  return { ok: true, sub: body["sub"], name: name.trim() };
}

/** Le droit d'agir au nom du membre figure-t-il dans ce que LinkedIn a accordé ? */
export function grantsMemberSocial(scope: string): boolean {
  return scope.split(/[\s,]+/).includes("w_member_social");
}

export type ExpiryState = "ok" | "soon" | "expired";

export function expiryState(expiresAt: Date, now: Date): { readonly state: ExpiryState; readonly daysLeft: number } {
  const left = expiresAt.getTime() - now.getTime();
  const daysLeft = Math.max(0, Math.floor(left / DAY_MS));
  if (left <= 0) return { state: "expired", daysLeft: 0 };
  return { state: daysLeft < EXPIRY_WARNING_DAYS ? "soon" : "ok", daysLeft };
}

/* ---------------------------------------------------- l'identifiant du post --- */

export type PostUrn =
  | {
      readonly ok: true;
      readonly urn: string;
      /** Faux quand l'identifiant vient d'une forme de lien que la documentation ne décrit pas. */
      readonly documented: boolean;
    }
  | { readonly ok: false; readonly message: string };

const URN_IN_LINK = /urn:li:(activity|share|ugcPost):(\d{6,25})/;
const ACTIVITY_SLUG = /\/posts\/[^/?#]*-activity-(\d{6,25})-/;

/**
 * **L'identifiant qu'attend l'API, tiré du lien collé**, sans jamais charger
 * le lien.
 *
 * `/feed/update/urn:li:activity:…` (ou `share`, `ugcPost`) porte l'URN en clair.
 * `/posts/<nom>-activity-<chiffres>-<suffixe>` le porte aussi, mais cette forme
 * n'est **pas** décrite par la documentation : l'écran le dit. Tout le reste
 * est refusé avec sa raison — deviner un identifiant, c'est commenter un autre
 * post.
 */
export function postUrnFromUrl(url: string): PostUrn {
  let decoded = url.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Un « % » isolé : on lit le lien tel quel.
  }
  const direct = URN_IN_LINK.exec(decoded);
  if (direct !== null) return { ok: true, urn: `urn:li:${direct[1]}:${direct[2]}`, documented: true };
  const slug = ACTIVITY_SLUG.exec(decoded);
  if (slug !== null) return { ok: true, urn: `urn:li:activity:${slug[1]}`, documented: false };
  return {
    ok: false,
    message:
      "Ce lien ne contient pas l'identifiant du post (urn:li:activity, share ou ugcPost). Ouvrez le post, « Copier le lien du post », et recollez-le.",
  };
}

/* --------------------------------------------------- le sens d'une réponse --- */

export type HaltReason = "unauthorized" | "forbidden" | "rate_limited";

export type CommentFailure =
  /** LinkedIn a refusé : rien n'est parti. `halt` arrête tout jusqu'à décision. */
  | { readonly kind: "refused"; readonly halt: HaltReason | null; readonly message: string }
  /** On ne sait pas si le commentaire est parti : jamais retenté. */
  | { readonly kind: "uncertain"; readonly message: string };

function linkedinSays(body: unknown): string {
  if (!isRecord(body)) return "";
  const message = body["message"] ?? body["error_description"] ?? body["error"];
  return typeof message === "string" ? message.slice(0, 300) : "";
}

const HALT_LABELS: Record<HaltReason, string> = {
  unauthorized: "Jeton refusé (401)",
  forbidden: "Droit refusé par LinkedIn (403)",
  rate_limited: "Limite d'appels atteinte (429)",
};

export function haltLabel(reason: string): string {
  return reason in HALT_LABELS ? HALT_LABELS[reason as HaltReason] : reason;
}

/**
 * **Que veut dire cette réponse ?** Une seule table, lue par la publication
 * et par l'écran.
 *
 * Un 4xx est un refus : LinkedIn n'a rien publié, et on peut le dire. 401, 403
 * et 429 **arrêtent tout** — c'est le brief : une erreur d'autorisation ou de
 * limite arrête tout et nomme la cause. Le 403 est en outre la réponse au point
 * (1) du B0 : ce jeton n'a pas le droit de commenter ce post. Un 5xx, une
 * coupure ou un délai dépassé ne disent pas si le commentaire est parti : le
 * cas est **incertain**, et il n'est jamais retenté.
 */
export function classifyCommentFailure(status: number | null, body: unknown): CommentFailure {
  const said = linkedinSays(body);
  const suffix = said === "" ? "" : ` LinkedIn : « ${said} »`;
  if (status === null || status >= 500) {
    return {
      kind: "uncertain",
      message: `Résultat incertain${status === null ? " (pas de réponse)" : ` (${status})`} : le commentaire est peut-être parti. Rien ne sera retenté. Vérifiez sur LinkedIn ; s'il y est, marquez « Publié ».${suffix}`,
    };
  }
  if (status === 401) {
    return { kind: "refused", halt: "unauthorized", message: `Jeton refusé (401) : reconnectez LinkedIn dans Réglages. Tout est arrêté.${suffix}` };
  }
  if (status === 403) {
    return {
      kind: "refused",
      halt: "forbidden",
      message: `LinkedIn refuse ce commentaire à ce jeton (403) : avec les droits de l'application, il ne peut pas commenter ce post. Tout est arrêté.${suffix}`,
    };
  }
  if (status === 429) {
    return { kind: "refused", halt: "rate_limited", message: `Limite d'appels LinkedIn atteinte (429). Tout est arrêté.${suffix}` };
  }
  if (status === 404) {
    return { kind: "refused", halt: null, message: `LinkedIn ne trouve pas ce post avec cet identifiant (404). Rien n'est parti.${suffix}` };
  }
  return { kind: "refused", halt: null, message: `LinkedIn a refusé la demande (${status}). Rien n'est parti.${suffix}` };
}

/** L'URN du commentaire créé : le corps le donne, à défaut l'en-tête `x-restli-id`. */
export function createdCommentUrn(body: unknown, restliId: string | null): string {
  if (isRecord(body) && typeof body["commentUrn"] === "string") return body["commentUrn"];
  return restliId ?? "";
}
