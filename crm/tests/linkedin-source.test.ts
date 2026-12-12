import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { PUBLIC_PATHS } from "@/lib/auth/config";
import { NAV_GROUPS, navGroups, shippedEntries } from "@/lib/navigation";
import { NOT_BACKED_UP } from "@/lib/domain/backup-coverage";
import { hasDash } from "@/lib/domain/em-dash";

/**
 * **Les garanties du copilote LinkedIn (jalon 118), lues dans le code.**
 *
 * Ce que ces gardes protègent se casse sans bruit : une route ajoutée sans son
 * interrupteur répond 200 au lieu de 404, un `fetch` vers linkedin.com passe
 * tous les tests fonctionnels, et un second écrivain du journal double un
 * chiffre du Pilotage sans qu'aucun écran ne s'en plaigne.
 */

const ROOT = path.join(__dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");

function walk(dir: string): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === ".next" || entry === "__tests__") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith(".ts") || full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const SOURCES = ["lib", "app", "components", "scripts"].flatMap((dir) => walk(path.join(ROOT, dir)));
const ROUTES = walk(path.join(ROOT, "app/api/linkedin")).filter((file) => file.endsWith("route.ts"));
/** Sans les commentaires : une garde ne doit pas buter sur une phrase qui explique la règle. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const queue = code(read("lib/api/linkedin-queue.ts"));
const agent = read("lib/agents/linkedin-draft.ts");

/** Le corps d'une fonction exportée, de son nom à son accolade fermante de premier niveau. */
function bodyOf(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}(`);
  if (start === -1) return "";
  const end = source.indexOf("\n}\n", start);
  return source.slice(start, end === -1 ? undefined : end + 2);
}

/* -------------------------------------------------------- l'interrupteur --- */

describe("interrupteur coupé : aucun écran, routes en 404", () => {
  it("l'interrupteur n'est lu qu'à un endroit, et vaut exactement « true »", () => {
    const readers = SOURCES.filter((file) => code(readFileSync(file, "utf8")).includes("LINKEDIN_COPILOT_ENABLED"));
    expect(readers.map(rel)).toEqual(["lib/api/linkedin-flag.ts"]);
    const flag = code(read("lib/api/linkedin-flag.ts"));
    expect(flag).toContain('LINKEDIN_FLAG = "LINKEDIN_COPILOT_ENABLED"');
    expect(flag).toContain('process.env[LINKEDIN_FLAG] === "true"');
  });

  it("il existe des routes à garder", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(9);
  });

  it("chaque gestionnaire de /api/linkedin commence par l'interrupteur", () => {
    const offenders: string[] = [];
    for (const file of ROUTES) {
      const source = readFileSync(file, "utf8");
      const handlers = [...source.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)\s*\{\n([^\n]*)\n([^\n]*)\n/g)];
      if (handlers.length === 0) offenders.push(`${rel(file)} : aucun gestionnaire reconnu`);
      for (const handler of handlers) {
        const first = (handler[2] ?? "").trim();
        const second = (handler[3] ?? "").trim();
        if (first !== "const off = linkedinOff();" || second !== "if (off !== null) return off;") {
          offenders.push(`${rel(file)} : ${handler[1]}`);
        }
      }
      const declared = (source.match(/export async function (GET|POST|PUT|PATCH|DELETE)\(/g) ?? []).length;
      if (declared !== handlers.length) offenders.push(`${rel(file)} : gestionnaire de forme inattendue`);
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("l'interrupteur répond 404, pas 403 : la route n'existe pas", () => {
    expect(read("lib/api/linkedin-route.ts")).toMatch(/linkedinEnabled\(\) \? null : notFound\(/);
  });

  it("la page rend 404 avant toute lecture", () => {
    const page = read("app/(crm)/linkedin/page.tsx");
    const guard = page.indexOf("if (!linkedinEnabled()) notFound();");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(page.indexOf("readQueue()"));
  });

  it("aucune route LinkedIn n'est publique", () => {
    expect(PUBLIC_PATHS.filter((entry) => entry.includes("linkedin"))).toEqual([]);
  });

  it("la navigation ne montre l'entrée que si l'interrupteur est mis", () => {
    const hrefs = (groups: typeof NAV_GROUPS) => groups.flatMap((group) => group.entries.map((entry) => entry.href));
    expect(hrefs(NAV_GROUPS)).not.toContain("/linkedin");
    expect(hrefs(navGroups({ linkedin: false }))).not.toContain("/linkedin");
    expect(hrefs(navGroups({ linkedin: true }))).toContain("/linkedin");
    // Les cartes de l'accueil restent celles d'avant : l'écran n'y entre pas.
    expect(shippedEntries().map((entry) => entry.href)).not.toContain("/linkedin");
  });

  it("le navigateur ne sonde jamais l'interrupteur : seuls les composants LinkedIn appellent ces routes", () => {
    const callers = SOURCES.filter((file) => rel(file).startsWith("components/"))
      .filter((file) => readFileSync(file, "utf8").includes("/api/linkedin"))
      .map(rel)
      .filter(
        (file) =>
          !file.startsWith("components/linkedin/") &&
          file !== "components/settings/linkedin-panel.tsx" &&
          file !== "components/settings/linkedin-account.tsx",
      );
    expect(callers).toEqual([]);
    // Et ces composants ne se montent que derrière une propriété venue du serveur.
    expect(read("components/contacts/contact-drawer.tsx")).toMatch(/\{linkedin && \(\s*<ContactLinkedinBox/);
    expect(read("components/settings/settings-view.tsx")).toContain("linkedin !== undefined && linkedin !== null");
    expect(read("app/(crm)/reglages/page.tsx")).toContain("linkedinEnabled() ? await readLinkedinSettings() : null");
  });
});

/* ---------------------------------------------- rien ne touche LinkedIn ---- */

describe("le CRM ne lit aucune page LinkedIn et n'y écrit rien", () => {
  const FEATURE = SOURCES.filter((file) => {
    const name = rel(file);
    return (
      name.startsWith("lib/api/linkedin-") ||
      name.startsWith("lib/domain/linkedin-") ||
      name === "lib/agents/linkedin-draft.ts" ||
      name.startsWith("app/api/linkedin/") ||
      name.startsWith("app/(crm)/linkedin/")
    );
  });

  it("un seul module du copilote émet des requêtes HTTP : le client de l'API officielle", () => {
    expect(FEATURE.length).toBeGreaterThan(10);
    const guilty = FEATURE.filter((file) => /\bfetch\(|\baxios\b|node:https?|undici/.test(readFileSync(file, "utf8")));
    expect(guilty.map(rel)).toEqual(["lib/api/linkedin-http.ts"]);
  });

  it("nulle part un appel réseau ne vise linkedin.com", () => {
    const guilty = SOURCES.filter((file) =>
      /fetch\([^)\n]*linkedin\.com|goto\([^)\n]*linkedin\.com/.test(readFileSync(file, "utf8")),
    );
    expect(guilty.map(rel)).toEqual([]);
  });

  it("aucun automate de navigateur, aucun cookie de session LinkedIn", () => {
    const guilty = SOURCES.filter((file) => !rel(file).startsWith("scripts/")).filter((file) =>
      /playwright|puppeteer|li_at|JSESSIONID/.test(readFileSync(file, "utf8")),
    );
    expect(guilty.map(rel)).toEqual([]);
  });

  it("« Copier et ouvrir » est un lien suivi par l'utilisateur, pas une ouverture par le code", () => {
    const gestures = code(read("components/linkedin/line-gestures.tsx"));
    expect(gestures).toContain('target="_blank"');
    expect(gestures).toContain('rel="noopener noreferrer"');
    expect(gestures).not.toContain("window.open");
    // Le lien n'existe que pour un brouillon prêt dont le texte affiché est celui enregistré.
    expect(gestures).toContain('const ready = line.draftState === "ready" && !dirty;');
  });

  it("le client n'appelle que trois chemins, et jamais celui d'un post ni d'un message", () => {
    const client = code(read("lib/api/linkedin-http.ts"));
    const paths = [...client.matchAll(/`\$\{(?:oauthBase|apiBase)\(\)\}([^`]*)`/g)].map((match) => match[1]);
    expect(paths).toEqual(["/oauth/v2/accessToken", "/v2/userinfo", "/rest/socialActions/${encodeURIComponent(input.postUrn)}/comments"]);
    for (const file of FEATURE) {
      const source = code(readFileSync(file, "utf8"));
      expect(source, rel(file)).not.toMatch(
        /ugcPosts|messaging|r_member_social|\/(?:rest|v2)\/(?:posts|shares|assets|messages|conversations|feed|connections|followers)\b/,
      );
    }
    // Aucune autre partie du copilote ne connaît l'hôte de l'API.
    const hosts = FEATURE.filter((file) => /api\.linkedin\.com|socialActions/.test(code(readFileSync(file, "utf8")))).map(rel);
    expect(hosts).toEqual(["lib/api/linkedin-http.ts"]);
  });

  it("seule la publication d'un commentaire appelle l'API, et elle réclame la ligne avant l'appel", () => {
    const callers = FEATURE.filter((file) => /\bpostComment\(/.test(code(readFileSync(file, "utf8")))).map(rel);
    expect(callers.sort()).toEqual(["lib/api/linkedin-http.ts", "lib/api/linkedin-publish.ts"]);
    const publish = code(read("lib/api/linkedin-publish.ts"));
    expect(publish).toContain('if (row.kind !== "comment")');
    const claim = publish.indexOf('data: { state: "posting"');
    expect(claim).toBeGreaterThan(-1);
    expect(publish.slice(publish.lastIndexOf("updateMany", claim), claim)).toContain('state: "open"');
    expect(claim).toBeLessThan(publish.indexOf("postComment("));
    // Une ligne incertaine n'est jamais réclamée de nouveau : aucun chemin ne la renvoie.
    expect(publish).not.toMatch(/state: \{ in: \[[^\]]*"uncertain"/);
  });

  it("une erreur d'autorisation ou de limite arrête tout, et l'arrêt bloque l'appel suivant", () => {
    const domain = code(read("lib/domain/linkedin-oauth.ts"));
    for (const [status, reason] of [["401", "unauthorized"], ["403", "forbidden"], ["429", "rate_limited"]]) {
      expect(domain).toMatch(new RegExp(`status === ${status}\\)[\\s\\S]{0,80}halt: "${reason}"`));
    }
    expect(code(read("lib/api/linkedin-account.ts"))).toMatch(/else if \(halt !== null\) blocked =/);
  });

  it("le jeton ne s'ouvre qu'à un endroit, et aucune lecture d'état ne le sélectionne", () => {
    const openers = SOURCES.filter((file) => /\bopenToken\(/.test(code(readFileSync(file, "utf8")))).map(rel);
    expect(openers.sort()).toEqual(["lib/api/linkedin-account.ts", "lib/api/linkedin-secret.ts"]);
    const sealed = SOURCES.filter((file) => /tokenSealed/.test(code(readFileSync(file, "utf8")))).map(rel);
    expect(sealed).toEqual(["lib/api/linkedin-account.ts"]);
    const account = code(read("lib/api/linkedin-account.ts"));
    expect(bodyOf(account, "readAccountStatus")).not.toContain("tokenSealed");
    // Les routes n'empruntent jamais le jeton.
    expect(ROUTES.filter((file) => /credentialsForCall|openToken/.test(readFileSync(file, "utf8"))).map(rel)).toEqual([]);
  });
});

/* -------------------------------------------------- le plafond et le coût -- */

describe("plafond vide : aucun brouillon, aucun appel", () => {
  it("la préparation du jour sort avant toute lecture de candidats et tout appel", () => {
    const body = bodyOf(queue, "prepareDay");
    const exit = body.indexOf("if (settings.dmDailyCap === null) {");
    expect(exit).toBeGreaterThan(-1);
    for (const later of ["prisma.linkedinQueueItem", "prisma.contact", "firstDraft(", "draftDm("]) {
      const at = body.indexOf(later);
      if (at !== -1) expect(at, later).toBeGreaterThan(exit);
    }
  });

  it("le bouton de la fiche ne contourne pas le plafond", () => {
    const body = bodyOf(queue, "prepareDm");
    const refusal = body.indexOf("dmDailyCap === null");
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBeLessThan(body.indexOf("firstDraft("));
  });

  it("ouvrir l'écran ne prépare rien", () => {
    expect(bodyOf(queue, "readQueue")).not.toMatch(/prepareDay\(|draftDm\(|draftComment\(|firstDraft\(/);
    expect(read("app/(crm)/linkedin/page.tsx")).not.toContain("prepareDay");
  });

  it("un seul module appelle le modèle, sous le budget et le compteur du cadre existant", () => {
    const callers = SOURCES.filter((file) => /draftDm\(|draftComment\(/.test(readFileSync(file, "utf8"))).map(rel).sort();
    expect(callers).toEqual(["lib/agents/linkedin-draft.ts", "lib/api/linkedin-queue.ts"]);
    expect(agent).toContain("budgetRefusal(");
    expect(agent).toContain("recordUsage(");
    expect(agent).toContain('requestFor("draft"');
    expect(agent.indexOf("budgetRefusal(")).toBeLessThan(agent.indexOf("messages.create("));
  });

  it("chaque place du jour et chaque post sont uniques en base", () => {
    const schema = read("prisma/schema.prisma");
    const model = schema.slice(schema.indexOf("model LinkedinQueueItem"));
    expect(model).toMatch(/@@unique\(\[day, slot\]\)/);
    expect(model).toMatch(/dedupeKey\s+String\??\s+@unique/);
  });
});

/* ------------------------------------------------------------- la voix ----- */

describe("la voix est imposée côté serveur", () => {
  it("le texte du modèle et la retouche à la main passent par le même juge", () => {
    expect(bodyOf(queue, "saveText")).toContain("judge(");
    expect(queue).toContain("finaliseDm(");
    expect(queue).toContain("finaliseComment(");
    // « Prêt » ne se décide qu'à partir du verdict, jamais d'une valeur posée à la main.
    const ready = [...queue.matchAll(/draftState: ([^,\n]+)/g)].map((match) => (match[1] ?? "").trim());
    for (const value of ready) {
      if (value.includes('"ready"') && !value.includes("{ in:")) expect(value).toContain("issues.length === 0");
    }
  });

  it("un commentaire sans texte collé est refusé avant tout appel", () => {
    const body = bodyOf(queue, "prepareComment");
    const refusal = body.indexOf('if (postText === "") {');
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBeLessThan(body.indexOf("firstDraft("));
  });

  it("les consignes du modèle sont exemptes de tiret long, commentaires compris", () => {
    expect(hasDash(agent)).toBe(false);
    expect(hasDash(read("lib/domain/linkedin-voice.ts"))).toBe(false);
  });

  it("le prompt d'Alex, qui présente Aura Flow, n'est pas réutilisé", () => {
    expect(agent).not.toMatch(/COMPANY_CONTEXT|SALES_WRITING_RULES|prompts\/alex/);
  });
});

/* ------------------------------------------------------ le journal --------- */

describe("un geste, un fait, un écrivain", () => {
  it("« Envoyé » réclame la ligne dans la transaction qui écrit le journal", () => {
    const body = bodyOf(queue, "markSent");
    const tx = body.indexOf("prisma.$transaction(");
    const claim = body.indexOf('where: { id, state: "open" }');
    const event = body.indexOf("recordOutreachEvent(tx");
    expect(tx).toBeGreaterThan(-1);
    expect(claim).toBeGreaterThan(tx);
    expect(event).toBeGreaterThan(claim);
    expect(body).toContain("if (claimed.count !== 1) return false;");
    expect(body).toContain('type: "message_sent"');
    expect(body).toContain('channel: "linkedin_message"');
    // La clé de `logActivity` et de la reprise du jalon 109 : jamais doublé.
    expect(body).toContain("externalId: `activity:${activity.id}`");
  });

  it("« Publié » écrit un commentaire, jamais un message ni une interaction", () => {
    const body = bodyOf(queue, "markPublished");
    expect(body).toContain("await writeCommentPosted(tx, row, now);");
    const writer = bodyOf(queue, "writeCommentPosted");
    expect(writer).toContain('type: "comment_posted"');
    expect(writer).toContain("externalId: `linkedin-comment:${row.id}`");
    for (const source of [body, writer, code(read("lib/api/linkedin-publish.ts"))]) {
      expect(source).not.toContain("message_sent");
      expect(source).not.toContain("activity.create");
      expect(source).not.toContain("logActivity(");
    }
  });

  it("`comment_posted` n'a qu'un écrivain", () => {
    const writers = SOURCES.filter((file) => rel(file).startsWith("lib/api/") || rel(file).startsWith("app/"))
      .filter((file) => /type: "comment_posted"/.test(readFileSync(file, "utf8")))
      .map(rel);
    expect(writers).toEqual(["lib/api/linkedin-queue.ts"]);
  });

  it("« A répondu » passe par le prédicat du jalon 106, sans seconde règle", () => {
    const body = bodyOf(queue, "markReplied");
    expect(body).toContain("logActivity(");
    expect(body).toContain("stopSequences(");
    // Aucune écriture directe sur les inscriptions : l'arrêt appartient à `stopSequences`.
    expect(queue).not.toMatch(/sequenceEnrollment\.(update|updateMany|delete)/);
    expect(queue).not.toMatch(/repliedAfter|hasReplied\(/);
  });

  it("la file n'envoie rien : ni email, ni message", () => {
    expect(queue).not.toMatch(/sendMail|nodemailer|sendDeparture|smtp/i);
  });
});

/* ------------------------------------------------------ la fin de lemlist -- */

describe("« lemlist n'est plus utilisé »", () => {
  const sync = read("lib/api/lemlist-sync.ts");
  const enrol = read("lib/api/email-sequences.ts");

  it("le réglage n'agit que si l'interrupteur du copilote est mis", () => {
    const body = bodyOf(read("lib/api/linkedin-config.ts"), "lemlistRetired");
    expect(body.indexOf("if (!linkedinEnabled()) return false;")).toBeGreaterThan(-1);
    expect(body.indexOf("if (!linkedinEnabled()) return false;")).toBeLessThan(body.indexOf("prisma."));
  });

  it("le relevé sort avant le premier appel à lemlist", () => {
    const body = bodyOf(sync, "syncLemlist");
    const exit = body.indexOf("if (await lemlistRetired()) {");
    expect(exit).toBeGreaterThan(-1);
    const firstCall = body.search(/lemlistConfigured\(|listActivities\(|lemlistGet\(|readLemlist|fetchLemlist|testLemlist/);
    if (firstCall !== -1) expect(firstCall).toBeGreaterThan(exit);
    expect(body.slice(exit, exit + 300)).toContain('status: "retired"');
  });

  it("le test de connexion ne joint pas lemlist non plus", () => {
    const route = read("app/api/lemlist/test/route.ts");
    const exit = route.indexOf("lemlistRetired()");
    expect(exit).toBeGreaterThan(-1);
    expect(exit).toBeLessThan(route.indexOf("fetchTeam("));
    expect(route.indexOf("fetchTeam(")).toBeGreaterThan(-1);
  });

  it("le refus d'inscription du jalon 111 est levé, par la seule lecture du réglage", () => {
    expect(enrol).toContain("const retired = await lemlistRetired();");
    expect(enrol).toMatch(/retired\s*\?\s*null\s*:\s*activeLemlistCampaign\(/);
  });

  it("l'historique importé n'est ni effacé ni filtré", () => {
    for (const file of ["lib/api/linkedin-config.ts", "lib/api/linkedin-queue.ts", "lib/api/linkedin-import.ts"]) {
      expect(read(file), file).not.toMatch(/outreachEvent\.(delete|deleteMany)/);
    }
    // Le Pilotage ne fait que taire la phrase de pause : aucun filtre sur la source.
    const pilotage = read("lib/api/pilotage.ts");
    expect(pilotage).toContain("muted: lemlistMuted");
    expect(pilotage).not.toMatch(/lemlistMuted\s*\?\s*\[\]|source:\s*\{\s*not:\s*"lemlist"/);
  });
});

/* ----------------------------------------------------- données personnelles -- */

describe("ne stocker que le nécessaire, avec suppression possible", () => {
  it("la copie de l'export ne garde pas l'adresse email", () => {
    const schema = read("prisma/schema.prisma");
    const start = schema.indexOf("model LinkedinConnection");
    const model = schema.slice(start, schema.indexOf("\n}\n", start));
    expect(model).not.toMatch(/\bemail\b/i);
  });

  it("les relations importées s'effacent d'un geste, sans toucher aux fiches", () => {
    const body = bodyOf(read("lib/api/linkedin-import.ts"), "deleteConnections");
    expect(body).toContain("prisma.linkedinConnection.deleteMany");
    expect(body).not.toContain("prisma.contact");
  });

  it("les quatre tables sont déclarées hors sauvegarde, avec leur conséquence", () => {
    const declared = NOT_BACKED_UP.map((table) => table.model);
    for (const model of ["LinkedinAccount", "LinkedinConfig", "LinkedinConnection", "LinkedinPref", "LinkedinQueueItem"]) {
      expect(declared, model).toContain(model);
    }
  });
});
