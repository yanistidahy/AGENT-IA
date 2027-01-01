import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { prisma } from "../../lib/db";
import { BASE_URL, chromiumPath, reachable, signIn, type Session } from "./browser";

/**
 * **Recette du jalon 121 : le tri des réponses, sur une vraie base, un vrai
 * navigateur et un IMAP de recette.**
 *
 * Serveur lancé avec `ACQUISITION_ENABLED=true`, `SMTP_PASSWORD_E2E_121` et le
 * certificat du substitut IMAP en `NODE_EXTRA_CA_CERTS` ; substitut Anthropic
 * lancé avec `MOCK_TRIAGE` (fichier vide = tri déduit du texte). Les chemins
 * arrivent par l'environnement : `E2E_IMAP_INBOX` (contenu d'INBOX, relu à
 * chaque connexion), `E2E_IMAP_LOG` (sortie du substitut IMAP), `E2E_MOCK_TRIAGE`.
 */
const PASSWORD = process.env.E2E_PASSWORD ?? process.env.WORKSPACE_PASSWORD;
const INBOX = process.env.E2E_IMAP_INBOX ?? "";
const IMAP_LOG = process.env.E2E_IMAP_LOG ?? "";
const FORCED = process.env.E2E_MOCK_TRIAGE ?? "";
const IMAP_PORT = Number(process.env.E2E_IMAP_PORT ?? "9993");
const skip = chromiumPath() === null || PASSWORD === undefined || INBOX === "" || FORCED === "" || IMAP_LOG === "";

const TAG = "E2e121";
const SLUG = "e2e-121";
const BUDGET_AGENT = "e2e-121-budget";
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let browser: Browser | null = null;
let session: Session | null = null;
let budgetBefore = 2000;
const ids: Record<string, string> = {};
const events: Record<string, string> = {};

function id(key: string): string {
  const value = ids[key];
  if (value === undefined) throw new Error(`fiche absente : ${key}`);
  return value;
}

function eventOf(key: string): string {
  const value = events[key];
  if (value === undefined) throw new Error(`réponse absente : ${key}`);
  return value;
}

async function wipe(): Promise<void> {
  await prisma.acquisitionItem.deleteMany({});
  await prisma.acquisitionRun.deleteMany({});
  await prisma.acquisitionReport.deleteMany({});
  await prisma.acquisitionAgent.deleteMany({});
  await prisma.apiUsage.deleteMany({ where: { agentId: { in: ["acquisition-replies", BUDGET_AGENT] } } });
  const contacts = await prisma.contact.findMany({ where: { lastName: TAG }, select: { id: true } });
  const contactIds = contacts.map((contact) => contact.id);
  await prisma.outreachEvent.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.emailReply.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.emailSend.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.task.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.activity.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
  await prisma.mailbox.deleteMany({ where: { slug: SLUG } });
}

interface InboxMessage {
  readonly headers: string;
  readonly body: string;
}
const inbox: InboxMessage[] = [];

/**
 * Une réponse relevée, telle que le jalon 41 la laisse : envoi, réponse,
 * interaction, et l'événement `reply_received` sans catégorie. `body` absent =
 * le message n'est pas (ou plus) dans la boîte.
 */
async function reply(
  key: string,
  firstName: string,
  minutesAgo: number,
  body: string | null,
  options: { category?: string; encoding?: "8bit" | "quoted-printable"; source?: string } = {},
): Promise<void> {
  const box = await prisma.mailbox.findUniqueOrThrow({ where: { slug: SLUG } });
  const contact = await prisma.contact.create({
    data: {
      firstName,
      lastName: TAG,
      email: `${key}@e2e-121.test`,
      lifecycle: "Prospect",
      owner: "Yanis",
      searchText: `${firstName.toLowerCase()} ${TAG.toLowerCase()}`,
      nameKey: `${TAG.toLowerCase()} ${firstName.toLowerCase()}`,
    },
  });
  ids[key] = contact.id;
  const at = new Date(Date.now() - minutesAgo * 60_000);
  const sent = await prisma.emailSend.create({
    data: {
      mailboxId: box.id,
      contactId: contact.id,
      toAddress: contact.email,
      subject: "Votre boutique",
      messageId: `<sent-${key}@e2e-121.test>`,
      sentAt: new Date(at.getTime() - 86_400_000),
    },
  });
  const activity = await prisma.activity.create({
    data: { type: "email", date: at, outcome: "replied", contactId: contact.id, owner: "Yanis", notes: "Réponse détectée." },
  });
  const replyId = `<reply-${key}@e2e-121.test>`;
  await prisma.emailReply.create({
    data: { replyMessageId: replyId, sentMessageId: sent.messageId, emailSendId: sent.id, contactId: contact.id, receivedAt: at, activityId: activity.id },
  });
  const event = await prisma.outreachEvent.create({
    data: {
      contactId: contact.id,
      channel: "email",
      type: "reply_received",
      occurredAt: at,
      owner: "Yanis",
      source: options.source ?? "crm",
      externalId: `activity-reply:${activity.id}`,
      replyCategory: options.category ?? "",
    },
  });
  events[key] = event.id;
  if (body !== null) {
    const encoding = options.encoding ?? "8bit";
    inbox.push({
      headers: `Message-ID: ${replyId}\r\nFrom: ${firstName} <${contact.email}>\r\nSubject: Re: Votre boutique\r\nIn-Reply-To: ${sent.messageId}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: ${encoding}\r\n`,
      body,
    });
  }
}

async function seed(): Promise<void> {
  writeFileSync(FORCED, "");
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { monthlyBudgetCents: true } });
  budgetBefore = settings?.monthlyBudgetCents ?? 2000;
  await prisma.settings.update({ where: { id: "singleton" }, data: { monthlyBudgetCents: 100_000 } });
  await prisma.mailbox.create({
    data: {
      slug: SLUG,
      label: "Recette 121",
      position: 121,
      active: true,
      smtpHost: "127.0.0.1",
      smtpPort: 9025,
      smtpEncryption: "starttls",
      smtpUser: `${SLUG}@aura.test`,
      smtpFrom: `${SLUG}@aura.test`,
      smtpFromName: "Recette 121",
      signName: "Yanis Tidahy",
      signTitle: "Fondateur",
      signPhone: "",
      imapHost: "127.0.0.1",
      imapPort: IMAP_PORT,
      imapEncryption: "tls",
      imapCopyEnabled: false,
    },
  });
  // Du plus récent au plus ancien : c'est l'ordre dans lequel l'agent les prend.
  await reply(
    "nadia",
    "Nadia",
    10,
    "Bonjour,\r\nTr=C3=A8s int=C3=A9ress=C3=A9e, envoyez-moi un tarif.\r\n\r\nLe lun. 4 janv. 2027 =C3=A0 10:02, Yanis <y@aura.test> a =C3=A9crit :\r\n> Notre offre Personal Shoppers vous int=C3=A9resse ?\r\n",
    { encoding: "quoted-printable" },
  );
  await reply("omar", "Omar", 20, "Bonjour,\r\nRevenez vers moi en mars.\r\nOmar\r\n");
  await reply("paul", "Paul", 30, null);
  await reply("lea", "Léa", 40, "Merci de ne plus me contacter.\r\n");
  // Déjà classée à la main, et venue de lemlist : ni l'une ni l'autre n'est à trier.
  await reply("hugo", "Hugo", 5, "Pas intéressé.\r\n", { category: "not_interested" });
  await reply("ines", "Inès", 6, "Oui, appelons-nous.\r\n", { source: "lemlist" });
  writeFileSync(INBOX, JSON.stringify(inbox));
}

function page(): Page {
  if (session === null) throw new Error("session absente");
  return session.page;
}

async function feedback(): Promise<string> {
  const node = page().locator("[data-acquisition-feedback]");
  await node.waitFor({ timeout: 15_000 });
  return (await node.textContent()) ?? "";
}

/** Un geste, puis le message qu'il produit, une fois l'écran relu. */
async function gesture(act: () => Promise<unknown>): Promise<string> {
  const reloaded = page().waitForResponse((response) => response.url().includes("/api/acquisition/state"), { timeout: 30_000 });
  await act();
  await reloaded;
  return feedback();
}

const agent = () => page().locator('[data-agent="replies"]');

async function setCap(value: string): Promise<string> {
  await agent().locator("[data-agent-cap]").fill(value);
  return gesture(() => agent().locator("[data-agent-cap-save]").click());
}

/**
 * Un plafond qui laisse exactement `room` réponses de plus aujourd'hui : le
 * plafond compte **toutes** les lignes du jour, pas celles du passage.
 */
async function capRoom(room: number): Promise<string> {
  const today = await prisma.acquisitionItem.count({ where: { agentSlug: "replies" } });
  return setCap(String(today + room));
}

const runNow = () => gesture(() => agent().locator("[data-agent-run]").click());

async function triageCalls(): Promise<number> {
  return prisma.apiUsage.count({ where: { agentId: "acquisition-replies", purpose: "triage" } });
}

async function categoryOf(key: string): Promise<string> {
  const row = await prisma.outreachEvent.findUniqueOrThrow({ where: { id: eventOf(key) }, select: { replyCategory: true } });
  return row.replyCategory;
}

function row(firstName: string) {
  return page().locator('[data-proposal="replies"]', { hasText: firstName });
}

describe.skipIf(skip)("jalon 121 — le tri des réponses", () => {
  beforeAll(async () => {
    inbox.length = 0;
    await wipe();
    await seed();
    browser = await chromium.launch({ executablePath: chromiumPath() ?? undefined });
    session = await signIn(browser, PASSWORD ?? "");
    await page().setViewportSize(DESKTOP);
    await page().goto(`${BASE_URL}/acquisition`);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await wipe();
    await prisma.settings.update({ where: { id: "singleton" }, data: { monthlyBudgetCents: budgetBefore } });
    writeFileSync(FORCED, "");
    await prisma.$disconnect();
  });

  it("n'est plus « pas encore construit », et ne fait rien sans plafond", async () => {
    await agent().waitFor();
    expect(await page().locator("[data-agents-pending]").textContent()).not.toContain("Tri des réponses");
    expect(await agent().locator("[data-agent-privacy]").textContent()).toContain("lecture seule");
    await gesture(() => agent().locator("[data-agent-toggle]").click());
    expect(await agent().locator("[data-agent-ready]").textContent()).toContain("Aucun plafond");
    expect(await agent().locator("[data-agent-run]").isDisabled()).toBe(true);
    expect(await triageCalls()).toBe(0);
  });

  it("au plafond de 2, lit deux réponses, un appel au modèle chacune, et propose", async () => {
    await setCap("2");
    const message = await runNow();
    expect(message).toContain("2 à valider");
    expect(await triageCalls()).toBe(2);

    const items = await prisma.acquisitionItem.findMany({ where: { agentSlug: "replies" }, orderBy: { createdAt: "asc" } });
    expect(items.map((item) => [item.contactId, item.reason, item.status])).toEqual([
      [id("nadia"), "interested", "proposed"],
      [id("omar"), "not_now", "proposed"],
    ]);
    // L'extrait est la phrase du prospect, décodée, sans notre message cité.
    expect(items[0]?.detail).toBe("Très intéressée, envoyez-moi un tarif.");
    for (const item of items) expect(item.detail).not.toContain("Personal Shoppers");

    await row("Nadia").waitFor();
    expect(await row("Nadia").locator("[data-proposal-quote]").textContent()).toContain("Très intéressée");
    expect(await row("Nadia").locator("[data-proposal-category]").inputValue()).toBe("interested");
    expect(await row("Omar").locator("[data-proposal-category]").inputValue()).toBe("not_now");
  });

  it("a lu la boîte en lecture seule, et seulement ce qu'il cherchait", () => {
    const log = readFileSync(IMAP_LOG, "utf8");
    expect(log).toContain("EXAMINE INBOX");
    expect(log).not.toContain("LECTURE-ÉCRITURE");
    expect(log).toContain("corps lu en PEEK");
  });

  it("classer pose la catégorie par la seule porte, et efface l'extrait", async () => {
    const accepted = await gesture(() => row("Nadia").locator("[data-proposal-accept]").click());
    expect(accepted).toContain("Intéressé");
    expect(await categoryOf("nadia")).toBe("interested");

    // La catégorie se corrige avant de valider.
    await row("Omar").locator("[data-proposal-category]").selectOption("already_equipped");
    await gesture(() => row("Omar").locator("[data-proposal-accept]").click());
    expect(await categoryOf("omar")).toBe("already_equipped");

    const items = await prisma.acquisitionItem.findMany({ where: { agentSlug: "replies" } });
    for (const item of items) expect(item.detail).not.toContain("intéressée");
  });

  it("un message absent de la boîte ne part pas au modèle, et le plafond tient", async () => {
    await setCap("4");
    const message = await runNow();
    expect(message).toContain("1 à valider");
    expect(message).toContain("1 à classer à la main");
    // Paul n'avait rien à montrer : trois appels au total, pas quatre.
    expect(await triageCalls()).toBe(3);
    const paul = await prisma.acquisitionItem.findFirstOrThrow({ where: { contactId: id("paul") } });
    expect(paul.status).toBe("failed");
    expect(paul.detail).toContain("introuvable");
  });

  it("écarter ne classe rien, et rien ne repart au modèle", async () => {
    await row("Léa").waitFor();
    await gesture(() => row("Léa").locator("[data-proposal-dismiss]").click());
    expect(await categoryOf("lea")).toBe("");
    const lea = await prisma.acquisitionItem.findFirstOrThrow({ where: { contactId: id("lea") } });
    expect(lea.detail).toBe("Écartée.");

    await setCap("10");
    expect(await runNow()).toContain("Aucune réponse à classer");
    expect(await triageCalls()).toBe(3);
    // Classée à la main et venue de lemlist : jamais touchées.
    expect(await categoryOf("hugo")).toBe("not_interested");
    expect(await categoryOf("ines")).toBe("");
    expect(await prisma.acquisitionItem.count({ where: { contactId: { in: [id("hugo"), id("ines")] } } })).toBe(0);
  });

  it("un extrait inventé n'est pas montré, une catégorie hors liste est refusée", async () => {
    await reply("zoe", "Zoé", 1, "Pourquoi pas, parlons-en.\r\n");
    await reply("yann", "Yann", 2, "Peut-être.\r\n");
    writeFileSync(INBOX, JSON.stringify(inbox));

    writeFileSync(FORCED, JSON.stringify({ category: "interested", quote: "Je suis ravie de signer" }));
    await capRoom(1);
    await runNow();
    const zoe = await prisma.acquisitionItem.findFirstOrThrow({ where: { contactId: id("zoe") } });
    expect(zoe.status).toBe("proposed");
    expect(zoe.detail).toBe("");
    expect(await row("Zoé").locator("[data-proposal-quote]").count()).toBe(0);

    writeFileSync(FORCED, JSON.stringify({ category: "chaud", quote: "Peut-être." }));
    await capRoom(1);
    await runNow();
    const yann = await prisma.acquisitionItem.findFirstOrThrow({ where: { contactId: id("yann") } });
    expect(yann.status).toBe("failed");
    expect(yann.detail).toContain("illisible");
    expect(await categoryOf("yann")).toBe("");
  });

  it("en mode « Agir », classe seul ; plafond mensuel atteint, rien ne part", async () => {
    writeFileSync(FORCED, "");
    await gesture(() => agent().locator("[data-agent-mode]").selectOption("auto"));
    await reply("maya", "Maya", 1, "Revenez en mars, merci.\r\n");
    await reply("noe", "Noé", 2, "Revenez en avril.\r\n");
    writeFileSync(INBOX, JSON.stringify(inbox));
    await capRoom(1);
    expect(await runNow()).toContain("1 classée");
    expect(await categoryOf("maya")).toBe("not_now");

    const before = await triageCalls();
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    await prisma.apiUsage.create({
      data: { day: `${month}-01`, month, agentId: BUDGET_AGENT, purpose: "draft", model: "claude-sonnet-5", costMicros: 2_000_000 },
    });
    await prisma.settings.update({ where: { id: "singleton" }, data: { monthlyBudgetCents: 1 } });
    await capRoom(1);
    const reads = (readFileSync(IMAP_LOG, "utf8").match(/corps lu en PEEK/g) ?? []).length;
    expect(await runNow()).toContain("Plafond mensuel atteint");
    // Rien ne part au modèle, et la boîte n'est même pas lue.
    expect((readFileSync(IMAP_LOG, "utf8").match(/corps lu en PEEK/g) ?? []).length).toBe(reads);
    expect(await triageCalls()).toBe(before);
    expect(await categoryOf("noe")).toBe("");
    const run = await prisma.acquisitionRun.findFirstOrThrow({ where: { agentSlug: "replies" }, orderBy: { startedAt: "desc" } });
    expect(run.outcome).toBe("skipped");
    await prisma.settings.update({ where: { id: "singleton" }, data: { monthlyBudgetCents: 100_000 } });
  });

  it("tient dans la main à 390 px", async () => {
    await gesture(() => agent().locator("[data-agent-mode]").selectOption("propose"));
    await reply("rose", "Rose", 1, "Très intéressée aussi.\r\n");
    writeFileSync(INBOX, JSON.stringify(inbox));
    await capRoom(2);
    await runNow();
    await page().setViewportSize(PHONE);
    const rose = row("Rose");
    await rose.waitFor();
    for (const selector of ["[data-proposal-category]", "[data-proposal-accept]", "[data-proposal-dismiss]"]) {
      const target = rose.locator(selector);
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      expect(box?.height ?? 0, selector).toBeGreaterThanOrEqual(44);
      expect(box === null ? 0 : box.x + box.width, selector).toBeLessThanOrEqual(PHONE.width);
      expect(await reachable(target), selector).toBe(true);
    }
    await page().screenshot({ path: `${process.env.E2E_SHOTS ?? "/tmp"}/acquisition-replies-390.png`, fullPage: true });
    await page().setViewportSize(DESKTOP);
    await page().screenshot({ path: `${process.env.E2E_SHOTS ?? "/tmp"}/acquisition-replies-1440.png`, fullPage: true });
  });
});
