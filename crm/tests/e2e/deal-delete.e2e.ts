import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { prisma } from "../../lib/db";
import { BASE_URL, chromiumPath, openBrowser, reachable, signIn, type Session } from "./browser";

/**
 * **Jalon 117 : supprimer une affaire, même quand elle a vécu.**
 *
 * Ce que seul un navigateur établit ici :
 *
 * 1. **« Supprimer… » se trouve** — dans le menu ⋯ d'une carte du pipeline —
 *    et il **ouvre la fiche sur sa confirmation** au lieu d'effacer depuis la
 *    liste ;
 * 2. **une affaire qui a vécu demande son nom** : le bouton reste éteint tant
 *    que le nom tapé n'est pas exact, casse comprise ;
 * 3. **ce qui part part, ce qui reste reste**, lu en base après le clic : la
 *    tâche et la note ont disparu, les deux échanges sont toujours là — celui
 *    qui ne portait que l'affaire a **hérité** de son contact ;
 * 4. **le serveur ne se fie pas au bouton** : un `DELETE` sans nom sur une
 *    affaire qui a vécu répond 409 et n'efface rien ;
 * 5. **une affaire toute neuve** se supprime d'une confirmation simple, comme
 *    avant ;
 * 6. **à 390 px**, le champ et le bouton sont atteignables — `reachable()`.
 */

const password = process.env.E2E_PASSWORD ?? "";
const available = chromiumPath() !== null && password !== "";
const describeBrowser = available ? describe : describe.skip;

if (!available) {
  console.warn("[e2e] suppression d'affaire ignorée : ni Chromium ni E2E_PASSWORD");
}

const LIVED = "e2e-117-lived";
const LIVED_NAME = "Recette 117 — Affaire qui a vécu";
const PHONE = "e2e-117-phone";
const PHONE_NAME = "Recette 117 — Vue téléphone";
const GUARDED = "e2e-117-guarded";
const FRESH = "e2e-117-fresh";
const FRESH_NAME = "Recette 117 — Doublon tout neuf";
const CONTACT = "p1";
const IDS = [LIVED, PHONE, GUARDED, FRESH];

async function wipe(): Promise<void> {
  await prisma.activity.deleteMany({ where: { id: { startsWith: "e2e-117-" } } });
  await prisma.task.deleteMany({ where: { id: { startsWith: "e2e-117-" } } });
  await prisma.deal.deleteMany({ where: { id: { in: IDS } } });
}

/** Une affaire qui porte tout ce qui « retient » : échanges, déplacement, tâche, note. */
async function lived(id: string, name: string): Promise<void> {
  const now = new Date();
  await prisma.deal.create({
    data: {
      id,
      name,
      amount: 3480,
      owner: "Yanis",
      stageId: "s3",
      contactId: CONTACT,
      searchText: name.toLowerCase(),
      stageVisits: { create: [{ stageId: "s1" }, { stageId: "s3" }] },
    },
  });
  await prisma.activity.createMany({
    data: [
      // Rattaché au contact **et** à l'affaire : il reste sur la fiche.
      { id: `${id}-call`, type: "appel", date: now, owner: "Yanis", dealId: id, contactId: CONTACT },
      // Rattaché à l'affaire seule : il doit hériter du contact, pas disparaître.
      { id: `${id}-mail`, type: "email", date: now, owner: "Yanis", dealId: id },
      { id: `${id}-note`, type: "note", date: now, owner: "Yanis", dealId: id, notes: "Étape changée." },
    ],
  });
  await prisma.task.create({
    data: { id: `${id}-task`, title: "Relancer", due: now, owner: "Yanis", dealId: id },
  });
}

async function seed(): Promise<void> {
  await wipe();
  await lived(LIVED, LIVED_NAME);
  await lived(PHONE, PHONE_NAME);
  await lived(GUARDED, "Recette 117 — Garde serveur");
  await prisma.deal.create({
    data: {
      id: FRESH,
      name: FRESH_NAME,
      amount: 100,
      owner: "Yanis",
      stageId: "s1",
      searchText: FRESH_NAME.toLowerCase(),
      stageVisits: { create: [{ stageId: "s1" }] },
    },
  });
}

/** Ouvre le menu ⋯ de la carte et choisit « Supprimer… ». */
async function askDeleteFromCard(page: Page, name: string): Promise<void> {
  await page.goto(`${BASE_URL}/pipeline`, { waitUntil: "domcontentloaded" });
  const menu = page.getByRole("button", { name: `Actions pour ${name}` });
  await menu.waitFor({ state: "visible", timeout: 20_000 });
  await menu.scrollIntoViewIfNeeded();
  expect(await reachable(menu), "le menu ⋯ de la carte est atteignable").toBe(true);
  await menu.click();
  const entry = page.getByRole("menuitem", { name: "Supprimer…" });
  await entry.waitFor({ state: "visible", timeout: 10_000 });
  expect(await reachable(entry), "« Supprimer… » est atteignable").toBe(true);
  await entry.click();
}

describeBrowser("supprimer une affaire", () => {
  let browser: Browser;
  let session: Session;

  beforeAll(async () => {
    await seed();
    browser = await openBrowser();
    session = await signIn(browser, password);
  });

  afterAll(async () => {
    await browser?.close();
    await wipe();
  });

  it("depuis la carte : la fiche s'ouvre sur sa confirmation, et demande le nom", async () => {
    const { page } = session;
    await askDeleteFromCard(page, LIVED_NAME);

    const zone = page.locator("[data-deal-delete-zone]");
    await zone.waitFor({ state: "visible", timeout: 20_000 });
    expect(await reachable(zone), "la confirmation s'est fait voir").toBe(true);

    // Elle dit ce qui retient, ce qui part, et ce qui reste.
    const text = await zone.innerText();
    expect(text).toContain("Cette affaire porte une histoire");
    expect(text).toContain("1 tâche(s)");
    expect(text).toContain("2 échange(s) consigné(s) resteront sur la fiche");
    // Rien n'est encore effacé : ouvrir la confirmation ne supprime pas.
    expect(await prisma.deal.count({ where: { id: LIVED } })).toBe(1);

    const force = page.locator("[data-deal-delete-force]");
    const name = page.locator("[data-deal-delete-name]");
    expect(await reachable(name)).toBe(true);
    expect(await force.isDisabled(), "éteint tant que rien n'est tapé").toBe(true);

    // La casse compte : c'est la friction demandée.
    await name.fill(LIVED_NAME.toLowerCase());
    expect(await force.isDisabled(), "éteint sur une casse approchée").toBe(true);

    await name.fill(LIVED_NAME);
    expect(await force.isDisabled()).toBe(false);
    expect(await reachable(force)).toBe(true);
    await force.click();

    await expect
      .poll(() => prisma.deal.count({ where: { id: LIVED } }), { timeout: 15_000 })
      .toBe(0);

    // Ce qui part.
    expect(await prisma.task.count({ where: { id: `${LIVED}-task` } })).toBe(0);
    expect(await prisma.activity.count({ where: { id: `${LIVED}-note` } })).toBe(0);
    expect(await prisma.dealStageVisit.count({ where: { dealId: LIVED } })).toBe(0);

    // Ce qui reste : les deux échanges, sur la fiche de la personne.
    const kept = await prisma.activity.findMany({
      where: { id: { in: [`${LIVED}-call`, `${LIVED}-mail`] } },
      select: { id: true, dealId: true, contactId: true },
      orderBy: { id: "asc" },
    });
    expect(kept).toEqual([
      { id: `${LIVED}-call`, dealId: null, contactId: CONTACT },
      { id: `${LIVED}-mail`, dealId: null, contactId: CONTACT },
    ]);

    // Et la carte a quitté le tableau.
    await expect
      .poll(() => page.getByRole("button", { name: `Actions pour ${LIVED_NAME}` }).count(), {
        timeout: 15_000,
      })
      .toBe(0);
  }, 180_000);

  it("le serveur refuse sans le nom, bouton ou pas", async () => {
    const { page } = session;
    await page.goto(`${BASE_URL}/affaires`, { waitUntil: "domcontentloaded" });
    /*
      L'appel part **de la page**, avec sa session : `page.request` n'envoie
      pas un cookie `Secure` sur une adresse en clair, et répondrait 401 — ce
      qui prouverait le verrou du jalon 9, pas la règle qu'on vérifie ici.
    */
    const call = (path: string) =>
      page.evaluate(async (url) => {
        const response = await fetch(url, { method: "DELETE" });
        return { status: response.status, body: await response.text() };
      }, path);

    const refused = await call(`/api/deals/${GUARDED}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toContain("tapez son nom exact");

    const wrong = await call(
      `/api/deals/${GUARDED}?confirmName=${encodeURIComponent("recette 117")}`,
    );
    expect(wrong.status).toBe(409);
    expect(await prisma.deal.count({ where: { id: GUARDED } })).toBe(1);
    expect(await prisma.task.count({ where: { id: `${GUARDED}-task` } })).toBe(1);
  }, 60_000);

  it("une affaire toute neuve se supprime d'une confirmation simple", async () => {
    const { page } = session;
    await page.goto(`${BASE_URL}/affaires?fiche=${FRESH}`, { waitUntil: "domcontentloaded" });
    const open = page.locator("[data-deal-delete-open]");
    await open.waitFor({ state: "visible", timeout: 20_000 });
    await open.scrollIntoViewIfNeeded();
    expect(await reachable(open)).toBe(true);
    await open.click();

    const confirm = page.locator("[data-deal-delete-confirm]");
    await confirm.waitFor({ state: "visible", timeout: 15_000 });
    // Aucun nom à taper : rien ne s'y est accroché.
    expect(await page.locator("[data-deal-delete-name]").count()).toBe(0);
    expect(await reachable(confirm)).toBe(true);
    await confirm.click();

    await expect
      .poll(() => prisma.deal.count({ where: { id: FRESH } }), { timeout: 15_000 })
      .toBe(0);
  }, 120_000);

  it("reste atteignable à 390 px", async () => {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await phone.context().addCookies(await session.page.context().cookies());
      await askDeleteFromCard(phone, PHONE_NAME);

      const name = phone.locator("[data-deal-delete-name]");
      await name.waitFor({ state: "visible", timeout: 20_000 });
      expect(await reachable(name), "le champ du nom est atteignable").toBe(true);
      await name.fill(PHONE_NAME);

      const force = phone.locator("[data-deal-delete-force]");
      await force.scrollIntoViewIfNeeded();
      expect(await reachable(force), "« Supprimer quand même » est atteignable").toBe(true);

      const overflow = await phone.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      await force.click();
      await expect
        .poll(() => prisma.deal.count({ where: { id: PHONE } }), { timeout: 15_000 })
        .toBe(0);
    } finally {
      await phone.close();
    }
  }, 180_000);

  it("n'a rien écrit dans la console", () => {
    // Le 409 de la garde serveur est voulu : c'est la réponse que le test demande.
    const noise = session.errors.filter((error) => !/favicon|409/i.test(error));
    expect(noise, noise.join("\n")).toEqual([]);
  });
});
