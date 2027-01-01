import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { NAV_GROUPS, navGroups } from "@/lib/navigation";

/**
 * **Les garde-fous de la machine d'acquisition (jalon 120), vérifiés sur la source.**
 *
 * Ce qu'un test de comportement ne verrait pas : qu'un jour, un agent importe
 * de quoi envoyer un mail, inscrive par une autre porte que `enrollSelection`,
 * recompte un chiffre du Pilotage, ou qu'une route oublie l'interrupteur — et,
 * depuis le jalon 121, que la lecture des réponses sorte de son périmètre.
 */
const ROOT = path.join(__dirname, "..");

function strip(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function sourceOf(relative: string): string {
  return strip(readFileSync(path.join(ROOT, relative), "utf8"));
}

function filesIn(relative: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, relative), { withFileTypes: true })) {
    const next = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(next));
    else if (/\.tsx?$/.test(entry.name)) out.push(next);
  }
  return out;
}

const SERVICES = filesIn("lib/api/acquisition");
const ROUTES = filesIn("app/api/acquisition");
const MODULE = [...SERVICES, ...ROUTES, ...filesIn("components/acquisition"), "lib/domain/acquisition.ts"];

describe("la machine d'acquisition", () => {
  it("couvre bien ses fichiers", () => {
    expect(SERVICES.length).toBeGreaterThanOrEqual(10);
    expect(ROUTES.length).toBeGreaterThanOrEqual(4);
  });

  it("n'envoie rien, et n'appelle le modèle que depuis le tri des réponses", () => {
    for (const file of MODULE) {
      const source = sourceOf(file);
      for (const forbidden of ["nodemailer", "email-send", "sendEmailToContact", "emailSend.", "@anthropic-ai", "messages.create"]) {
        expect(source, `${file} : ${forbidden}`).not.toContain(forbidden);
      }
      expect(source, `${file} : aucune page LinkedIn`).not.toMatch(/linkedin\.com/i);
      if (file !== "lib/api/acquisition/reply-source.ts") expect(source, `${file} : imapflow`).not.toContain("imapflow");
      if (file !== "lib/api/acquisition/replies.ts") expect(source, `${file} : triageReply`).not.toContain("triageReply(");
    }
  });

  /*
    Jalon 121 : le tri des réponses est le seul lecteur de corps du CRM. Ce qui
    suit fixe ce qu'il s'est engagé à ne pas faire.
  */
  it("lit le corps en lecture seule, borné, sans rien journaliser", () => {
    const reader = sourceOf("lib/api/acquisition/reply-source.ts");
    for (const needed of ["readOnly: true", "logger: false", "maxLength: REPLY_SOURCE_MAX_BYTES"]) {
      expect(reader, needed).toContain(needed);
    }
    for (const forbidden of ["console.", "messageFlagsAdd", "messageFlagsSet", "messageDelete", "messageMove", "append(", "writeFile"]) {
      expect(reader, `reply-source.ts : ${forbidden}`).not.toContain(forbidden);
    }
    for (const file of ["lib/api/acquisition/replies.ts", "lib/agents/reply-triage.ts"]) {
      expect(sourceOf(file), `${file} : un corps ne se journalise pas`).not.toContain("console.");
    }
  });

  it("ne garde qu'un extrait vérifié, et ne classe que par setReplyCategory", () => {
    const replies = sourceOf("lib/api/acquisition/replies.ts");
    expect(replies).toContain("verifiedQuote(");
    expect(replies).toContain("setReplyCategory(");
    expect(replies).not.toMatch(/outreachEvent\.(update|updateMany|upsert|create)/);
  });

  it("laisse le relevé de la boîte aux seuls en-têtes", () => {
    const inbox = sourceOf("lib/api/inbox.ts");
    expect(inbox).toContain("headers: [...WANTED_HEADERS]");
    expect(inbox).not.toMatch(/source:\s*(true|\{)/);
    expect(inbox).not.toContain("bodyParts");
  });

  it("passe son appel par le socle commun : plafond avant, coût après", () => {
    const call = sourceOf("lib/agents/reply-triage.ts");
    for (const needed of ["budgetRefusal(", "requestFor(\"triage\"", "recordUsage("]) expect(call, needed).toContain(needed);
  });

  it("n'inscrit que par enrollSelection", () => {
    for (const file of MODULE) {
      expect(sourceOf(file), `${file} : inscription par une autre porte`).not.toMatch(/sequenceEnrollment\.(create|update|upsert)/);
    }
    expect(sourceOf("lib/api/acquisition/enroll.ts")).toContain("enrollSelection(");
  });

  it("ne lit une sélection qu'avec les fonctions de /contacts", () => {
    expect(sourceOf("lib/api/acquisition/enroll.ts")).toContain("resolveSelectionIds(");
  });

  it("demande ses chiffres au Pilotage, et ne les recompte pas", () => {
    const report = sourceOf("lib/api/acquisition/report.ts");
    expect(report).toContain("pilotageView(");
    expect(report).toContain(".metric(");
    for (const forbidden of ["readEventRows", "outreachEvent", "slice(", "applyFilters", "messagesSent", "replies("]) {
      expect(report, `report.ts : ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("prend ses prospects chauds à la seule définition", () => {
    expect(sourceOf("lib/api/acquisition/calls.ts")).toContain("readHotProspects(");
  });

  it("fait passer chaque route par l'interrupteur, en première ligne", () => {
    for (const file of ROUTES) {
      const source = sourceOf(file);
      const handlers = source.match(/export async function (GET|POST|PATCH|PUT|DELETE)\([^)]*\)[^{]*\{\s*[^\n]*/g) ?? [];
      expect(handlers.length, `${file} : aucun gestionnaire trouvé`).toBeGreaterThan(0);
      for (const handler of handlers) {
        expect(handler, `${file} : l'interrupteur d'abord`).toMatch(/const off = acquisitionOff\(\);$/);
      }
    }
  });

  it("l'écran n'existe pas interrupteur coupé", () => {
    const page = sourceOf("app/(crm)/acquisition/page.tsx");
    expect(page).toMatch(/if \(!acquisitionEnabled\(\)\) notFound\(\);/);
  });

  it("passe dans le cron du matin derrière son drapeau, avant la composition des départs", () => {
    const cron = sourceOf("app/api/cron/daily/route.ts");
    const agents = cron.indexOf("runMorningAgents(");
    expect(cron).toMatch(/if \(acquisitionEnabled\(\)\) \{\s*try \{\s*acquisition = await runMorningAgents\(\)/);
    expect(agents).toBeGreaterThan(-1);
    expect(agents).toBeLessThan(cron.indexOf("composeDepartures()"));
  });

  it("n'apparaît dans la navigation qu'allumée", () => {
    const hrefs = (groups: ReturnType<typeof navGroups>) => groups.flatMap((group) => group.entries.map((entry) => entry.href));
    expect(hrefs(NAV_GROUPS)).not.toContain("/acquisition");
    expect(hrefs(navGroups({ linkedin: true }))).not.toContain("/acquisition");
    expect(hrefs(navGroups({ linkedin: false, acquisition: true }))).toContain("/acquisition");
    expect(hrefs(navGroups({ linkedin: true, acquisition: true }))).toContain("/linkedin");
  });
});
