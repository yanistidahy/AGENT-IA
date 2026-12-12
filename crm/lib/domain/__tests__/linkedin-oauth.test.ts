import { describe, expect, it } from "vitest";
import {
  LINKEDIN_SCOPES,
  authorizeUrl,
  classifyCommentFailure,
  createdCommentUrn,
  expiryState,
  grantsMemberSocial,
  postUrnFromUrl,
  readTokenResponse,
  readUserinfo,
} from "../linkedin-oauth";

describe("l'adresse d'autorisation", () => {
  it("demande les trois droits, et seulement eux", () => {
    const url = new URL(
      authorizeUrl({ base: "https://www.linkedin.com", clientId: "abc", redirectUri: "https://crm.test/api/linkedin/oauth/callback", state: "s1" }),
    );
    expect(url.origin + url.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("abc");
    expect(url.searchParams.get("redirect_uri")).toBe("https://crm.test/api/linkedin/oauth/callback");
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(LINKEDIN_SCOPES).not.toContain("r_member_social");
  });
});

describe("la lecture des réponses de LinkedIn", () => {
  it("un jeton complet est accepté", () => {
    expect(readTokenResponse({ access_token: "t", expires_in: 5184000, scope: "openid,profile,w_member_social" })).toEqual({
      ok: true,
      accessToken: "t",
      expiresIn: 5184000,
      scope: "openid,profile,w_member_social",
    });
  });

  it("sans jeton, ou sans échéance, rien n'est enregistré et la raison est dite", () => {
    const refused = readTokenResponse({ error: "invalid_request", error_description: "code expired" });
    expect(refused).toEqual({ ok: false, message: "LinkedIn a refusé l'échange du code : code expired" });
    expect(readTokenResponse({ access_token: "t" }).ok).toBe(false);
    expect(readTokenResponse(null).ok).toBe(false);
  });

  it("userinfo : sub obligatoire, nom reconstitué au besoin", () => {
    expect(readUserinfo({ sub: "782bbtaQ", name: "Yanis T" })).toEqual({ ok: true, sub: "782bbtaQ", name: "Yanis T" });
    expect(readUserinfo({ sub: "x", given_name: "Ana", family_name: "B" })).toEqual({ ok: true, sub: "x", name: "Ana B" });
    expect(readUserinfo({ name: "sans sub" }).ok).toBe(false);
  });

  it("le droit w_member_social se lit dans les deux séparateurs", () => {
    expect(grantsMemberSocial("openid,profile,w_member_social")).toBe(true);
    expect(grantsMemberSocial("openid profile w_member_social")).toBe(true);
    expect(grantsMemberSocial("openid profile")).toBe(false);
    expect(grantsMemberSocial("w_member_social_feed")).toBe(false);
  });
});

describe("l'échéance du jeton", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000);
  it("signale sous sept jours, et l'expiration", () => {
    expect(expiryState(inDays(60), now)).toEqual({ state: "ok", daysLeft: 60 });
    expect(expiryState(inDays(7), now)).toEqual({ state: "ok", daysLeft: 7 });
    expect(expiryState(inDays(6.5), now)).toEqual({ state: "soon", daysLeft: 6 });
    expect(expiryState(inDays(-1), now)).toEqual({ state: "expired", daysLeft: 0 });
  });
});

describe("l'identifiant du post, tiré du lien collé", () => {
  it("les liens /feed/update/ portent l'URN en clair, encodé ou non", () => {
    expect(postUrnFromUrl("https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/")).toEqual({
      ok: true,
      urn: "urn:li:activity:7123456789012345678",
      documented: true,
    });
    expect(postUrnFromUrl("https://www.linkedin.com/feed/update/urn%3Ali%3AugcPost%3A7096760097833439232")).toMatchObject({
      urn: "urn:li:ugcPost:7096760097833439232",
    });
    expect(postUrnFromUrl("linkedin.com/feed/update/urn:li:share:7000000000000000001?utm=x")).toMatchObject({
      urn: "urn:li:share:7000000000000000001",
    });
  });

  it("un lien /posts/ donne l'activité, marquée non documentée", () => {
    expect(
      postUrnFromUrl("https://www.linkedin.com/posts/jeanne-dupont_ecommerce-activity-7123456789012345678-AbCd?utm_source=share"),
    ).toEqual({ ok: true, urn: "urn:li:activity:7123456789012345678", documented: false });
  });

  it("sans identifiant, refus nommé : on ne devine pas", () => {
    const result = postUrnFromUrl("https://www.linkedin.com/in/jeanne-dupont/");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("identifiant du post");
  });
});

describe("le sens d'une réponse à « commenter »", () => {
  it("401, 403 et 429 arrêtent tout, en nommant la cause", () => {
    expect(classifyCommentFailure(401, null)).toMatchObject({ kind: "refused", halt: "unauthorized" });
    const forbidden = classifyCommentFailure(403, { message: "Not enough permissions to access: socialActions" });
    expect(forbidden).toMatchObject({ kind: "refused", halt: "forbidden" });
    expect(forbidden.message).toContain("Not enough permissions");
    expect(classifyCommentFailure(429, null)).toMatchObject({ kind: "refused", halt: "rate_limited" });
  });

  it("les autres 4xx refusent sans arrêter", () => {
    expect(classifyCommentFailure(404, null)).toMatchObject({ kind: "refused", halt: null });
    expect(classifyCommentFailure(422, null)).toMatchObject({ kind: "refused", halt: null });
  });

  it("5xx ou pas de réponse : incertain, jamais retenté", () => {
    for (const status of [null, 500, 503]) {
      const failure = classifyCommentFailure(status, null);
      expect(failure.kind).toBe("uncertain");
      expect(failure.message).toContain("Rien ne sera retenté");
    }
  });

  it("l'URN du commentaire vient du corps, à défaut de l'en-tête", () => {
    expect(createdCommentUrn({ commentUrn: "urn:li:comment:(urn:li:activity:1,2)" }, "2")).toBe("urn:li:comment:(urn:li:activity:1,2)");
    expect(createdCommentUrn(null, "7102986562019213313")).toBe("7102986562019213313");
    expect(createdCommentUrn(null, null)).toBe("");
  });
});
