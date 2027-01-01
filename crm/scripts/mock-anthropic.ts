import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
import { inspectTool } from "../lib/domain/tool-schema";

/**
 * Serveur de substitution à l'API Anthropic, pour les vérifications locales.
 *
 * ## Pourquoi il est versionné, et pourquoi il valide
 *
 * La version précédente vivait dans un dossier temporaire et acceptait tout.
 * Elle a donc validé, quatre jalons durant, une requête que la vraie API
 * refusait : une clé de propriété accentuée (`catégorie`) rendait le conseil
 * entier inutilisable, et le mock répondait 200. **Un substitut plus permissif
 * que la production est pire que pas de substitut : il fabrique de la
 * confiance.**
 *
 * Il applique donc les contraintes connues de l'API, et surtout il les tire de
 * `lib/domain/tool-schema.ts` — le module qu'utilise aussi le test de garde.
 * Deux copies de la règle divergeraient, et c'est exactement ainsi que le
 * défaut a survécu.
 *
 * ## Ce qu'il ne fait pas
 *
 * Il ne simule aucun jugement : il rejoue ce qu'un modèle honnête produirait
 * (citer des identifiants présents dans son briefing), plus un identifiant
 * inventé, pour vérifier que la preuve fausse est écartée avant écriture. Il
 * n'établit rien sur la qualité des réponses — seulement sur la forme des
 * requêtes et le traitement des réponses.
 *
 * Usage : `npx tsx scripts/mock-anthropic.ts [port]`
 */

const PORT = Number(process.argv[2] ?? 3399);

/**
 * Fichier où consigner **ce qui part réellement sur le fil**, une requête par
 * ligne (JSON). Optionnel, activé par `MOCK_DUMP`.
 *
 * C'est ce qui permet de vérifier une consigne comme on l'a fait pour le DM au
 * jalon 48 : on ne lit pas l'intention du code, on lit l'octet envoyé. Un
 * dossier qui « devrait » contenir l'angle du rôle et un dossier qui le
 * contient sont deux choses différentes, et seule la seconde se prouve.
 */
const DUMP = process.env.MOCK_DUMP ?? "";

/**
 * Latence simulée, en millisecondes (`MOCK_DELAY`).
 *
 * Un substitut qui répond instantanément **ment sur le temps** : il ferait
 * passer une composition de dix brouillons pour un aller-retour immédiat, alors
 * qu'un vrai appel demande plusieurs secondes. Mesurer « le temps entre le clic
 * et les brouillons » contre une réponse instantanée donnerait un chiffre qu'on
 * ne reverrait jamais en production. C'est la même discipline qu'au jalon 43 :
 * le substitut doit reproduire ce que la production nous a appris, y compris
 * ce qui est désagréable.
 */
const DELAY = Number.parseInt(process.env.MOCK_DELAY ?? "0", 10) || 0;

/**
 * Rend un brouillon **volontairement fautif** (`MOCK_DIRTY=1`).
 *
 * Le tiret long est interdit par la consigne et retiré au retour. Un substitut
 * qui n'en produit jamais ne prouve donc rien du second garde-fou : il faut un
 * modèle qui desobeit pour verifier que le produit repare. Meme discipline
 * qu'au jalon 43, ou le substitut a du apprendre a mentir comme la production.
 */
const DIRTY = process.env.MOCK_DIRTY === "1";

/**
 * Rend un brouillon qui **signe lui-même**, formule de politesse et bloc entier
 * dans le même paragraphe (`MOCK_SIGNED=1`).
 *
 * C'est la forme observée en production au jalon 67, et celle qui produisait la
 * signature en double : le substitut doit savoir la reproduire, sinon la
 * recette ne prouve rien du correctif. Meme discipline qu'au jalon 43, ou il a
 * fallu lui apprendre a mentir comme la production.
 */
const SIGNED = process.env.MOCK_SIGNED === "1";

/**
 * Rend l'objet **générique** observé en production (`MOCK_GENERIC=1`).
 *
 * « Une démonstration préparée pour votre boutique » est ce que le modèle
 * écrivait faute de consigne sur l'objet. Le substitut doit savoir le produire,
 * sinon la recette ne prouve pas la garantie qui le remplace.
 */
const GENERIC = process.env.MOCK_GENERIC === "1";

/**
 * Le contenu de page servi aux **recherches** (`MOCK_SITE`, un fichier JSON).
 *
 * Forme attendue :
 * `{"<hôte>": {"title": "...", "text": "...", "facts": [...], "summary": "..."}}`
 *
 * Le substitut rejoue les **blocs de résultat des outils serveur** tels que
 * l'API les rend — `web_fetch_tool_result` avec son document,
 * `web_search_tool_result` avec sa liste — pour que le produit exerce son vrai
 * chemin de lecture : `harvest()`, le corpus, le cache, le garde-fou.
 *
 * `MOCK_SITE_FAIL=<hôte>` rend au contraire l'**erreur** d'outil : un objet à
 * la place de la liste. C'est la forme qui ne lève pas et qu'il faut distinguer
 * d'une recherche vide.
 */
const SITES: Record<string, { title?: string; text?: string; summary?: string; facts?: unknown[] }> =
  (() => {
    const file = process.env.MOCK_SITE ?? "";
    if (file === "") return {};
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, never>;
    } catch {
      return {};
    }
  })();

const SITE_FAIL = process.env.MOCK_SITE_FAIL ?? "";

/** Reconnaît une requête de recherche à ses outils serveur. */
function isResearch(body: { tools?: unknown }): boolean {
  return (
    Array.isArray(body.tools) &&
    body.tools.some(
      (tool) =>
        typeof tool === "object" &&
        tool !== null &&
        typeof (tool as { type?: unknown }).type === "string" &&
        (tool as { type: string }).type.startsWith("web_"),
    )
  );
}

/** Les blocs qu'une recherche rend : résultats d'outils, puis le JSON. */
function researchBlocks(body: { messages?: unknown }): unknown[] {
  const asked = JSON.stringify(body.messages ?? "");
  const host = Object.keys(SITES).find((key) => asked.includes(key)) ?? "";
  const site = host === "" ? undefined : SITES[host];
  const url = `https://${host}/`;

  if (host !== "" && host === SITE_FAIL) {
    return [
      // **L'erreur d'outil ne lève pas** : HTTP 200, et un objet là où le
      // succès met une liste.
      { type: "web_search_tool_result", content: { error_code: "unavailable" } },
      {
        type: "text",
        text: JSON.stringify({ summary: "", facts: [] }),
      },
    ];
  }

  if (site === undefined) {
    return [{ type: "text", text: JSON.stringify({ summary: "", facts: [] }) }];
  }

  return [
    {
      type: "web_fetch_tool_result",
      content: {
        type: "web_fetch_result",
        url,
        content: {
          type: "document",
          title: site.title ?? host,
          source: { type: "text", media_type: "text/plain", data: site.text ?? "" },
        },
      },
    },
    {
      type: "web_search_tool_result",
      content: [{ type: "web_search_result", url: `${url}a-propos`, title: `${site.title ?? host} — à propos` }],
    },
    {
      type: "text",
      text: JSON.stringify({ summary: site.summary ?? "", facts: site.facts ?? [] }),
    },
  ];
}

const wait = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/** Paramètres retirés sur Claude Opus 5 : la vraie API répond 400. */
const REMOVED_PARAMS = ["budget_tokens", "temperature", "top_p", "top_k"] as const;

interface Body {
  readonly model?: unknown;
  readonly max_tokens?: unknown;
  readonly messages?: unknown;
  readonly tools?: unknown;
  readonly thinking?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

/**
 * Reproduit les refus documentés de l'API, dans l'ordre où elle les applique.
 *
 * Le message imite le format réel — c'est ce que la bissection du diagnostic
 * affiche, donc un message approximatif rendrait le diagnostic trompeur.
 */
/**
 * Une consommation **dérivée de la charge reçue**, pas une constante.
 *
 * Le substitut renvoyait 1234 jetons d'entrée quelle que soit la requête : de
 * quoi vérifier que le compteur écrit une ligne, de quoi ne rien vérifier du
 * tout sur ce qu'il compte. Une estimation à quatre caractères par jeton — la
 * même convention que `estimateTokens()` des vacations — rend la taille réelle
 * du contexte observable en local, ce qui est exactement ce qu'on veut mesurer
 * avant de couper.
 */
function estimatedInput(body: Body): number {
  const system = typeof body.system === "string" ? body.system : "";
  const messages = JSON.stringify(body.messages ?? []);
  const tools = JSON.stringify(body.tools ?? []);
  return Math.ceil((system.length + messages.length + tools.length) / 4);
}

function validate(body: Body): string | null {
  if (typeof body.model !== "string" || body.model === "") {
    return "model: field required";
  }
  if (typeof body.max_tokens !== "number" || body.max_tokens < 1) {
    return "max_tokens: must be a positive integer";
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return "messages: at least one message is required";
  }

  for (const param of REMOVED_PARAMS) {
    if (param in body) return `${param}: unexpected value — removed on this model`;
    if (body.thinking !== undefined && param in body.thinking) {
      return `thinking.${param}: unexpected value — removed on this model`;
    }
  }

  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools)) return "tools: must be an array";
    for (const [index, tool] of body.tools.entries()) {
      const entry = tool as { name?: unknown; input_schema?: unknown };
      const name = typeof entry.name === "string" ? entry.name : "";
      const violations = inspectTool(name, entry.input_schema);
      const first = violations[0];
      if (first !== undefined) {
        // Format calqué sur la réponse réelle, index de l'outil compris : c'est
        // lui qui a permis de trouver le coupable en production.
        return first.path === "name"
          ? `tools.${index}.custom.name: Tool name should match pattern '^[a-zA-Z0-9_.-]{1,64}$'`
          : `tools.${index}.custom.input_schema${first.path}: Property keys should match pattern '^[a-zA-Z0-9_.-]{1,64}$'`;
      }
    }
  }

  return null;
}

/**
 * **Brouillons LinkedIn** (file LinkedIn) : un DM ou un commentaire, reconnus à
 * leur marqueur de canal.
 *
 * Deux régimes. Sans `MOCK_LINKEDIN`, le substitut rend un texte **conforme**,
 * construit depuis le dossier reçu (prénom, registre, remerciement, un mot du
 * post) : c'est ce qui prouve que le dossier atteint le modèle. Avec
 * `MOCK_LINKEDIN` pointant un fichier, il rend **le contenu de ce fichier, tel
 * quel**, relu à chaque requête : c'est ce qui permet d'injecter un tiret long,
 * un lien, un terme interdit ou « Aura Flow » et de vérifier que le serveur les
 * refuse ou les corrige, sans relancer le substitut entre deux cas.
 */
const LINKEDIN_FILE = process.env.MOCK_LINKEDIN ?? "";
let linkedinCalls = 0;

function linkedinAnswer(brief: string): string | null {
  const dm = brief.includes("Canal : message privé LinkedIn");
  const comment = brief.includes("Canal : commentaire LinkedIn");
  if (!dm && !comment) return null;

  if (LINKEDIN_FILE !== "") {
    try {
      const forced = readFileSync(LINKEDIN_FILE, "utf8");
      if (forced.trim() !== "") return forced;
    } catch {
      // Fichier absent : on retombe sur le texte conforme.
    }
  }

  linkedinCalls += 1;
  if (dm) {
    const firstName = /- Prénom : (.+)/.exec(brief)?.[1]?.trim() ?? "";
    const tu = brief.includes("Registre : tutoiement");
    const thank = brief.includes("Remercier de la connexion : oui");
    const greeting = firstName === "" ? "Bonjour," : `Bonjour ${firstName},`;
    const opening = thank
      ? tu
        ? "Merci pour la connexion."
        : "Merci pour la connexion."
      : tu
        ? "Je prends un moment pour te saluer."
        : "Je prends un moment pour vous saluer.";
    const body = tu
      ? "Au plaisir d'échanger avec toi à l'occasion."
      : "Au plaisir d'échanger avec vous à l'occasion.";
    return JSON.stringify({ text: `${greeting}\n\n${opening} ${body}\n\nÀ bientôt`, missing: "" });
  }

  const post = /<<<\n([\s\S]*?)\n>>>/.exec(brief)?.[1] ?? "";
  const word = post.split(/[^\p{L}]+/u).find((candidate) => candidate.length >= 6) ?? "sujet";
  const openings = ["Votre point sur", "Ce que vous dites de", "Le passage sur", "Je retiens surtout"];
  const opening = openings[linkedinCalls % openings.length] ?? "Votre point sur";
  return JSON.stringify({
    text: `${opening} « ${word} » rejoint ce que j'observe sur le terrain. La suite mérite d'être creusée.`,
    missing: "",
  });
}

/**
 * **Tri des réponses** (jalon 121), reconnu à son marqueur.
 *
 * Sans `MOCK_TRIAGE`, une catégorie déduite de mots simples de la réponse et la
 * première phrase qui les porte, recopiée telle quelle : c'est ce qui prouve
 * que le texte de la réponse atteint le modèle. Avec `MOCK_TRIAGE` pointant un
 * fichier, son contenu est rendu tel quel, relu à chaque requête : catégorie
 * hors liste, extrait inventé, texte sans JSON — ce que le serveur doit refuser.
 */
const TRIAGE_FILE = process.env.MOCK_TRIAGE ?? "";

function triageAnswer(brief: string): string | null {
  if (!brief.includes("Canal : tri d'une réponse à un email de prospection")) return null;
  if (TRIAGE_FILE !== "") {
    try {
      const forced = readFileSync(TRIAGE_FILE, "utf8");
      if (forced.trim() !== "") return forced;
    } catch {
      // Fichier absent : on retombe sur le tri déduit.
    }
  }
  const text = /<<<\n([\s\S]*?)\n>>>/.exec(brief)?.[1] ?? "";
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter((part) => part !== "");
  const rules: Array<[RegExp, string]> = [
    [/désinscri|ne plus (me )?contacter|retirez/i, "unsubscribe"],
    [/absent|congé/i, "out_of_office"],
    [/pas intéress/i, "not_interested"],
    [/déjà (un|une|équip)/i, "already_equipped"],
    [/plus tard|en (janvier|février|mars|avril|mai|juin|septembre)|revenez/i, "not_now"],
    [/pas la bonne personne|voir avec|mon collègue/i, "wrong_person"],
    [/intéress|appel|rendez-vous|tarif/i, "interested"],
  ];
  for (const [pattern, category] of rules) {
    const quote = sentences.find((sentence) => pattern.test(sentence));
    if (quote !== undefined) return JSON.stringify({ category, quote });
  }
  return JSON.stringify({ category: "unclear", quote: "" });
}

/** Réponse rejouée : cite des identifiants du briefing, plus un inventé. */
function draftAnswer(brief: string): string {
  /**
   * Rédaction d'email (jalon 32).
   *
   * Le substitut **renvoie le contexte qu'il a reçu** dans le corps, plutôt
   * qu'un texte inventé : c'est ce qui permet de vérifier que le dossier réel du
   * contact — l'échange désigné compris — atteint bien le modèle. Un substitut
   * qui répondrait un joli message ne prouverait rien sur ce qu'on lui a donné.
   */
  /**
   * Reprise d'un brouillon (jalon 33).
   *
   * Le substitut **renvoie le corps qu'il a reçu**, préfixé de l'instruction :
   * c'est ce qui permet de vérifier qu'Alex repart bien du texte affiché —
   * retouches manuelles comprises — et non de son brouillon d'origine. Un
   * substitut qui réécrirait joliment ne prouverait rien sur son entrée.
   */
  /**
   * Conversation du panneau de rédaction (jalon 34).
   *
   * Deux cas à distinguer, exactement comme le vrai modèle : une **question**
   * se répond en texte sans bloc, une **demande de modification** rend le
   * brouillon reçu dans un bloc marqué. Le substitut renvoie le corps qu'il a
   * reçu, ce qui prouve qu'Alex repart bien du texte affiché.
   */
  if (brief.includes("[Brouillon actuel")) {
    // **Le dernier tour, pas le premier.** Le briefing contient tout l'historique
    // de la conversation : lire depuis la première occurrence ferait passer
    // l'échange entier pour la demande courante.
    const dernier = brief.slice(brief.lastIndexOf("[Contact]"));
    const demande = /\[Demande\]\n([\s\S]*)$/.exec(dernier)?.[1]?.trim() ?? "";
    const objet = /\[Brouillon actuel[^\n]*\]\nObjet : ([^\n]*)/.exec(dernier)?.[1] ?? "";
    const corps = /\[Brouillon actuel[^\n]*\]\nObjet : [^\n]*\n\n([\s\S]*?)\n\n\[Demande\]/.exec(dernier)?.[1] ?? "";
    const question = /\?\s*$/.test(demande) || /qu'est-ce|pourquoi|que sais|combien/i.test(demande);

    if (question) {
      // Réponse sans bloc : les champs ne doivent pas bouger.
      return `Réponse du substitut à « ${demande} » — aucun brouillon rendu.`;
    }

    return [
      `J'ai appliqué « ${demande} ».`,
      "",
      "<<<BROUILLON>>>",
      `Objet : ${objet}`,
      `[repris: ${demande}]`,
      "",
      corps,
      "<<</BROUILLON>>>",
    ].join("\n");
  }

  if (brief.includes("Réécris ce message en appliquant la demande")) {
    const demande = /Demande de l'utilisateur : ([^\n]+)/.exec(brief);
    const recu = /Objet : ([^\n]*)\n\n([\s\S]*?)\n\n---/.exec(brief);
    const corps = (recu?.[2] ?? "").trim();
    return JSON.stringify({
      subject: recu?.[1] ?? "Objet repris",
      body: [`[reprise: ${demande?.[1] ?? "?"}]`, corps].join("\n\n"),
    });
  }

  if (brief.includes("Rends exclusivement un objet JSON")) {
    const focus = /- ([^\n]*← L'ÉCHANGE QUI VIENT D'AVOIR LIEU)/.exec(brief);
    const name = /Destinataire : ([^\n,]+)/.exec(brief);
    return JSON.stringify({
      subject: GENERIC
        ? "Une démonstration préparée pour votre boutique"
        : DIRTY
          ? "Le délai dont on parlait \u2014 relance"
          : "Le délai dont on parlait",
      body: [
        `Bonjour ${name?.[1]?.split(" ")[0] ?? ""},`.trim(),
        focus === null
          ? "Je reviens vers vous."
          : `J'ai bien noté notre échange : ${focus[1]?.replace(" ← L'ÉCHANGE QUI VIENT D'AVOIR LIEU", "") ?? ""}.`,
        DIRTY
          ? "69 % des visiteurs \u2014 c'est beaucoup \u2013 partent sans poser leur question."
          : "Seriez-vous disponible jeudi en fin de matinée ?",
        SIGNED
          ? [
              "A bientot",
              "Yanis Tidahy",
              "Fondateur, Aura Flow AI",
              "0785283536",
              "yanis.tidahy@auraflowai.fr",
            ].join("\n")
          : "Yanis",
      ].join("\n\n"),
    });
  }

  const ids = [...brief.matchAll(/\[contact:([^\]]+)\]/g)].map((match) => match[1]);
  const recommendations: unknown[] = [];

  if (ids.length >= 2) {
    recommendations.push({
      severity: "urgent",
      title: "Deux relances dépassées à traiter aujourd'hui",
      rationale: "Les échéances sont passées et aucune interaction ne les a suivies.",
      kind: "overdue-reminders",
      // ids[1] d'abord : l'ordre ne doit pas changer la clé de déduplication.
      evidenceIds: [ids[1], ids[0]],
      actions: [
        {
          tool: "set_reminder",
          input: { contactId: ids[0], contactName: "Contact cité", date: "2026-09-15" },
          summary: "Programmer une relance",
        },
        // Arguments invalides : l'action doit être retirée, le constat survivre.
        {
          tool: "set_reminder",
          input: { contactId: ids[0], contactName: "X", date: "pas-une-date" },
          summary: "Action mal formée",
        },
      ],
    });
  }

  // Preuve entièrement inventée : la recommandation ne doit pas survivre.
  recommendations.push({
    severity: "attention",
    title: "Constat sans preuve vérifiable",
    rationale: "Cite un identifiant qui n'existe pas.",
    kind: "hallucination",
    evidenceIds: ["ctc_inexistant_0000"],
    actions: [],
  });

  return JSON.stringify({ recommendations });
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => { void (async () => {
    let body: Body;
    try {
      body = JSON.parse(raw) as Body;
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", message: "could not parse request body" },
        }),
      );
      return;
    }

    if (DUMP !== "") {
      try {
        appendFileSync(DUMP, `${JSON.stringify({ at: new Date().toISOString(), body })}\n`);
      } catch {
        // Une capture qui échoue ne doit pas faire échouer la vérification
        // elle-même : elle se remarque à l'absence de lignes dans le fichier.
      }
    }

    const problem = validate(body);
    if (problem !== null) {
      console.error(`400 ${problem}`);
      res.writeHead(400, { "content-type": "application/json", "request-id": "req_mocklocal01" });
      res.end(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", message: problem },
        }),
      );
      return;
    }

    await wait(DELAY);

    const messages = body.messages as { content?: unknown }[];
    /**
     * Le contenu d'un message est **soit une chaîne, soit un tableau de blocs**.
     * Le chemin de conversation envoie des blocs ; ne lire que les chaînes
     * rendait le briefing vide, si bien que le substitut retombait sur sa
     * réponse de vacation — et le protocole de brouillon n'était jamais exercé.
     */
    const brief = messages
      .map((message) => {
        if (typeof message.content === "string") return message.content;
        if (!Array.isArray(message.content)) return "";
        return message.content
          .map((block: unknown) =>
            typeof block === "object" && block !== null && "text" in block
              ? String((block as { text: unknown }).text)
              : "",
          )
          .join("\n");
      })
      .join("\n");
    const text = triageAnswer(brief) ?? linkedinAnswer(brief) ?? draftAnswer(brief);

    // Le chemin de conversation appelle `messages.stream()` : sans SSE, le SDK
    // échoue sur « request ended without sending any chunks ». La version
    // précédente ne répondait qu'en JSON — le chemin de conversation n'a donc
    // jamais été exercé localement, ce qui est l'autre moitié de l'incident.
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      });
      const send = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      send("message_start", {
        type: "message_start",
        message: {
          id: "msg_mock",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: estimatedInput(body), output_tokens: 0 },
        },
      });
      send("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
      send("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: Math.ceil(text.length / 4) },
      });
      send("message_stop", { type: "message_stop" });
      res.end();
      return;
    }

    const research = isResearch(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "msg_mock",
        type: "message",
        role: "assistant",
        model: body.model,
        content: research ? researchBlocks(body) : [{ type: "text", text }],
        stop_reason: "end_turn",
        usage: { input_tokens: estimatedInput(body), output_tokens: Math.ceil(text.length / 4) },
      }),
    );
  })(); });
}).listen(PORT, () => {
  console.log(`Substitut Anthropic sur http://127.0.0.1:${PORT} — valide la forme des outils.`);
});
