import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { prisma } from "../../lib/db";
import { BASE_URL, chromiumPath, reachable, signIn, type Session } from "./browser";

/**
 * **La file LinkedIn (jalon 118), cliquée de bout en bout.**
 *
 * Ce fichier est la recette du lot A : plafond vide, import des relations,
 * plafond à trois, voix imposée par le serveur, « Copier et ouvrir », « Envoyé »,
 * « A répondu », commentaire à coller. Chaque chiffre vient d'un **jeu de
 * recette** semé ici (préfixe `E2e118`), jamais de données réelles.
 *
 * ## Ce qu'il lui faut, et pourquoi il s'ignore sinon
 *
 * - un serveur lancé avec `LINKEDIN_COPILOT_ENABLED=true` ;
 * - le substitut Anthropic (`scripts/mock-anthropic.ts`) lancé avec
 *   `MOCK_LINKEDIN=<fichier>`, et ce même chemin dans `E2E_LINKEDIN_MOCK_FILE` :
 *   c'est en écrivant dans ce fichier que le test **injecte** un tiret long, un
 *   lien, un terme interdit ou « Aura Flow », pour prouver que le serveur les
 *   corrige ou les refuse ;
 * - `E2E_CRON_SECRET`, le secret du passage quotidien, pour rejouer le travail.
 *
 * `E2E_LINKEDIN_MOCK_FILE` sert aussi d'**accord explicite** : ce test vide les
 * quatre tables du copilote (`linkedin_*`) avant et après lui. Il ne doit donc
 * tourner que sur une base de recette, et c'est la présence de cette variable
 * qui le dit.
 *
 * ## linkedin.com n'est jamais chargé, ni même joint
 *
 * Deux verrous, et le second vient d'une mesure. Toute requête vers
 * linkedin.com est **servie par le test lui-même** (une page vide), au niveau
 * du contexte du navigateur : « Copier et ouvrir » ouvre bien un onglet, dont
 * on lit l'adresse. Mais ce verrou ne voit que les requêtes HTTP : au premier
 * passage, Chromium a tenté **trois pré-connexions** vers www.linkedin.com, une
 * par clic sur le lien (il ouvre la connexion dès l'appui, avant toute
 * requête), que le proxy de la session a refusées. Le navigateur de cette
 * recette est donc lancé avec un **proxy mort** (`127.0.0.1:9`) : seule la
 * boucle locale lui reste joignable, et rien ne peut sortir vers LinkedIn, par
 * construction et non par interception.
 */

const PASSWORD = process.env.E2E_PASSWORD ?? process.env.WORKSPACE_PASSWORD;
const MOCK_FILE = process.env.E2E_LINKEDIN_MOCK_FILE ?? "";
const CRON_SECRET = process.env.E2E_CRON_SECRET ?? "";
const DUMP = process.env.E2E_ANTHROPIC_DUMP ?? "";
const skip = chromiumPath() === null || PASSWORD === undefined || MOCK_FILE === "" || CRON_SECRET === "";

const TAG = "E2e118";
const SLUG = "e2e-118";
const DOMAIN = "e2e-118.test";
const POST_URL = "https://www.linkedin.com/posts/e2e118-recette-activity-7000000000000000118-abcd";
const POST_TEXT =
  "Nous avons réduit de moitié le délai de réponse du service client en trois mois. La clé a été de former l'équipe avant de changer d'outil.";

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let browser: Browser | null = null;
let session: Session | null = null;
let context: BrowserContext | null = null;
/** Ce que le navigateur a voulu charger chez LinkedIn (et que le test a servi). */
const linkedinRequests: string[] = [];

const ids: Record<string, string> = {};

function profile(slug: string): string {
  return `https://www.linkedin.com/in/${slug}-e2e118`;
}

/** Le jour de Paris d'il y a `days` jours, écrit comme l'export : le produit compte en jours de Paris. */
function daysAgo(days: number): string {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" })
    .format(new Date())
    .split("-")
    .map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) - days, 12));
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** L'export officiel : des lignes de notes, une ligne vide, puis le tableau. */
function connectionsCsv(): string {
  return [
    "Notes:",
    '"When exporting your connection data, you may notice that some of the email addresses are missing. You will only see email addresses for connections who allowed their connections to see or download their email address."',
    "",
    "First Name,Last Name,URL,Email Address,Company,Position,Connected On",
    `Léa,${TAG},${profile("lea")},,${TAG} Atelier,Directrice e-commerce,${daysAgo(3)}`,
    `Marc,${TAG},${profile("marc")},marc@${DOMAIN},${TAG} Atelier,Responsable CRM,${daysAgo(40)}`,
    `Paul,${TAG},${profile("paul")},,${TAG} Conseil,Associé,${daysAgo(200)}`,
    `Nina,${TAG},${profile("nina")},,${TAG} Studio,Fondatrice,${daysAgo(2)}`,
    `Double,${TAG},${profile("double")},,${TAG} Atelier,Acheteur,${daysAgo(60)}`,
    "",
  ].join("\n");
}

async function wipe(): Promise<void> {
  await prisma.linkedinQueueItem.deleteMany({});
  await prisma.linkedinConnection.deleteMany({});
  await prisma.linkedinPref.deleteMany({});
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
  await prisma.task.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.activity.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
  await prisma.company.deleteMany({ where: { name: { startsWith: TAG } } });
}

async function person(
  key: string,
  firstName: string,
  extra: { linkedin?: string; email?: string; tag?: string; companyId?: string } = {},
): Promise<void> {
  const contact = await prisma.contact.create({
    data: {
      firstName,
      lastName: TAG,
      email: extra.email ?? "",
      linkedin: extra.linkedin ?? "",
      tag: extra.tag ?? "",
      lifecycle: "Prospect",
      owner: "Yanis",
      companyId: extra.companyId ?? null,
      searchText: `${firstName.toLowerCase()} ${TAG.toLowerCase()}`,
      nameKey: `${TAG.toLowerCase()} ${firstName.toLowerCase()}`,
    },
  });
  ids[key] = contact.id;
}

async function seed(): Promise<void> {
  const company = await prisma.company.create({
    data: { name: `${TAG} Atelier`, searchText: `${TAG.toLowerCase()} atelier` },
  });
  // Reconnue par URL, relation de trois jours : c'est elle qu'on remercie.
  await person("lea", "Léa", { linkedin: profile("lea"), email: `lea@${DOMAIN}`, companyId: company.id });
  // Reconnu par adresse : la fiche ne porte pas d'URL LinkedIn.
  await person("marc", "Marc", { email: `marc@${DOMAIN}`, companyId: company.id });
  // Partenaire : deuxième groupe de l'ordre du brief.
  await person("paul", "Paul", { linkedin: profile("paul"), tag: "Partenaire" });
  // Deux fiches pour une même URL : la ligne du fichier est ambiguë.
  await person("double1", "Double", { linkedin: profile("double") });
  await person("double2", "Doublon", { linkedin: profile("double") });

  // Une campagne du CRM où Léa attend son étape 2 (preuve 7).
  const box = await prisma.mailbox.create({
    data: {
      slug: SLUG,
      label: "Recette 118",
      position: 118,
      active: true,
      smtpHost: "127.0.0.1",
      smtpPort: 9025,
      smtpEncryption: "starttls",
      smtpUser: `${SLUG}@aura.test`,
      smtpFrom: `${SLUG}@aura.test`,
      smtpFromName: "Recette 118",
      signName: "Yanis Tidahy",
      signTitle: "Fondateur, Aura Flow AI",
      signPhone: "07 85 28 35 36",
      imapHost: "",
      imapCopyEnabled: false,
    },
  });
  const campaign = await prisma.campaign.create({
    data: { name: `${TAG} campagne`, mailboxId: box.id, mode: "manual" },
  });
  const step = (position: number) => ({
    position,
    delayDays: 0,
    brief: "",
    mode: "manual",
    subject: `Étape ${position} pour Léa`,
    body: `Bonjour Léa,\n\nMessage de l'étape ${position}.\n\nBien à vous,`,
  });
  const sequence = await prisma.emailSequence.create({
    data: {
      name: `${TAG} campagne`,
      campaignId: campaign.id,
      active: true,
      autoMode: false,
      steps: { create: [step(1), step(2)] },
    },
  });
  const sentAt = new Date(Date.now() - 5 * 86_400_000);
  const enrollment = await prisma.sequenceEnrollment.create({
    data: {
      sequenceId: sequence.id,
      contactId: ids["lea"] ?? "",
      status: "active",
      lastStep: 1,
      lastSentAt: sentAt,
      enrolledAt: sentAt,
    },
  });
  const departure = await prisma.sequenceDeparture.create({
    data: {
      enrollmentId: enrollment.id,
      step: 2,
      round: 1,
      status: "pending",
      day: new Date().toISOString().slice(0, 10),
      subject: "Étape 2 pour Léa",
      body: "Bonjour Léa,\n\nMessage de l'étape 2.\n\nBien à vous,",
    },
  });
  ids["enrollment"] = enrollment.id;
  ids["departure"] = departure.id;
}

/* ------------------------------------------------------------ les outils --- */

function page(): Page {
  if (session === null) throw new Error("session absente");
  return session.page;
}

/**
 * Un appel d'API **depuis la page**, avec sa session : `page.request` n'envoie
 * pas le cookie `Secure` sur une adresse en clair, le navigateur si (voir le
 * test de suppression d'affaire, jalon 117).
 */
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

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string): Promise<T> {
  const limit = Date.now() + 20_000;
  let value = await read();
  while (!done(value)) {
    if (Date.now() > limit) throw new Error(`attente dépassée : ${label} (${JSON.stringify(value)})`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    value = await read();
  }
  return value;
}

/** Les appels au modèle faits pour LinkedIn, comptés dans `api_usage`. */
async function linkedinCalls(): Promise<number> {
  return prisma.apiUsage.count({ where: { detail: { in: ["linkedin-dm", "linkedin-comment"] } } });
}

/** Les mêmes, comptés par le substitut : ce qui est réellement arrivé chez lui. */
function dumpedCalls(): number | null {
  if (DUMP === "") return null;
  let raw = "";
  try {
    raw = readFileSync(DUMP, "utf8");
  } catch {
    return 0;
  }
  return raw
    .split("\n")
    .filter((line) => line.includes("message privé LinkedIn") || line.includes("commentaire LinkedIn")).length;
}

function inject(text: string, missing = ""): void {
  writeFileSync(MOCK_FILE, JSON.stringify({ text, missing }));
}

function conform(): void {
  writeFileSync(MOCK_FILE, "");
}

async function openQueue(): Promise<void> {
  await page().goto(`${BASE_URL}/linkedin`, { waitUntil: "domcontentloaded" });
  await page().locator("[data-linkedin-queue]").waitFor({ state: "visible", timeout: 20_000 });
}

async function click(locator: ReturnType<Page["locator"]>, label: string): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  expect(await reachable(locator), `${label} : hors de portée`).toBe(true);
  await locator.click();
}

function lineOf(id: string) {
  return page().locator(`[data-linkedin-line="${id}"]`);
}

async function rowOf(id: string) {
  return prisma.linkedinQueueItem.findUniqueOrThrow({ where: { id } });
}

/** Attend que l'écran dise ce que dit la base pour cette ligne. */
async function synced(id: string): Promise<Awaited<ReturnType<typeof rowOf>>> {
  const row = await rowOf(id);
  await page().waitForFunction(
    ([lineId, state, text]) => {
      const card = document.querySelector(`[data-linkedin-line="${lineId}"]`);
      const area = card?.querySelector<HTMLTextAreaElement>("[data-line-text]");
      return card?.getAttribute("data-draft-state") === state && area?.value === text;
    },
    [id, row.draftState, row.text] as const,
    { timeout: 20_000 },
  );
  return row;
}

/** « Régénérer » avec la réponse que le substitut doit rendre. */
async function regenerate(id: string): Promise<Awaited<ReturnType<typeof rowOf>>> {
  const before = await rowOf(id);
  await click(lineOf(id).locator('[data-gesture="regenerate"]'), "Régénérer");
  await until(
    () => rowOf(id),
    (row) => row.calls === before.calls + 1 && row.draftState !== "pending",
    "régénération",
  );
  return synced(id);
}

async function issuesOf(id: string): Promise<string> {
  const list = lineOf(id).locator("[data-line-issues]");
  return (await list.count()) === 0 ? "" : list.innerText();
}

/** La pastille « Messages envoyés » et la liste qu'elle ouvre. */
async function messagesFigure(): Promise<number> {
  await page().goto(`${BASE_URL}/pilotage`, { waitUntil: "domcontentloaded" });
  const card = page().locator('[data-objective="messages"]');
  const shown = Number(await card.locator("[data-objective-value]").innerText());
  await click(card.locator("a").first(), "pastille messages");
  await page().waitForURL((url) => url.pathname.startsWith("/pilotage/liste"), { timeout: 15_000 });
  const announced = Number(await page().locator("[data-list-count]").innerText());
  const rows = await page().locator("[data-row]").count();
  expect(announced, "la liste annonce autre chose que la pastille").toBe(shown);
  expect(rows, "la liste n'a pas la longueur annoncée").toBe(shown);
  return shown;
}

async function listCount(metric: string): Promise<number> {
  await page().goto(`${BASE_URL}/pilotage/liste?metric=${metric}`, { waitUntil: "domcontentloaded" });
  return Number(await page().locator("[data-list-count]").innerText());
}

/** Clique « Copier et ouvrir » : rend le presse-papiers et l'adresse de l'onglet. */
async function copyAndOpen(id: string): Promise<{ clipboard: string; shown: string; opened: string }> {
  if (context === null) throw new Error("contexte absent");
  const line = lineOf(id);
  const shown = await line.locator("[data-line-text]").inputValue();
  const link = line.locator('[data-gesture="copy-open"]');
  await link.scrollIntoViewIfNeeded();
  expect(await reachable(link), "Copier et ouvrir : hors de portée").toBe(true);
  expect(await link.getAttribute("target")).toBe("_blank");
  const [popup] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await popup.waitForLoadState("domcontentloaded");
  const opened = popup.url();
  await popup.close();
  await page().bringToFront();
  expect(await reachable(line.locator("[data-copied]")), "« Texte copié » ne se voit pas").toBe(true);
  const clipboard = await page().evaluate(() => navigator.clipboard.readText());
  return { clipboard, shown, opened };
}

async function cron(): Promise<{ linkedin: { status: string; created: number } | null }> {
  const response = await fetch(`${BASE_URL}/api/cron/daily`, {
    method: "POST",
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
  expect(response.status, "le passage quotidien a échoué").toBe(200);
  return (await response.json()) as { linkedin: { status: string; created: number } | null };
}

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
}

async function slotted(): Promise<number> {
  return prisma.linkedinQueueItem.count({ where: { kind: "dm", day: today(), slot: { not: null } } });
}

/* ---------------------------------------------------------------- recette -- */

describe.skipIf(skip)("la file LinkedIn, au clic", () => {
  beforeAll(async () => {
    conform();
    await wipe();
    await seed();

    browser = await chromium.launch({
      executablePath: chromiumPath() ?? undefined,
      // Aucune sortie réseau : voir l'en-tête. La boucle locale contourne le
      // proxy par défaut dans Chromium, donc le CRM de recette reste joignable.
      args: ["--proxy-server=http://127.0.0.1:9"],
    });
    session = await signIn(browser, PASSWORD ?? "");
    context = session.page.context();
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(BASE_URL).origin });
    await context.route(/^https?:\/\/([a-z0-9-]+\.)*linkedin\.com\//i, async (route) => {
      linkedinRequests.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/html", body: "<title>substitut de recette</title>" });
    });

    const probe = await api("GET", "/api/linkedin/queue");
    if (probe.status !== 200) {
      throw new Error(
        `/api/linkedin/queue répond ${probe.status} : le serveur de recette n'est pas lancé avec LINKEDIN_COPILOT_ENABLED=true.`,
      );
    }
  }, 120_000);

  afterAll(async () => {
    conform();
    await browser?.close();
    await wipe();
    await prisma.$disconnect();
  }, 60_000);

  it("plafond vide : aucun brouillon, aucun appel, et l'écran le dit", async () => {
    const usage = await linkedinCalls();
    const dumped = dumpedCalls();

    await openQueue();
    expect(await reachable(page().locator("[data-queue-no-cap]"))).toBe(true);
    expect(await page().locator("[data-queue-prepare]").count(), "« Préparer » offert sans plafond").toBe(0);
    expect(await page().locator("[data-queue-summary]").innerText()).toContain("plafond quotidien non réglé");

    // Le travail rejoué par ses deux portes : la route et le passage quotidien.
    const forced = await api("POST", "/api/linkedin/queue/prepare");
    expect((forced.data as { status: string }).status).toBe("no_cap");
    expect((await cron()).linkedin?.status).toBe("no_cap");

    // « Préparer un DM » depuis une fiche est refusé lui aussi, et le dit.
    await page().goto(`${BASE_URL}/contacts?fiche=${ids["lea"]}`, { waitUntil: "domcontentloaded" });
    const box = page().locator("[data-contact-linkedin]");
    await box.waitFor({ state: "visible", timeout: 20_000 });
    await box.scrollIntoViewIfNeeded();
    expect(await reachable(box.locator("[data-contact-no-cap]"))).toBe(true);
    expect(await box.locator("[data-contact-prepare-dm]").isDisabled()).toBe(true);
    const refused = await api("POST", "/api/linkedin/queue/dm", { contactId: ids["lea"] });
    expect(refused.status).toBe(409);

    expect(await prisma.linkedinQueueItem.count()).toBe(0);
    expect(await linkedinCalls(), "api_usage a bougé avec un plafond vide").toBe(usage);
    if (dumped !== null) expect(dumpedCalls(), "le substitut a reçu un appel").toBe(dumped);
  }, 90_000);

  it("importe le CSV Connections avec ses notes, et un second import ne crée rien", async () => {
    const contactsBefore = await prisma.contact.count();
    await openQueue();

    const file = { name: "Connections.csv", mimeType: "text/csv", buffer: Buffer.from(connectionsCsv(), "utf8") };
    const input = page().locator("[data-connections-file]");
    await input.scrollIntoViewIfNeeded();
    await input.setInputFiles(file);

    const report = page().locator("[data-connections-report]");
    await report.waitFor({ state: "visible", timeout: 20_000 });
    const cell = async (key: string) => Number(await report.locator(`[data-report="${key}"]`).innerText());
    expect(await cell("total")).toBe(5);
    expect(await cell("matchedUrl"), "Léa et Paul, par URL").toBe(2);
    expect(await cell("matchedEmail"), "Marc, par adresse").toBe(1);
    expect(await cell("created"), "Nina, absente").toBe(1);
    expect(await cell("ambiguous")).toBe(1);

    // L'ambiguë est listée avec les deux fiches candidates, et rattachée à personne.
    const ambiguous = page().locator("[data-connections-ambiguous]");
    await ambiguous.scrollIntoViewIfNeeded();
    expect(await reachable(ambiguous)).toBe(true);
    const listed = await ambiguous.innerText();
    expect(listed).toContain(`Double ${TAG}`);
    expect(listed).toContain(`Doublon ${TAG}`);
    const orphan = await prisma.linkedinConnection.findFirstOrThrow({ where: { match: "ambiguous" } });
    expect(orphan.contactId).toBeNull();

    expect(await prisma.contact.count()).toBe(contactsBefore + 1);
    const nina = await prisma.contact.findFirstOrThrow({ where: { firstName: "Nina", lastName: TAG } });
    expect(nina.source).toBe("relation LinkedIn");
    ids["nina"] = nina.id;
    // Reconnu par adresse : la fiche gagne l'URL qui lui manquait.
    const marc = await prisma.contact.findUniqueOrThrow({ where: { id: ids["marc"] } });
    expect(marc.linkedin).toBe(profile("marc"));
    // Le fichier portait une adresse : elle n'est pas recopiée dans la table des relations.
    const columns = Object.keys(await prisma.linkedinConnection.findFirstOrThrow());
    expect(columns.some((name) => name.toLowerCase().includes("email"))).toBe(false);

    // Second import du même fichier.
    await input.setInputFiles([]);
    await input.setInputFiles(file);
    await page().waitForFunction(
      () => document.querySelector('[data-report="alreadyKnown"]')?.textContent?.trim() === "4",
      undefined,
      { timeout: 20_000 },
    );
    expect(await cell("created")).toBe(0);
    expect(await cell("matchedUrl")).toBe(0);
    expect(await cell("matchedEmail")).toBe(0);
    expect(await cell("ambiguous")).toBe(1);
    expect(await prisma.contact.count(), "le second import a créé une fiche").toBe(contactsBefore + 1);
    expect(await prisma.linkedinConnection.count()).toBe(5);
  }, 90_000);

  it("plafond à 3 : exactement trois brouillons, même après rechargement et rejeu", async () => {
    const usage = await linkedinCalls();
    const dumped = dumpedCalls();

    // Le plafond se fixe dans /reglages, par l'utilisateur.
    await page().goto(`${BASE_URL}/reglages`, { waitUntil: "domcontentloaded" });
    const panel = page().locator("[data-linkedin-settings]");
    await panel.waitFor({ state: "visible", timeout: 20_000 });
    const cap = panel.locator("[data-linkedin-cap]");
    await cap.scrollIntoViewIfNeeded();
    expect(await cap.inputValue(), "le plafond n'est pas vide par défaut").toBe("");
    await cap.fill("3");
    await click(panel.locator("[data-linkedin-save]"), "Enregistrer les réglages LinkedIn");
    await panel.locator('[data-linkedin-notice="ok"]').waitFor({ state: "visible", timeout: 20_000 });

    await openQueue();
    await click(page().locator("[data-queue-prepare]"), "Préparer maintenant");
    await page().locator('[data-queue-feedback="ok"]').waitFor({ state: "visible", timeout: 30_000 });
    await until(slotted, (count) => count === 3, "trois brouillons");
    await page().waitForFunction(
      () => document.querySelectorAll('[data-linkedin-line][data-kind="dm"]').length === 3,
      undefined,
      { timeout: 20_000 },
    );
    expect(await linkedinCalls(), "trois brouillons, trois appels").toBe(usage + 3);
    if (dumped !== null) expect(dumpedCalls()).toBe(dumped + 3);

    // Rechargement : l'ouverture de l'écran ne prépare rien.
    await openQueue();
    expect(await page().locator('[data-linkedin-line][data-kind="dm"]').count()).toBe(3);
    // Rejeu par le bouton, puis par le passage quotidien, deux fois.
    await click(page().locator("[data-queue-prepare]"), "Préparer maintenant (rejeu)");
    await page().locator('[data-queue-feedback="ok"]').waitFor({ state: "visible", timeout: 30_000 });
    expect(await page().locator("[data-queue-feedback]").innerText()).toContain("déjà préparée");
    expect((await cron()).linkedin?.created).toBe(0);
    expect((await cron()).linkedin?.created).toBe(0);

    expect(await slotted()).toBe(3);
    expect(await prisma.linkedinQueueItem.count({ where: { kind: "dm" } })).toBe(3);
    expect(await linkedinCalls(), "le rejeu a rappelé le modèle").toBe(usage + 3);
    if (dumped !== null) expect(dumpedCalls()).toBe(dumped + 3);

    // L'ordre du brief : les nouvelles relations d'abord, puis un partenaire.
    const rows = await prisma.linkedinQueueItem.findMany({ where: { kind: "dm" }, orderBy: { slot: "asc" } });
    expect(rows.map((row) => row.reason)).toEqual(["new_connection", "new_connection", "partner"]);
    expect(rows[0]?.contactId, "la relation de 2 jours passe avant celle de 3").toBe(ids["nina"]);
    expect(rows[1]?.contactId).toBe(ids["lea"]);
    for (const row of rows) {
      if (row.contactId === ids["lea"]) ids["leaLine"] = row.id;
      if (row.contactId === ids["nina"]) ids["ninaLine"] = row.id;
      if (row.reason === "partner") ids["partnerLine"] = row.id;
    }
  }, 120_000);

  it("remercie la relation de 3 jours, et tout DM finit par « À bientôt »", async () => {
    await openQueue();
    const lea = lineOf(ids["leaLine"] ?? "");
    expect(await lea.getAttribute("data-draft-state")).toBe("ready");
    expect(await lea.locator("[data-line-reason]").innerText()).toContain("Nouvelle relation (il y a 3 jours)");
    const text = await lea.locator("[data-line-text]").inputValue();
    expect(text.replace(/^Bonjour[^\n]*\n+/, ""), "le message n'ouvre pas sur le remerciement").toMatch(
      /^Merci pour la connexion/,
    );

    const all = await page().locator('[data-linkedin-line][data-kind="dm"] [data-line-text]').all();
    expect(all).toHaveLength(3);
    for (const area of all) {
      expect((await area.inputValue()).trimEnd().endsWith("À bientôt")).toBe(true);
    }
    // Le partenaire, relation ancienne, n'est pas remercié : la règle est bien conditionnelle.
    const partner = await lineOf(ids["partnerLine"] ?? "").locator("[data-line-text]").inputValue();
    expect(partner).not.toContain("Merci pour la connexion");
  }, 60_000);

  it("corrige ou refuse côté serveur chaque cas injecté dans la réponse du modèle", async () => {
    const id = ids["leaLine"] ?? "";
    await openQueue();
    const copy = lineOf(id).locator('[data-gesture="copy-open"]');
    const sent = lineOf(id).locator('[data-gesture="sent"]');
    expect(await copy.count()).toBe(1);

    // 1. Tiret long : corrigé, le brouillon reste prêt.
    inject("Bonjour Léa,\n\nMerci pour la connexion — au plaisir d'échanger avec vous.\n\nÀ bientôt");
    let row = await regenerate(id);
    expect(row.text).not.toContain("—");
    expect(row.draftState).toBe("ready");
    expect(await lineOf(id).locator("[data-line-corrections]").innerText()).toContain("Tiret long retiré");

    // 2. Pas de formule de fin : posée par le serveur.
    inject("Bonjour Léa,\n\nMerci pour la connexion. Au plaisir d'échanger avec vous.");
    row = await regenerate(id);
    expect(row.text.endsWith("À bientôt")).toBe(true);
    expect(row.draftState).toBe("ready");
    expect(await lineOf(id).locator("[data-line-corrections]").innerText()).toContain("À bientôt");

    // 3 à 7. Refus nommés : jamais présentés comme prêts, jamais copiables.
    const refusals: readonly (readonly [string, string, string, RegExp])[] = [
      ["un lien", "Bonjour Léa,\n\nMerci pour la connexion. Voici notre page : https://exemple.test/demo\n\nÀ bientôt", "", /Contient un lien/],
      ["un terme interdit", "Bonjour Léa,\n\nMerci pour la connexion. Je monte des outils sans code pour les boutiques.\n\nÀ bientôt", "", /terme interdit : « sans code »/],
      ["« Aura Flow » dans un premier message", "Bonjour Léa,\n\nMerci pour la connexion. Je travaille chez Aura Flow AI.\n\nÀ bientôt", "", /Nomme Aura Flow dans un premier message/],
      ["pas de remerciement", "Bonjour Léa,\n\nJe prends un moment pour vous saluer.\n\nÀ bientôt", "", /Ne commence pas par remercier/],
      ["un contexte manquant", "Bonjour Léa,\n\nMerci pour la connexion.\n\nÀ bientôt", "le sujet de son dernier post", /Contexte manquant : le sujet de son dernier post/],
    ];
    for (const [label, text, missing, issue] of refusals) {
      inject(text, missing);
      row = await regenerate(id);
      expect(row.draftState, label).toBe("flagged");
      expect(await issuesOf(id), label).toMatch(issue);
      expect(await copy.count(), `${label} : le brouillon reste copiable`).toBe(0);
      expect(await reachable(lineOf(id).locator("[data-line-not-ready]")), label).toBe(true);
      expect(await lineOf(id).locator("[data-line-draft]").innerText(), label).not.toMatch(/^Prêt$/i);
    }

    // Une retouche à la main passe par le même juge, sans appel au modèle.
    conform();
    row = await regenerate(id);
    expect(row.draftState).toBe("ready");
    const calls = await linkedinCalls();
    const area = lineOf(id).locator("[data-line-text]");
    await area.fill(`${row.text.replace(/\n\nÀ bientôt$/, "")} Plus de détails sur www.exemple.test\n\nÀ bientôt`);
    expect(await copy.count(), "un texte modifié reste copiable avant vérification").toBe(0);
    expect(await sent.isDisabled(), "« Envoyé » reste actif sur un texte non vérifié").toBe(true);
    await click(lineOf(id).locator('[data-gesture="verify"]'), "Vérifier le texte");
    await until(() => rowOf(id), (item) => item.draftState === "flagged", "vérification");
    await synced(id);
    expect(await issuesOf(id)).toMatch(/Contient un lien/);
    expect(await copy.count()).toBe(0);
    expect(await linkedinCalls(), "la vérification a appelé le modèle").toBe(calls);

    // Et le nombre d'appels de la ligne est dit à l'écran.
    row = await regenerate(id);
    expect(row.draftState).toBe("ready");
    expect(await lineOf(id).innerText()).toContain(`${row.calls} appels au modèle pour cette ligne`);
  }, 180_000);

  it("« Copier et ouvrir » copie le texte exact et ouvre le profil, à 1440 et à 390 px", async () => {
    const id = ids["leaLine"] ?? "";
    for (const size of [DESKTOP, PHONE]) {
      await page().setViewportSize(size);
      await openQueue();
      await synced(id);
      const result = await copyAndOpen(id);
      expect(result.clipboard, `${size.width}px : le presse-papiers diffère du texte affiché`).toBe(result.shown);
      expect(result.shown.endsWith("À bientôt")).toBe(true);
      expect(result.opened, `${size.width}px`).toBe(profile("lea"));
    }
    await page().setViewportSize(DESKTOP);
    expect(linkedinRequests.filter((url) => url === profile("lea"))).toHaveLength(2);
  }, 90_000);

  it("« Envoyé » écrit un seul événement ; la pastille et sa liste bougent ensemble", async () => {
    const id = ids["leaLine"] ?? "";
    const lea = ids["lea"] ?? "";
    const before = await messagesFigure();
    const freshBefore = await listCount("new_contacted");

    await openQueue();
    expect(await lineOf(id).innerText()).toContain("ne l'ajoutez pas une seconde fois au compteur manuel");
    const sent = lineOf(id).locator('[data-gesture="sent"]');
    await sent.scrollIntoViewIfNeeded();
    expect(await reachable(sent)).toBe(true);
    await sent.dblclick();
    await page().locator('[data-queue-feedback="ok"]').waitFor({ state: "visible", timeout: 20_000 });
    expect(await page().locator("[data-queue-feedback]").innerText()).toContain("compteur manuel");

    // Le même geste rejoué par la route : le serveur n'écrit pas deux fois.
    const again = await api("POST", `/api/linkedin/queue/${id}`, { action: "sent" });
    expect((again.data as { message: string }).message).toContain("Déjà marqué");

    const events = await prisma.outreachEvent.findMany({ where: { contactId: lea, type: "message_sent" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.channel).toBe("linkedin_message");
    expect(await prisma.activity.count({ where: { contactId: lea, type: "linkedin" } })).toBe(1);
    const row = await rowOf(id);
    expect(row.state).toBe("sent");
    expect(events[0]?.externalId).toBe(`activity:${row.activityId}`);

    expect(await messagesFigure(), "la pastille et la liste n'ont pas pris +1").toBe(before + 1);
    expect(await listCount("new_contacted"), "premier contact non compté").toBe(freshBefore + 1);
  }, 120_000);

  it("« A répondu » arrête la séquence email : l'étape 2 en attente ne part plus, envoi forcé compris", async () => {
    const lea = ids["lea"] ?? "";
    const send = async () => {
      const response = await api("POST", "/api/departures", { id: ids["departure"], action: "send" });
      return response.data as { ok?: boolean; message?: string };
    };

    // Témoin : avant la réponse, ce départ n'est pas refusé pour cause de réponse.
    const control = await send();
    expect(control.message ?? "").not.toContain("répondu");
    expect((await prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: ids["enrollment"] } })).status).toBe(
      "active",
    );

    await openQueue();
    // Envoyé aujourd'hui : la ligne est dans « Traité aujourd'hui ».
    const awaiting = page().locator(`[data-queue-done] [data-history-line="${ids["leaLine"]}"]`);
    await click(awaiting.locator('[data-gesture="replied"]'), "A répondu");
    const form = awaiting.locator("[data-linkedin-reply-form]");
    await form.waitFor({ state: "visible", timeout: 10_000 });
    // Les quatre catégories du brief, et elles seules.
    expect(
      await form.locator("[data-reply-category]").evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-reply-category")),
      ),
    ).toEqual(["interested", "question", "not_interested", "partner"]);
    await click(form.locator('[data-reply-category="question"]'), "catégorie Question");
    await form.locator("textarea").fill("Merci, vous travaillez avec quel type de boutiques ?");
    await click(form.locator("[data-reply-submit]"), "Consigner la réponse");
    await page().locator('[data-queue-feedback="ok"]').waitFor({ state: "visible", timeout: 20_000 });
    expect(await page().locator("[data-queue-feedback]").innerText()).toContain("1 séquence email arrêtée");

    const enrollment = await prisma.sequenceEnrollment.findUniqueOrThrow({ where: { id: ids["enrollment"] } });
    expect(enrollment.status).not.toBe("active");
    expect(enrollment.stopReason).toContain("répondu");

    // Envoi forcé par l'identifiant du départ : l'arrêt l'a retiré de la file.
    const forced = await send();
    expect(forced.ok).toBe(false);
    expect(forced.message).toContain("retiré de la file");
    expect((await prisma.sequenceDeparture.findUniqueOrThrow({ where: { id: ids["departure"] } })).status).toBe(
      "skipped",
    );

    // Plus dur : le départ **remis en attente à la main**, comme le ferait une
    // file périmée. C'est le prédicat du jalon 106 qui refuse, avec sa cause.
    await prisma.sequenceDeparture.update({ where: { id: ids["departure"] }, data: { status: "pending" } });
    const stale = await send();
    expect(stale.ok).toBe(false);
    expect(stale.message).toContain("Le contact a répondu");
    const departure = await prisma.sequenceDeparture.findUniqueOrThrow({ where: { id: ids["departure"] } });
    expect(departure.status).not.toBe("sent");
    expect(await prisma.emailSend.count({ where: { contactId: lea } })).toBe(0);

    // Une réponse, une seule, rangée comme message LinkedIn avec sa catégorie.
    const replies = await prisma.outreachEvent.findMany({ where: { contactId: lea, type: "reply_received" } });
    expect(replies).toHaveLength(1);
    expect(replies[0]?.channel).toBe("linkedin_message");
    expect(replies[0]?.replyCategory).toBe("question");
    // Et la réponse n'est pas un message envoyé de plus.
    expect(await prisma.outreachEvent.count({ where: { contactId: lea, type: "message_sent" } })).toBe(1);
  }, 120_000);

  it("la fiche porte « Préparer un DM », le tutoiement et « A répondu »", async () => {
    const marc = ids["marc"] ?? "";
    const calls = await linkedinCalls();
    await page().goto(`${BASE_URL}/contacts?fiche=${marc}`, { waitUntil: "domcontentloaded" });
    const box = page().locator("[data-contact-linkedin]");
    await box.waitFor({ state: "visible", timeout: 20_000 });

    await click(box.locator("[data-contact-tutoiement]"), "case tutoiement");
    await until(
      () => prisma.linkedinPref.findUnique({ where: { contactId: marc } }),
      (pref) => pref?.tutoiement === true,
      "tutoiement enregistré",
    );
    expect(await box.locator("[data-contact-prepare-dm]").innerText()).toContain("1 appel");
    await click(box.locator("[data-contact-prepare-dm]"), "Préparer un DM");
    const item = await until(
      () => prisma.linkedinQueueItem.findFirst({ where: { contactId: marc, kind: "dm" } }),
      (row) => row !== null && row.draftState !== "pending",
      "brouillon à la demande",
    );
    expect(item?.slot, "une ligne à la demande ne prend pas une place du plafond").toBeNull();
    expect(item?.reason).toBe("manual");
    expect(item?.draftState).toBe("ready");
    expect(item?.text).toContain("avec toi");
    expect(item?.mustThank, "relation de 40 jours : pas de remerciement imposé").toBe(false);
    expect(await linkedinCalls()).toBe(calls + 1);
    expect(await slotted(), "le plafond du jour a bougé").toBe(3);
    await box.locator("[data-contact-open-queue]").waitFor({ state: "visible", timeout: 20_000 });
    expect(await reachable(box.locator("[data-contact-open-queue]"))).toBe(true);
    expect(await reachable(box.locator("[data-contact-replied]"))).toBe(true);
    ids["marcLine"] = item?.id ?? "";

    // Un texte qui vouvoie une fiche au tutoiement est refusé.
    await openQueue();
    inject("Bonjour Marc,\n\nJe prends un moment pour vous saluer.\n\nÀ bientôt");
    const row = await regenerate(ids["marcLine"]);
    conform();
    expect(row.draftState).toBe("flagged");
    expect(await issuesOf(ids["marcLine"])).toMatch(/Vouvoie alors que la fiche est marquée « tutoiement »/);
  }, 120_000);

  it("au téléphone (390 px) : tout est à portée, « Passer », puis un commentaire de bout en bout", async () => {
    await page().setViewportSize(PHONE);
    await openQueue();

    const overflow = await page().evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "la page défile horizontalement").toBeLessThanOrEqual(0);

    // Chaque geste d'une ligne prête est à portée du pouce, et fait 44 px de haut.
    const nina = lineOf(ids["ninaLine"] ?? "");
    for (const gesture of ["copy-open", "sent", "skip", "regenerate", "replied"]) {
      const control = nina.locator(`[data-gesture="${gesture}"]`);
      await control.scrollIntoViewIfNeeded();
      expect(await reachable(control), `${gesture} hors de portée à 390 px`).toBe(true);
      const box = await control.boundingBox();
      expect(box?.height ?? 0, `${gesture} : cible tactile trop basse`).toBeGreaterThanOrEqual(44);
    }
    for (const hook of ["[data-queue-prepare]", "[data-comment-url]", "[data-comment-text]", "[data-comment-submit]"]) {
      const control = page().locator(hook);
      await control.scrollIntoViewIfNeeded();
      expect(await reachable(control), `${hook} hors de portée à 390 px`).toBe(true);
    }

    // « Passer » : la ligne se ferme, rien n'est écrit au journal.
    await click(nina.locator('[data-gesture="skip"]'), "Passer");
    await until(() => rowOf(ids["ninaLine"] ?? ""), (row) => row.state === "skipped", "ligne passée");
    expect(await prisma.outreachEvent.count({ where: { contactId: ids["nina"] } })).toBe(0);

    /* ----- commentaire ----- */
    const messages = await prisma.outreachEvent.count({ where: { type: "message_sent" } });
    const calls = await linkedinCalls();
    const form = page().locator("[data-linkedin-comment-form]");

    // Sans texte collé : refus, cause nommée, aucun appel.
    await form.locator("[data-comment-url]").fill(POST_URL);
    await click(form.locator("[data-comment-submit]"), "Rédiger (sans texte)");
    const error = form.locator("[data-comment-error]");
    await error.waitFor({ state: "visible", timeout: 10_000 });
    expect(await reachable(error)).toBe(true);
    expect(await error.innerText()).toContain("Collez le texte du post");
    expect(await prisma.linkedinQueueItem.count({ where: { kind: "comment" } })).toBe(0);
    expect(await linkedinCalls()).toBe(calls);

    // Avec le texte, et l'auteur choisi parmi les contacts.
    await form.locator("[data-comment-text]").fill(POST_TEXT);
    const picker = form.locator("[data-contact-picker] input[role='combobox']");
    await picker.scrollIntoViewIfNeeded();
    await picker.fill("Paul");
    const option = form.locator("[data-contact-picker] [role='option']").filter({ hasText: `Paul ${TAG}` }).first();
    await option.waitFor({ state: "visible", timeout: 10_000 });
    await option.click();
    await click(form.locator("[data-comment-submit]"), "Rédiger le commentaire");
    const item = await until(
      () => prisma.linkedinQueueItem.findFirst({ where: { kind: "comment" } }),
      (row) => row !== null && row.draftState !== "pending",
      "commentaire rédigé",
    );
    const id = item?.id ?? "";
    expect(item?.contactId).toBe(ids["paul"]);
    expect(item?.draftState).toBe("ready");
    expect(await linkedinCalls()).toBe(calls + 1);
    await lineOf(id).waitFor({ state: "visible", timeout: 20_000 });
    await synced(id);

    const sentences = (text: string) => text.split(/[.!?…]+(?:\s+|$)/).filter((part) => part.trim() !== "");
    const draft = await lineOf(id).locator("[data-line-text]").inputValue();
    expect(sentences(draft).length).toBeGreaterThanOrEqual(1);
    expect(sentences(draft).length).toBeLessThanOrEqual(3);
    expect(draft).not.toMatch(/https?:|www\.|#/);

    // Injection : quatre phrases, un hashtag, un lien, une formule générique.
    inject("Super post ! Bravo. Merci du partage. On en parle sur https://exemple.test ? #ecommerce");
    const flagged = await regenerate(id);
    conform();
    expect(flagged.draftState).toBe("flagged");
    const issues = await issuesOf(id);
    expect(issues).toMatch(/lien/i);
    expect(issues).toMatch(/hashtag/i);
    expect(issues).toMatch(/phrases/i);
    expect(await lineOf(id).locator('[data-gesture="copy-open"]').count()).toBe(0);
    const ready = await regenerate(id);
    expect(ready.draftState).toBe("ready");

    // « Copier et ouvrir le post », puis « Publié ».
    const result = await copyAndOpen(id);
    expect(result.clipboard).toBe(result.shown);
    expect(result.opened).toBe(POST_URL);
    await click(lineOf(id).locator('[data-gesture="published"]'), "Publié");
    await until(() => rowOf(id), (row) => row.state === "published", "commentaire publié");

    const posted = await prisma.outreachEvent.findMany({ where: { type: "comment_posted" } });
    expect(posted).toHaveLength(1);
    expect(posted[0]?.contactId).toBe(ids["paul"]);
    expect(await prisma.outreachEvent.count({ where: { type: "message_sent" } }), "« Publié » a compté un message").toBe(
      messages,
    );
    expect(await prisma.activity.count({ where: { contactId: ids["paul"] } })).toBe(0);

    // Jamais deux commentaires sur le même post.
    const twice = await api("POST", "/api/linkedin/queue/comment", {
      postUrl: `${POST_URL}?utm_source=share`,
      postText: POST_TEXT,
    });
    expect(twice.status).toBe(409);
    expect(await prisma.linkedinQueueItem.count({ where: { kind: "comment" } })).toBe(1);

    await page().setViewportSize(DESKTOP);
  }, 180_000);

  it("« Publié » n'a pas changé « messages envoyés », et rien n'a été chargé chez LinkedIn", async () => {
    // Un message compté au total : celui de Léa. Le commentaire n'y est pas.
    const mine = await prisma.outreachEvent.findMany({
      where: { contactId: { in: [ids["lea"] ?? "", ids["paul"] ?? "", ids["marc"] ?? "", ids["nina"] ?? ""] } },
      select: { type: true },
    });
    expect(mine.map((event) => event.type).sort()).toEqual(["comment_posted", "message_sent", "reply_received"]);

    // Les seules adresses LinkedIn demandées sont les onglets ouverts par un clic.
    expect([...new Set(linkedinRequests)].sort()).toEqual([profile("lea"), POST_URL].sort());
    // Les refus provoqués exprès par ce test (409 sans plafond, 400 sans texte,
    // 409 sur un second commentaire) laissent leur ligne « Failed to load
    // resource » : ce sont les seules admises.
    const unexpected = (session?.errors ?? []).filter(
      (line) => !/Failed to load resource: the server responded with a status of (400|409)/.test(line),
    );
    expect(unexpected, "erreurs de console").toEqual([]);
  }, 60_000);
});
