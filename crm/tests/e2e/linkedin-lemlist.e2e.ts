import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { prisma } from "../../lib/db";
import { BASE_URL, chromiumPath, openBrowser, reachable, signIn, type Session } from "./browser";

/**
 * **« lemlist n'est plus utilisé » (jalon 118), prouvé contre le substitut.**
 *
 * La preuve tient à un compte : le nombre de requêtes **reçues** par le
 * substitut lemlist (`scripts/mock-lemlist.ts`, qui écrit une ligne par requête
 * dans `MOCK_DUMP`). Un contrôle d'abord — réglage décoché, un passage du
 * relevé fait bien monter ce compte, sans quoi « zéro appel » ne prouverait
 * rien —, puis le réglage coché **à l'écran**, puis le relevé rejoué par ses
 * trois portes : zéro ligne de plus.
 *
 * Il lui faut un serveur lancé avec `LINKEDIN_COPILOT_ENABLED=true`,
 * `LEMLIST_API_KEY` et `LEMLIST_BASE_URL` pointant le substitut, le chemin du
 * journal du substitut dans `E2E_LEMLIST_DUMP`, et `E2E_CRON_SECRET`.
 * `E2E_LEMLIST_WEBHOOK_SECRET` ajoute la preuve du webhook. Sans ces variables,
 * il s'ignore : il remet à zéro la ligne de réglages du copilote, ce qui ne se
 * fait que sur une base de recette.
 */

const PASSWORD = process.env.E2E_PASSWORD ?? process.env.WORKSPACE_PASSWORD;
const DUMP = process.env.E2E_LEMLIST_DUMP ?? "";
const CRON_SECRET = process.env.E2E_CRON_SECRET ?? "";
const WEBHOOK_SECRET = process.env.E2E_LEMLIST_WEBHOOK_SECRET ?? "";
const skip = chromiumPath() === null || PASSWORD === undefined || DUMP === "" || CRON_SECRET === "";

const TAG = "E2eLem118";
const SLUG = "e2e-lem-118";
const LEMLIST_CAMPAIGN = `${TAG} campagne lemlist`;

let browser: Browser | null = null;
let session: Session | null = null;
const ids: Record<string, string> = {};

function page(): Page {
  if (session === null) throw new Error("session absente");
  return session.page;
}

/** Le nombre de requêtes reçues par le substitut lemlist depuis son démarrage. */
function received(): number {
  try {
    return readFileSync(DUMP, "utf8").split("\n").filter((line) => line.trim() !== "").length;
  } catch {
    return 0;
  }
}

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
  return page().evaluate(
    async ([verb, url, payload]) => {
      const response = await fetch(url, {
        method: verb,
        headers: payload === null ? undefined : { "content-type": "application/json" },
        body: payload === null ? undefined : payload,
      });
      let data: unknown = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      return { status: response.status, data };
    },
    [method, path, body === undefined ? null : JSON.stringify(body)] as const,
  );
}

/** Un passage du relevé périodique, par la route du planificateur. */
async function cronPass(): Promise<{ status: string }> {
  const response = await fetch(`${BASE_URL}/api/cron/lemlist`, {
    method: "POST",
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { status: string };
}

interface Enrolment {
  readonly outcome: { readonly enrolled: number; readonly refused: readonly { readonly reason: string }[] };
}

async function enrol(contactId: string): Promise<Enrolment["outcome"]> {
  const response = await api("PUT", "/api/sequences-email", { sequenceId: ids["sequence"], contactIds: [contactId] });
  expect(response.status).toBe(200);
  return (response.data as Enrolment).outcome;
}

/** Tous les chiffres de la vue d'ensemble et du tableau des campagnes, sur toute l'histoire. */
async function figures(): Promise<string[]> {
  const today = new Date().toISOString().slice(0, 10);
  const period = `periode=libre&du=2024-01-01&au=${today}`;
  const out: string[] = [];

  await page().goto(`${BASE_URL}/pilotage?${period}`, { waitUntil: "domcontentloaded" });
  await page().locator("[data-kpis]").waitFor({ state: "visible", timeout: 20_000 });
  out.push(
    ...(await page()
      .locator("[data-kpi]")
      .evaluateAll((cards) =>
        cards.map(
          (card) =>
            `${card.getAttribute("data-kpi")} = ${card.querySelector("[data-kpi-value]")?.textContent?.trim() ?? ""} | ${
              card.querySelector("[data-kpi-lines]")?.textContent?.trim() ?? ""
            }`,
        ),
      )),
    ...(await page()
      .locator("[data-objective]")
      .evaluateAll((cards) =>
        cards.map(
          (card) =>
            `${card.getAttribute("data-objective")} = ${
              card.querySelector("[data-objective-value]")?.textContent?.trim() ?? ""
            }`,
        ),
      )),
  );

  await page().goto(`${BASE_URL}/pilotage/campagnes?${period}`, { waitUntil: "domcontentloaded" });
  await page().locator("[data-campaign-board]").waitFor({ state: "visible", timeout: 20_000 });
  out.push(
    ...(await page()
      .locator("[data-board-line]")
      .evaluateAll((rows) =>
        rows.map(
          (row) =>
            `${row.getAttribute("data-board-line")} : ${[...row.querySelectorAll("th,td")]
              .map((cell) => cell.textContent?.replace(/\s+/g, " ").trim() ?? "")
              .join(" / ")}`,
        ),
      )),
  );
  return out;
}

async function setRetired(retired: boolean): Promise<void> {
  await page().goto(`${BASE_URL}/reglages`, { waitUntil: "domcontentloaded" });
  const panel = page().locator("[data-linkedin-settings]");
  await panel.waitFor({ state: "visible", timeout: 20_000 });
  const toggle = panel.locator("[data-lemlist-retired-toggle]");
  await toggle.scrollIntoViewIfNeeded();
  expect(await reachable(toggle), "la case « lemlist n'est plus utilisé » est hors de portée").toBe(true);
  expect(await toggle.isChecked(), "état de départ inattendu").toBe(!retired);
  await toggle.click();
  const save = panel.locator("[data-linkedin-save]");
  await save.scrollIntoViewIfNeeded();
  expect(await reachable(save)).toBe(true);
  await save.click();
  await panel.locator('[data-linkedin-notice="ok"]').waitFor({ state: "visible", timeout: 20_000 });
  // L'enregistrement rafraîchit la page : le panneau lemlist doit avoir suivi.
  await page().waitForFunction(
    (expected) =>
      (document.querySelector("[data-lemlist-status]")?.getAttribute("data-lemlist-status") === "retired") === expected,
    retired,
    { timeout: 20_000 },
  );
}

async function wipe(): Promise<void> {
  await prisma.linkedinConfig.deleteMany({});
  const campaign = { name: { startsWith: TAG } };
  await prisma.sequenceDeparture.deleteMany({ where: { enrollment: { sequence: { campaign } } } });
  await prisma.sequenceEnrollment.deleteMany({ where: { sequence: { campaign } } });
  await prisma.emailSequenceStep.deleteMany({ where: { sequence: { campaign } } });
  await prisma.emailSequence.deleteMany({ where: { campaign } });
  await prisma.campaign.deleteMany({ where: campaign });
  await prisma.mailbox.deleteMany({ where: { slug: SLUG } });
  const contacts = await prisma.contact.findMany({ where: { lastName: TAG }, select: { id: true } });
  const contactIds = contacts.map((contact) => contact.id);
  await prisma.outreachEvent.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.outreachEvent.deleteMany({ where: { extCampaignName: LEMLIST_CAMPAIGN } });
  await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
}

/** Une fiche « active dans une campagne lemlist au dernier relevé ». */
async function lemlistLead(key: string, firstName: string): Promise<void> {
  const contact = await prisma.contact.create({
    data: {
      firstName,
      lastName: TAG,
      email: `${firstName.toLowerCase()}@e2e-lem-118.test`,
      lifecycle: "Prospect",
      owner: "Yanis",
      searchText: `${firstName.toLowerCase()} ${TAG.toLowerCase()}`,
      nameKey: `${TAG.toLowerCase()} ${firstName.toLowerCase()}`,
    },
  });
  ids[key] = contact.id;
  await prisma.outreachEvent.create({
    data: {
      contactId: contact.id,
      channel: "email",
      type: "message_sent",
      occurredAt: new Date(Date.now() - 2 * 86_400_000),
      source: "lemlist",
      externalId: `e2e-118-${key}`,
      extCampaignId: "cam_e2e118",
      extCampaignName: LEMLIST_CAMPAIGN,
    },
  });
}

describe.skipIf(skip)("« lemlist n'est plus utilisé »", () => {
  beforeAll(async () => {
    await wipe();
    await lemlistLead("remi", "Remi");
    await lemlistLead("sonia", "Sonia");

    const box = await prisma.mailbox.create({
      data: {
        slug: SLUG,
        label: "Recette lemlist 118",
        position: 119,
        active: true,
        smtpHost: "127.0.0.1",
        smtpPort: 9025,
        smtpEncryption: "starttls",
        smtpUser: `${SLUG}@aura.test`,
        smtpFrom: `${SLUG}@aura.test`,
        smtpFromName: "Recette lemlist 118",
        signName: "Yanis Tidahy",
        signTitle: "Fondateur, Aura Flow AI",
        signPhone: "07 85 28 35 36",
        imapHost: "",
        imapCopyEnabled: false,
      },
    });
    const campaign = await prisma.campaign.create({
      data: { name: `${TAG} campagne CRM`, mailboxId: box.id, mode: "manual" },
    });
    const sequence = await prisma.emailSequence.create({
      data: {
        name: `${TAG} campagne CRM`,
        campaignId: campaign.id,
        // En pause : s'inscrire ne compose rien et n'envoie rien.
        active: false,
        autoMode: false,
        steps: {
          create: [{ position: 1, delayDays: 0, brief: "", mode: "manual", subject: "Recette", body: "Bonjour,\n\nRecette." }],
        },
      },
    });
    ids["sequence"] = sequence.id;

    browser = await openBrowser();
    session = await signIn(browser, PASSWORD ?? "");
    const probe = await api("GET", "/api/linkedin/settings");
    if (probe.status !== 200) {
      throw new Error(
        `/api/linkedin/settings répond ${probe.status} : le serveur de recette n'est pas lancé avec LINKEDIN_COPILOT_ENABLED=true.`,
      );
    }
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await wipe();
    await prisma.$disconnect();
  }, 60_000);

  it("témoin : réglage décoché, le relevé appelle lemlist et l'inscription est refusée", async () => {
    const before = received();
    const pass = await cronPass();
    expect(pass.status).not.toBe("retired");
    expect(received(), "le substitut lemlist n'a reçu aucun appel : la preuve ne vaudrait rien").toBeGreaterThan(before);

    const outcome = await enrol(ids["remi"] ?? "");
    expect(outcome.enrolled).toBe(0);
    expect(outcome.refused[0]?.reason).toContain(`campagne lemlist « ${LEMLIST_CAMPAIGN} »`);
    expect(await prisma.sequenceEnrollment.count({ where: { contactId: ids["remi"] } })).toBe(0);
  }, 90_000);

  it("coché : zéro appel sur trois passages, l'inscription passe, l'historique compte à l'identique", async () => {
    // Une alerte lemlist en cours, pour vérifier qu'elle se tait.
    await prisma.lemlistSync.update({
      where: { id: "singleton" },
      data: { status: "refused", lastError: "Clé refusée par lemlist (recette)." },
    });
    await page().goto(`${BASE_URL}/reglages`, { waitUntil: "domcontentloaded" });
    const alert = page().locator("[data-lemlist-error]");
    await alert.waitFor({ state: "visible", timeout: 20_000 });
    expect(await alert.innerText()).toContain("Clé refusée par lemlist (recette).");

    const figuresBefore = await figures();
    const journalBefore = await prisma.outreachEvent.count();
    const lemlistBefore = await prisma.outreachEvent.count({ where: { source: "lemlist" } });
    expect(figuresBefore.length).toBeGreaterThan(4);
    expect(figuresBefore.some((line) => line.includes(LEMLIST_CAMPAIGN)), "la campagne lemlist n'est pas au tableau").toBe(
      true,
    );

    await setRetired(true);
    const retired = page().locator("[data-lemlist-retired]");
    await retired.scrollIntoViewIfNeeded();
    expect(await reachable(retired)).toBe(true);
    expect(await retired.innerText()).toContain("n'émettent plus aucun appel");
    expect(await page().locator("[data-lemlist-error]").count(), "l'alerte lemlist s'affiche encore").toBe(0);

    const before = received();
    for (let pass = 1; pass <= 3; pass += 1) {
      expect((await cronPass()).status, `passage ${pass}`).toBe("retired");
    }
    // Les deux autres portes : le bouton de synchronisation et le test de connexion.
    expect(((await api("POST", "/api/lemlist/sync")).data as { status: string }).status).toBe("retired");
    expect(((await api("POST", "/api/lemlist/test")).data as { status: string }).status).toBe("retired");

    if (WEBHOOK_SECRET !== "") {
      // Le webhook range ce qu'il reçoit (une ouverture, qui ne compte dans
      // aucun chiffre) et n'appelle personne.
      const hook = await fetch(`${BASE_URL}/api/lemlist/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          secret: WEBHOOK_SECRET,
          _id: "act_e2e118_open",
          type: "emailsOpened",
          createdAt: new Date().toISOString(),
          campaignId: "cam_e2e118",
          campaignName: LEMLIST_CAMPAIGN,
          leadEmail: "remi@e2e-lem-118.test",
          leadFirstName: "Remi",
          leadLastName: TAG,
        }),
      });
      expect(hook.status).toBe(200);
      expect((await prisma.lemlistSync.findUniqueOrThrow({ where: { id: "singleton" } })).status).toBe("refused");
    }
    expect(received() - before, "le substitut lemlist a reçu des appels").toBe(0);

    // Le refus du jalon 111 est levé : la même fiche s'inscrit.
    const outcome = await enrol(ids["remi"] ?? "");
    expect(outcome.refused).toEqual([]);
    expect(outcome.enrolled).toBe(1);
    expect(await prisma.sequenceEnrollment.count({ where: { contactId: ids["remi"] } })).toBe(1);

    // L'historique importé reste, et reste compté à l'identique.
    expect(await figures()).toEqual(figuresBefore);
    expect(await prisma.outreachEvent.count({ where: { source: "lemlist", type: { not: "message_opened" } } })).toBe(
      lemlistBefore,
    );
    expect(await prisma.outreachEvent.count()).toBe(journalBefore + (WEBHOOK_SECRET === "" ? 0 : 1));
  }, 180_000);

  it("réversible : décoché, le relevé reprend et le refus revient", async () => {
    await setRetired(false);
    expect(await page().locator("[data-lemlist-retired]").count()).toBe(0);

    const before = received();
    expect((await cronPass()).status).not.toBe("retired");
    expect(received()).toBeGreaterThan(before);

    const outcome = await enrol(ids["sonia"] ?? "");
    expect(outcome.enrolled).toBe(0);
    expect(outcome.refused[0]?.reason).toContain("campagne lemlist");
  }, 90_000);
});
