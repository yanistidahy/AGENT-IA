import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { prisma } from "../../lib/db";
import { DO_NOT_CONTACT } from "../../lib/domain/lost";
import { BASE_URL, chromiumPath, reachable, signIn, type Session } from "./browser";

/**
 * **Recette du jalon 120 : la machine d'acquisition, sur une vraie base et un
 * vrai navigateur.**
 *
 * Serveur lancé avec `ACQUISITION_ENABLED=true`. Les fiches portent le nom
 * `E2e120` et la campagne relit la sélection `q=e2e120` : la recette ne voit
 * qu'elles, et les efface en partant.
 */
const PASSWORD = process.env.E2E_PASSWORD ?? process.env.WORKSPACE_PASSWORD;
const CRON_SECRET = process.env.E2E_CRON_SECRET ?? "";
const skip = chromiumPath() === null || PASSWORD === undefined || CRON_SECRET === "";

const TAG = "E2e120";
const SLUG = "e2e-120";
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let browser: Browser | null = null;
let session: Session | null = null;
const ids: Record<string, string> = {};

function id(key: string): string {
  const value = ids[key];
  if (value === undefined) throw new Error(`fiche absente : ${key}`);
  return value;
}

async function wipe(): Promise<void> {
  await prisma.acquisitionItem.deleteMany({});
  await prisma.acquisitionRun.deleteMany({});
  await prisma.acquisitionReport.deleteMany({});
  await prisma.acquisitionAgent.deleteMany({});
  const campaign = { name: { startsWith: TAG } };
  await prisma.sequenceDeparture.deleteMany({ where: { enrollment: { sequence: { campaign } } } });
  await prisma.sequenceEnrollment.deleteMany({ where: { sequence: { campaign } } });
  await prisma.emailSequenceStep.deleteMany({ where: { sequence: { campaign } } });
  await prisma.emailSequence.deleteMany({ where: { campaign } });
  await prisma.campaign.deleteMany({ where: campaign });
  await prisma.mailbox.deleteMany({ where: { slug: SLUG } });
  const contacts = await prisma.contact.findMany({ where: { lastName: TAG }, select: { id: true } });
  const contactIds = contacts.map((contact) => contact.id);
  await prisma.emailReply.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.task.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.activity.deleteMany({ where: { contactId: { in: contactIds } } });
  await prisma.contact.deleteMany({ where: { id: { in: contactIds } } });
}

async function person(
  key: string,
  firstName: string,
  extra: { email?: string; phone?: string; lifecycle?: string; lostReason?: string } = {},
): Promise<void> {
  const contact = await prisma.contact.create({
    data: {
      firstName,
      lastName: TAG,
      email: extra.email ?? `${key}@e2e-120.test`,
      phone: extra.phone ?? "",
      lifecycle: extra.lifecycle ?? "Prospect",
      lostReason: extra.lostReason ?? "",
      owner: "Yanis",
      searchText: `${firstName.toLowerCase()} ${TAG.toLowerCase()}`,
      nameKey: `${TAG.toLowerCase()} ${firstName.toLowerCase()}`,
    },
  });
  ids[key] = contact.id;
}

async function hot(key: string): Promise<void> {
  await prisma.emailReply.create({
    data: {
      replyMessageId: `<reply-${key}@e2e-120.test>`,
      sentMessageId: `<sent-${key}@e2e-120.test>`,
      contactId: id(key),
      receivedAt: new Date(Date.now() - 86_400_000),
    },
  });
}

async function seed(): Promise<void> {
  await person("ana", "Ana", { phone: "06 00 00 01 20" });
  await person("ben", "Ben");
  await person("cleo", "Cléo", { lostReason: DO_NOT_CONTACT });
  await person("dan", "Dan", { email: "" });
  await person("eve", "Ève");
  await person("fay", "Fay", { phone: "06 00 00 02 20" });
  await person("gus", "Gus", { lifecycle: "Perdu" });
  await person("hal", "Hal");
  await hot("ana");
  await hot("fay");
  // Fay a déjà un appel ouvert : l'agent ne le double pas.
  await prisma.task.create({
    data: { title: "Appeler Fay", due: new Date(), owner: "Yanis", kind: "appel", contactId: id("fay") },
  });

  const box = await prisma.mailbox.create({
    data: {
      slug: SLUG,
      label: "Recette 120",
      position: 120,
      active: true,
      smtpHost: "127.0.0.1",
      smtpPort: 9025,
      smtpEncryption: "starttls",
      smtpUser: `${SLUG}@aura.test`,
      smtpFrom: `${SLUG}@aura.test`,
      smtpFromName: "Recette 120",
      signName: "Yanis Tidahy",
      signTitle: "Fondateur",
      signPhone: "",
      imapHost: "",
      imapCopyEnabled: false,
    },
  });
  const campaign = await prisma.campaign.create({
    data: { name: `${TAG} campagne`, mailboxId: box.id, mode: "manual", selection: "q=e2e120" },
  });
  ids["campaign"] = campaign.id;
  const sequence = await prisma.emailSequence.create({
    data: {
      name: `${TAG} campagne`,
      campaignId: campaign.id,
      active: true,
      autoMode: false,
      steps: {
        create: [{ position: 1, delayDays: 0, brief: "", mode: "manual", subject: "Bonjour", body: "Bonjour,\n\nMessage.\n" }],
      },
    },
  });
  // Ève est déjà inscrite : l'agent ne la repropose pas.
  await prisma.sequenceEnrollment.create({ data: { sequenceId: sequence.id, contactId: id("eve") } });
  const spare = await prisma.campaign.create({
    data: { name: `${TAG} jetable`, mailboxId: box.id, mode: "manual", selection: "q=e2e120" },
  });
  await prisma.emailSequence.create({ data: { name: `${TAG} jetable`, campaignId: spare.id, active: true } });
  ids["spare"] = spare.id;
}

function page(): Page {
  if (session === null) throw new Error("session absente");
  return session.page;
}

async function card(slug: string) {
  return page().locator(`[data-agent="${slug}"]`);
}

async function feedback(): Promise<string> {
  const node = page().locator("[data-acquisition-feedback]");
  await node.waitFor({ timeout: 15_000 });
  return (await node.textContent()) ?? "";
}

/**
 * Un geste, puis le message qu'il produit. On attend **la relecture de
 * l'écran** qui suit chaque geste, pas un changement de texte : deux
 * « enregistré. » de suite sont le même texte.
 */
async function gesture(act: () => Promise<unknown>): Promise<string> {
  const reloaded = page().waitForResponse((response) => response.url().includes("/api/acquisition/state"), {
    timeout: 30_000,
  });
  await act();
  await reloaded;
  return feedback();
}

async function setCap(slug: string, value: string): Promise<string> {
  const agent = await card(slug);
  await agent.locator("[data-agent-cap]").fill(value);
  return gesture(() => agent.locator("[data-agent-cap-save]").click());
}

async function runNow(slug: string): Promise<string> {
  return gesture(async () => (await card(slug)).locator("[data-agent-run]").click());
}

async function toggle(slug: string): Promise<string> {
  return gesture(async () => (await card(slug)).locator("[data-agent-toggle]").click());
}

async function proposed(slug: string): Promise<string[]> {
  const rows = await prisma.acquisitionItem.findMany({
    where: { agentSlug: slug, status: "proposed" },
    include: { contact: { select: { firstName: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.contact.firstName);
}

describe.skipIf(skip)("jalon 120 — la machine d'acquisition", () => {
  beforeAll(async () => {
    await wipe();
    await seed();
    browser = await chromium.launch({ executablePath: chromiumPath() ?? undefined });
    session = await signIn(browser, PASSWORD ?? "");
    await page().setViewportSize(DESKTOP);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await wipe();
    await prisma.$disconnect();
  });

  it("l'écran s'ouvre depuis la navigation, tout éteint, sans rien produire", async () => {
    await page().goto(`${BASE_URL}/`);
    await page().locator('a[href="/acquisition"]').first().click();
    await page().waitForURL(/\/acquisition$/);
    for (const slug of ["enroll", "replies", "calls", "report"]) {
      expect(await (await card(slug)).locator("[data-agent-toggle]").textContent()).toBe("Éteint");
    }
    expect(await page().locator("[data-proposals-empty]").count()).toBe(1);
    // Sourcing et enrichissement : le tri des réponses est construit au jalon 121.
    expect(await page().locator("[data-agents-pending] li").count()).toBe(2);
    expect(await prisma.acquisitionRun.count()).toBe(0);
  });

  it("allumé sans plafond, l'agent d'inscription refuse de tourner et dit pourquoi", async () => {
    await toggle("enroll");
    const agent = await card("enroll");
    await gesture(() => agent.locator("[data-agent-campaign]").selectOption(id("campaign")));
    expect(await agent.locator("[data-agent-ready]").textContent()).toContain("Aucun plafond");
    expect(await agent.locator("[data-agent-run]").isDisabled()).toBe(true);
  });

  it("propose dans la limite du plafond, et seulement les fiches inscriptibles", async () => {
    await setCap("enroll", "2");
    expect(await runNow("enroll")).toContain("2 à valider");
    expect(await proposed("enroll")).toHaveLength(2);
    expect(await runNow("enroll")).toContain("Plafond du jour déjà atteint");

    await setCap("enroll", "10");
    expect(await runNow("enroll")).toContain("2 à valider");
    const names = (await proposed("enroll")).sort();
    // Cléo s'oppose, Dan n'a pas d'adresse, Ève est déjà inscrite, Gus est Perdu.
    expect(names).toEqual(["Ana", "Ben", "Fay", "Hal"]);
    expect(await page().locator('[data-proposal="enroll"]').count()).toBe(4);
  });

  it("« Inscrire » inscrit par la porte des campagnes ; « Écarter » ne revient plus", async () => {
    const ana = page().locator('[data-proposal="enroll"]', { hasText: "Ana" });
    expect(await gesture(() => ana.locator("[data-proposal-accept]").click())).toContain("Inscrit");
    const enrollment = await prisma.sequenceEnrollment.findFirst({ where: { contactId: id("ana") } });
    expect(enrollment?.status).toBe("active");

    const ben = page().locator('[data-proposal="enroll"]', { hasText: "Ben" });
    expect(await gesture(() => ben.locator("[data-proposal-dismiss]").click())).toContain("Écartée");
    expect(await runNow("enroll")).toContain("Personne de nouveau");
    expect(await prisma.sequenceEnrollment.count({ where: { contactId: id("ben") } })).toBe(0);
  });

  it("la liste d'appels prend les prospects chauds joignables, sans doubler un appel ouvert", async () => {
    await toggle("calls");
    await setCap("calls", "5");
    expect(await runNow("calls")).toContain("1 appels à valider");
    expect(await proposed("calls")).toEqual(["Ana"]);

    const ana = page().locator('[data-proposal="calls"]', { hasText: "Ana" });
    expect(await ana.locator('a[href^="tel:"]').textContent()).toBe("06 00 00 01 20");
    expect(await gesture(() => ana.locator("[data-proposal-accept]").click())).toContain("Tâche d'appel créée");
    const task = await prisma.task.findFirst({ where: { contactId: id("ana"), kind: "appel" } });
    expect(task?.autoKey).toMatch(/^acq-call:/);
    expect(task?.title).toContain("Ana");
    expect(await runNow("calls")).toContain("Aucun prospect chaud à appeler de nouveau");

    await page().goto(`${BASE_URL}/taches?onglet=appels`);
    await page().getByText(task?.title ?? "—").first().waitFor({ timeout: 10_000 });
    await page().goto(`${BASE_URL}/acquisition`);
  });

  it("le rapport fige les chiffres du Pilotage, une seule fois par jour", async () => {
    await toggle("report");
    expect(await runNow("report")).toContain("Rapport du");
    const report = await prisma.acquisitionReport.findFirst();
    expect(report?.body).toMatch(/^Journée du /);
    for (const label of ["Messages envoyés", "Réponses", "Démos qualifiées"]) expect(report?.body).toContain(`${label} : `);
    expect(await page().locator("[data-report] pre").textContent()).toContain("Journée du");
    expect(await runNow("report")).toContain("déjà rapportée");
  });

  it("le passage du matin ne repasse pas deux fois le même jour", async () => {
    const call = async () => {
      const response = await fetch(`${BASE_URL}/api/cron/daily`, {
        method: "POST",
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { acquisition: { slug: string; outcome: string }[] | null };
      return body.acquisition ?? [];
    };
    // Le tri des réponses (jalon 121) passe aussi, mais il reste éteint dans
    // cette recette : il répond « pas prêt » sans rien lire.
    const lit = (runs: { slug: string; outcome: string }[]) => runs.filter((run) => run.slug !== "replies");
    const all = await call();
    expect(all.map((run) => run.slug)).toEqual(["report", "enroll", "replies", "calls"]);
    expect(all.find((run) => run.slug === "replies")?.outcome).toBe("not_ready");
    const first = lit(all);
    const weekend = first.every((run) => run.outcome === "not_ready");
    if (!weekend) {
      for (const run of first) expect(["ok", "empty"]).toContain(run.outcome);
      const second = lit(await call());
      for (const run of second) expect(run.outcome).toBe("already");
    }
    expect(await prisma.emailSend.count({ where: { contact: { lastName: TAG } } })).toBe(0);
  }, 240_000);

  it("trois échecs de suite éteignent l'agent, et la carte le dit", async () => {
    await page().reload();
    await gesture(async () => (await card("enroll")).locator("[data-agent-campaign]").selectOption(id("spare")));
    await prisma.emailSequence.deleteMany({ where: { campaignId: id("spare") } });
    await prisma.campaign.delete({ where: { id: id("spare") } });
    for (let attempt = 0; attempt < 3; attempt += 1) await runNow("enroll");
    const agent = await card("enroll");
    await agent.locator("[data-agent-stopped]").waitFor({ timeout: 10_000 });
    expect(await agent.locator("[data-agent-stopped]").textContent()).toContain("3 échecs de suite");
    expect(await agent.locator("[data-agent-toggle]").textContent()).toBe("Éteint");

    await toggle("enroll");
    expect(await (await card("enroll")).locator("[data-agent-stopped]").count()).toBe(0);
  });

  it("au téléphone : tout se touche du pouce, rien ne déborde", async () => {
    await page().setViewportSize(PHONE);
    try {
      await page().reload();
      await page().locator("[data-acquisition]").waitFor();
      const overflow = await page().evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const buttons = page().locator("[data-acquisition] button");
      const count = await buttons.count();
      expect(count).toBeGreaterThan(5);
      for (let index = 0; index < count; index += 1) {
        const box = await buttons.nth(index).boundingBox();
        expect(box?.height ?? 0, `bouton ${index}`).toBeGreaterThanOrEqual(44);
      }
      const run = page().locator('[data-agent="calls"] [data-agent-run]');
      await run.scrollIntoViewIfNeeded();
      expect(await reachable(run)).toBe(true);
    } finally {
      await page().setViewportSize(DESKTOP);
    }
  });
});
