import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { prisma } from "../../lib/db";
import { BASE_URL, chromiumPath, reachable, signIn, type Session } from "./browser";

/**
 * **La connexion LinkedIn par OAuth et la publication d'un commentaire par
 * l'API (jalon 119), cliquées de bout en bout — contre un substitut.**
 *
 * Le substitut (`scripts/mock-linkedin.ts`) tient lieu de www.linkedin.com
 * (autorisation, échange du code) et d'api.linkedin.com (userinfo,
 * commentaire). Rien ne sort vers LinkedIn : le navigateur a un proxy mort,
 * comme la recette du jalon 118, et le serveur a ses racines pointées sur le
 * substitut. Ce que cette recette **n'établit pas** : la réponse de la vraie
 * API à un jeton « Share on LinkedIn » qui commente le post d'un autre membre.
 *
 * Il lui faut un serveur lancé avec `LINKEDIN_COPILOT_ENABLED=true`,
 * `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `CRM_PUBLIC_URL` (l'adresse
 * du serveur de recette) et `LINKEDIN_OAUTH_BASE_URL` / `LINKEDIN_API_BASE_URL`
 * sur le substitut ; et ici :
 *
 * - `E2E_LINKEDIN_OAUTH_DUMP` : le `MOCK_DUMP` du substitut (ce qui est
 *   réellement parti sur le fil) ;
 * - `E2E_LINKEDIN_COMMENT_FILE` / `E2E_LINKEDIN_DENY_FILE` : ses `MOCK_COMMENT`
 *   et `MOCK_DENY`, que le test écrit pour choisir la réponse.
 *
 * Ces variables valent accord : le test vide les tables du copilote.
 */

const PASSWORD = process.env.E2E_PASSWORD ?? process.env.WORKSPACE_PASSWORD;
const DUMP = process.env.E2E_LINKEDIN_OAUTH_DUMP ?? "";
const COMMENT_FILE = process.env.E2E_LINKEDIN_COMMENT_FILE ?? "";
const DENY_FILE = process.env.E2E_LINKEDIN_DENY_FILE ?? "";
/** Réponse imposée au substitut Anthropic (`MOCK_LINKEDIN`) : un commentaire conforme par ligne. */
const ANSWER_FILE = process.env.E2E_LINKEDIN_MOCK_FILE ?? "";
/**
 * La voix refuse un commentaire qui « commence comme un commentaire récent » :
 * le substitut ne connaît que quatre ouvertures, donc chaque ligne reçoit la
 * sienne. C'est la règle du produit qu'on respecte, pas qu'on contourne.
 */
const OPENERS = [
  "Former",
  "Commencer",
  "Préparer",
  "Accompagner",
  "Outiller",
  "Anticiper",
  "Structurer",
  "Prioriser",
  "Investir",
];
const skip =
  chromiumPath() === null ||
  PASSWORD === undefined ||
  DUMP === "" ||
  COMMENT_FILE === "" ||
  DENY_FILE === "" ||
  ANSWER_FILE === "";

const TAG = "E2e119";
const post = (n: number) => `https://www.linkedin.com/feed/update/urn:li:activity:70000000000000119${n}/`;
const POST_TEXT =
  "Nous avons réduit de moitié le délai de réponse du service client en trois mois. La clé a été de former l'équipe avant de changer d'outil.";
const MOCK_TOKEN_PREFIX = "mock-access-token-";

let browser: Browser | null = null;
let session: Session | null = null;
const linkedinRequests: string[] = [];

function page(): Page {
  if (session === null) throw new Error("session absente");
  return session.page;
}

interface Wire {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly bearer: boolean;
  readonly version: string | null;
  readonly restli: string | null;
  readonly body: string;
}

function wire(): Wire[] {
  try {
    return readFileSync(DUMP, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Wire);
  } catch {
    return [];
  }
}

const commentCalls = () =>
  wire().filter((entry) => entry.method === "POST" && entry.path.startsWith("/rest/socialActions/"));

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
  return page().evaluate(
    async ([verb, url, payload]) => {
      const response = await fetch(url, {
        method: verb,
        headers: payload === null ? undefined : { "content-type": "application/json" },
        body: payload === null ? undefined : payload,
      });
      const data: unknown = await response.json().catch(() => null);
      return { status: response.status, data };
    },
    [method, path, body === undefined ? null : JSON.stringify(body)] as const,
  );
}

async function wipe(): Promise<void> {
  await prisma.outreachEvent.deleteMany({
    where: {
      type: "comment_posted",
      detail: { contains: "70000000000000119" },
    },
  });
  await prisma.linkedinQueueItem.deleteMany({});
  await prisma.linkedinAccount.deleteMany({});
  await prisma.linkedinConfig.deleteMany({});
}

async function commentLine(n: number): Promise<string> {
  const opener = OPENERS[n % OPENERS.length] ?? "Former";
  const answer = `${opener} l'équipe avant de changer d'outil, c'est aussi ce que je constate sur le terrain. Le délai suit ensuite.`;
  writeFileSync(ANSWER_FILE, JSON.stringify({ text: answer, missing: "" }));
  const created = await api("POST", "/api/linkedin/queue/comment", {
    postUrl: post(n),
    postText: `${POST_TEXT} (${TAG} ${n})`,
  });
  writeFileSync(ANSWER_FILE, "");
  expect(created.status, JSON.stringify(created.data)).toBe(200);
  const line = (created.data as { line: { id: string; draftState: string } }).line;
  expect(line.draftState, JSON.stringify(created.data)).toBe("ready");
  return line.id;
}

async function openSettings(): Promise<void> {
  await page().goto(`${BASE_URL}/reglages#linkedin`, {
    waitUntil: "networkidle",
  });
  await page().locator("[data-linkedin-account]").waitFor();
}

async function openQueue(): Promise<void> {
  await page().goto(`${BASE_URL}/linkedin`, { waitUntil: "networkidle" });
  await page().locator("[data-linkedin-queue]").waitFor();
}

async function connect(): Promise<void> {
  await openSettings();
  await page().locator("[data-linkedin-connect]").click();
  await page().waitForURL(/\/reglages\?linkedin=/);
  await page().locator("[data-linkedin-account]").waitFor();
}

/**
 * Atteignable après le défilement qu'un humain ferait : la file s'allonge d'un
 * test à l'autre, et une ligne plus bas reste un geste valable.
 */
async function inReach(locator: Locator): Promise<boolean> {
  // Après un geste, la file se recharge : l'élément peut arriver après la réponse.
  await locator.waitFor({ state: "attached", timeout: 10_000 }).catch(() => undefined);
  if ((await locator.count()) === 0) return false;
  await locator.scrollIntoViewIfNeeded();
  return reachable(locator);
}

const lineCard = (id: string) => page().locator(`[data-linkedin-line="${id}"]`);

async function publish(id: string): Promise<string> {
  await lineCard(id).locator('[data-gesture="api"]').click();
  const confirm = lineCard(id).locator('[data-gesture="api-confirm"]');
  expect(await inReach(confirm)).toBe(true);
  await confirm.click();
  const feedback = page().locator("[data-queue-feedback]");
  await feedback.waitFor();
  await page().waitForLoadState("networkidle");
  return feedback.innerText();
}

const eventCount = (type: string) => prisma.outreachEvent.count({ where: { type } });

describe.skipIf(skip)("la connexion LinkedIn et la publication par l'API, au clic", () => {
  beforeAll(async () => {
    writeFileSync(COMMENT_FILE, "");
    writeFileSync(DENY_FILE, "");
    await wipe();
    browser = await chromium.launch({
      executablePath: chromiumPath() ?? undefined,
      args: ["--proxy-server=http://127.0.0.1:9"],
    });
    session = await signIn(browser, PASSWORD ?? "");
    await page()
      .context()
      .route(/^https?:\/\/([a-z0-9-]+\.)*linkedin\.com\//i, async (route) => {
        linkedinRequests.push(route.request().url());
        await route.abort();
      });
    const probe = await api("GET", "/api/linkedin/oauth");
    if (probe.status !== 200) throw new Error(`/api/linkedin/oauth répond ${probe.status} : interrupteur coupé ?`);
  }, 120_000);

  afterAll(async () => {
    writeFileSync(COMMENT_FILE, "");
    writeFileSync(DENY_FILE, "");
    await browser?.close();
    await wipe();
    await prisma.$disconnect();
  }, 60_000);

  it("non connecté : l'écran le dit, et donne l'adresse de retour à déclarer", async () => {
    await openSettings();
    expect(await inReach(page().locator("[data-linkedin-disconnected]"))).toBe(true);
    expect(await page().locator("[data-linkedin-redirect]").innerText()).toBe(
      `${BASE_URL}/api/linkedin/oauth/callback`,
    );
    expect(await inReach(page().locator("[data-linkedin-connect]"))).toBe(true);
    expect(await page().locator("[data-linkedin-missing]").count()).toBe(0);
  });

  it("un refus chez LinkedIn revient nommé, et rien n'est enregistré", async () => {
    writeFileSync(DENY_FILE, "deny");
    await connect();
    const notice = page().locator('[data-linkedin-account-notice="error"]');
    expect(await notice.innerText()).toContain("Connexion refusée sur LinkedIn");
    expect(await notice.innerText()).toContain("cancelled");
    expect(await prisma.linkedinAccount.count()).toBe(0);
    writeFileSync(DENY_FILE, "");
  });

  it("un retour sans le bon état est refusé avant tout échange (CSRF)", async () => {
    const before = wire().filter((entry) => entry.path === "/oauth/v2/accessToken").length;
    await page().goto(`${BASE_URL}/api/linkedin/oauth/callback?code=mock-code-999&state=forge`, {
      waitUntil: "networkidle",
    });
    expect(await page().locator('[data-linkedin-account-notice="error"]').innerText()).toContain("état de sécurité");
    expect(wire().filter((entry) => entry.path === "/oauth/v2/accessToken").length).toBe(before);
    expect(await prisma.linkedinAccount.count()).toBe(0);
  });

  it("se connecter : le membre et l'échéance s'affichent, le jeton n'est lisible nulle part", async () => {
    await connect();
    expect(await page().locator('[data-linkedin-account-notice="ok"]').innerText()).toContain("LinkedIn est connecté");
    expect(await page().locator("[data-linkedin-member]").innerText()).toBe("Recette LinkedIn");
    const expiry = page().locator("[data-linkedin-expiry]");
    expect(await expiry.getAttribute("data-linkedin-expiry")).toBe("ok");
    expect(await expiry.innerText()).toMatch(/dans (59|60) jours/);

    // Ce qui est parti : l'échange du code avec la bonne adresse de retour, puis userinfo avec le jeton.
    const exchange = wire()
      .filter((entry) => entry.path === "/oauth/v2/accessToken")
      .at(-1);
    expect(new URLSearchParams(exchange?.body ?? "").get("redirect_uri")).toBe(
      `${BASE_URL}/api/linkedin/oauth/callback`,
    );
    expect(
      wire()
        .filter((entry) => entry.path === "/v2/userinfo")
        .at(-1)?.bearer,
    ).toBe(true);
    const authorize = wire()
      .filter((entry) => entry.path === "/oauth/v2/authorization")
      .at(-1);
    expect(authorize?.query["scope"]).toBe("openid profile w_member_social");

    // Le jeton : scellé en base, absent de l'écran et de la route d'état.
    const row = await prisma.linkedinAccount.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    expect(row.tokenSealed.startsWith("v1.")).toBe(true);
    expect(row.tokenSealed).not.toContain(MOCK_TOKEN_PREFIX);
    expect(await page().content()).not.toContain(MOCK_TOKEN_PREFIX);
    const status = await api("GET", "/api/linkedin/oauth");
    expect(JSON.stringify(status.data)).not.toContain(MOCK_TOKEN_PREFIX);
    expect(JSON.stringify(status.data)).not.toContain("tokenSealed");
    expect((status.data as { ready: boolean }).ready).toBe(true);
  });

  it("publier un commentaire prêt : un appel, conforme, un fait au journal, rien dans « messages »", async () => {
    const id = await commentLine(1);
    const messages = await eventCount("message_sent");
    const comments = await eventCount("comment_posted");
    const calls = commentCalls().length;
    const text = (await prisma.linkedinQueueItem.findUniqueOrThrow({ where: { id } })).text;

    await openQueue();
    expect(await inReach(lineCard(id).locator('[data-gesture="api"]'))).toBe(true);
    const said = await publish(id);
    expect(said).toContain("Commentaire publié sur LinkedIn par l'API");

    const sent = commentCalls();
    expect(sent.length).toBe(calls + 1);
    const call = sent.at(-1);
    expect(call?.bearer).toBe(true);
    expect(call?.version).toBe("202611");
    expect(call?.restli).toBe("2.0.0");
    expect(call?.path).toBe(`/rest/socialActions/${encodeURIComponent("urn:li:activity:700000000000001191")}/comments`);
    expect(JSON.parse(call?.body ?? "{}")).toEqual({
      actor: "urn:li:person:recetteSub01",
      object: "urn:li:activity:700000000000001191",
      message: { text },
    });

    const row = await prisma.linkedinQueueItem.findUniqueOrThrow({
      where: { id },
    });
    expect(row.state).toBe("published");
    expect(row.postedVia).toBe("api");
    expect(row.commentUrn).toMatch(/^urn:li:comment:\(urn:li:activity:700000000000001191,\d+\)$/);
    expect(await eventCount("comment_posted")).toBe(comments + 1);
    expect(await eventCount("message_sent")).toBe(messages);
    const event = await prisma.outreachEvent.findFirstOrThrow({
      where: { externalId: `linkedin-comment:${id}` },
    });
    expect(event.detail).toBe(post(1));

    // Au plus une fois : ni un second geste, ni « Publié », ni un second commentaire sur le même post.
    expect((await api("POST", `/api/linkedin/queue/${id}`, { action: "api" })).status).toBe(409);
    await api("POST", `/api/linkedin/queue/${id}`, { action: "published" });
    expect(await eventCount("comment_posted")).toBe(comments + 1);
    expect(
      (
        await api("POST", "/api/linkedin/queue/comment", {
          postUrl: post(1),
          postText: POST_TEXT,
        })
      ).status,
    ).toBe(409);
    expect(commentCalls().length).toBe(calls + 1);
  });

  it("un 403 arrête tout, nomme la cause, et plus rien ne part avant qu'on lève l'arrêt", async () => {
    const id = await commentLine(2);
    const other = await commentLine(3);
    writeFileSync(COMMENT_FILE, "403");
    const calls = commentCalls().length;

    await openQueue();
    const said = await publish(id);
    expect(said).toContain("403");
    expect(said).toContain("Not enough permissions");
    expect(commentCalls().length).toBe(calls + 1);

    const row = await prisma.linkedinQueueItem.findUniqueOrThrow({
      where: { id },
    });
    expect(row.state).toBe("open");
    expect(row.apiDetail).toContain("403");
    expect(
      (
        await prisma.linkedinAccount.findUniqueOrThrow({
          where: { id: "singleton" },
        })
      ).haltReason,
    ).toBe("forbidden");

    // L'écran suit : alerte en tête, bouton remplacé par la raison, sur toutes les lignes.
    expect(await inReach(page().locator("[data-queue-api-alert]"))).toBe(true);
    expect(await lineCard(other).locator('[data-gesture="api"]').count()).toBe(0);
    expect(await lineCard(other).locator("[data-api-blocked]").innerText()).toContain("Arrêt");
    // La copie à la main reste offerte.
    expect(await lineCard(other).locator('[data-gesture="copy-open"]').count()).toBe(1);

    // Par la route aussi : refusé, et aucun appel émis.
    const forced = await api("POST", `/api/linkedin/queue/${other}`, {
      action: "api",
    });
    expect(forced.status).toBe(409);
    expect(JSON.stringify(forced.data)).toContain("Arrêt");
    expect(commentCalls().length).toBe(calls + 1);

    // Lever l'arrêt est un geste de l'utilisateur.
    writeFileSync(COMMENT_FILE, "");
    await openSettings();
    expect(await page().locator('[data-linkedin-halt="forbidden"]').innerText()).toContain("403");
    await page().locator("[data-linkedin-clear-halt]").click();
    await page().locator('[data-linkedin-account-notice="ok"]').waitFor();
    // L'avis paraît avant que `router.refresh()` ait rendu la page : on attend le rendu.
    await page().locator("[data-linkedin-halt]").waitFor({ state: "detached" });
    await openSettings();
    expect(await page().locator("[data-linkedin-halt]").count()).toBe(0);
    expect(
      (
        await prisma.linkedinAccount.findUniqueOrThrow({
          where: { id: "singleton" },
        })
      ).haltReason,
    ).toBe("");
    await openQueue();
    expect(await inReach(lineCard(other).locator('[data-gesture="api"]'))).toBe(true);
  });

  it("sans réponse claire, la ligne devient incertaine et n'est jamais retentée", async () => {
    for (const [n, mode] of [
      [4, "500"],
      [5, "drop"],
    ] as const) {
      const id = await commentLine(n);
      writeFileSync(COMMENT_FILE, mode);
      const calls = commentCalls().length;
      await openQueue();
      const said = await publish(id);
      expect(said, mode).toContain("Rien ne sera retenté");
      expect(commentCalls().length, mode).toBe(calls + 1);
      expect((await prisma.linkedinQueueItem.findUniqueOrThrow({ where: { id } })).state, mode).toBe("uncertain");

      writeFileSync(COMMENT_FILE, "");
      expect((await api("POST", `/api/linkedin/queue/${id}`, { action: "api" })).status, mode).toBe(409);
      expect(commentCalls().length, mode).toBe(calls + 1);
      // Ni copie ni régénération : seuls « Publié » et « Passer » restent.
      await openQueue();
      expect(await lineCard(id).locator('[data-gesture="regenerate"]').count()).toBe(0);
      expect(await lineCard(id).locator('[data-gesture="api"]').count()).toBe(0);
      expect(await lineCard(id).locator("[data-line-api-detail]").innerText()).toContain("Vérifiez sur LinkedIn");
    }
    // Vérifié sur LinkedIn, il y était : « Publié » le consigne, une fois.
    const uncertain = await prisma.linkedinQueueItem.findFirstOrThrow({
      where: { state: "uncertain" },
    });
    const before = await eventCount("comment_posted");
    await lineCard(uncertain.id).locator('[data-gesture="published"]').click();
    await page().locator('[data-queue-feedback="ok"]').waitFor();
    expect(await eventCount("comment_posted")).toBe(before + 1);
  });

  it("à 390 px, le geste et sa confirmation sont atteignables", async () => {
    const id = await commentLine(6);
    await page().setViewportSize({ width: 390, height: 844 });
    try {
      await openQueue();
      const width = await page().evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(390);
      const gesture = lineCard(id).locator('[data-gesture="api"]');
      expect(await inReach(gesture)).toBe(true);
      const box = await gesture.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      await gesture.click();
      expect(await inReach(lineCard(id).locator('[data-gesture="api-confirm"]'))).toBe(true);
      await lineCard(id).getByRole("button", { name: "Annuler" }).click();
      expect(await lineCard(id).locator("[data-api-confirm]").count()).toBe(0);
    } finally {
      // /reglages est réservé au bureau : un échec ici ne doit pas faire tomber le test suivant.
      await page().setViewportSize({ width: 1440, height: 900 });
    }
  });

  it("se déconnecter efface le jeton, et le geste disparaît de la file", async () => {
    await openSettings();
    await page().locator("[data-linkedin-disconnect]").click();
    await page().locator("[data-linkedin-disconnected]").waitFor();
    expect(await prisma.linkedinAccount.count()).toBe(0);
    await openQueue();
    expect(await page().locator('[data-gesture="api"]').count()).toBe(0);
    expect(await page().locator('[data-gesture="copy-open"]').count()).toBeGreaterThan(0);
  });

  it("aucune requête vers linkedin.com, et aucune erreur de console hors refus voulus", () => {
    expect(linkedinRequests).toEqual([]);
    const unexpected = (session?.errors ?? []).filter((line) => !/Failed to load resource.*(409|400)/.test(line));
    expect(unexpected).toEqual([]);
  });
});
