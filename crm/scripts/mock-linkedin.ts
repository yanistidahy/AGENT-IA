import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";

/**
 * **Substitut de l'OAuth et de l'API LinkedIn, pour la recette** (jalon 119).
 *
 * Il applique ce que la documentation publiée exige, et refuse le reste :
 * `client_id`, `client_secret`, `redirect_uri` identique à celui de
 * l'autorisation, code à usage unique, jeton porteur sur `/v2/userinfo` et
 * sur la création de commentaire, en-têtes `Linkedin-Version` (AAAAMM) et
 * `X-Restli-Protocol-Version: 2.0.0`, corps `{actor, object, message.text}`.
 *
 * Il n'établit pas ce que la vraie API répond à un jeton « Share on LinkedIn »
 * qui commente le post d'un autre membre : c'est le point (1) du B0, que seul
 * un appel réel tranche.
 *
 * Usage : `npx tsx scripts/mock-linkedin.ts [port]`
 *
 * Variables :
 * - `MOCK_CLIENT_ID`, `MOCK_CLIENT_SECRET` : les identifiants attendus ;
 * - `MOCK_COMMENT` : fichier dont le contenu décide de la réponse à
 *   « commenter » — vide ou `201` (créé), `403`, `404`, `429`, `500`, ou
 *   `drop` (connexion coupée sans réponse) ;
 * - `MOCK_DENY` : fichier ; s'il contient `deny`, l'autorisation revient avec
 *   `error=user_cancelled_authorize` ;
 * - `MOCK_DUMP` : une ligne JSON par requête reçue.
 */

const PORT = Number(process.argv[2] ?? 3473);
const CLIENT_ID = process.env.MOCK_CLIENT_ID ?? "recette-client";
const CLIENT_SECRET = process.env.MOCK_CLIENT_SECRET ?? "recette-secret";
const TOKEN = "mock-access-token-" + "x".repeat(480);

const codes = new Map<string, string>(); // code → redirect_uri
let issued = 0;
let comments = 0;

function fileContent(variable: string): string {
  const file = process.env[variable];
  if (file === undefined || file === "") return "";
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function dump(entry: Record<string, unknown>): void {
  const file = process.env.MOCK_DUMP;
  if (file !== undefined && file !== "") appendFileSync(file, JSON.stringify(entry) + "\n");
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += String(chunk)));
    req.on("end", () => resolve(data));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const body = await readBody(req);
  const bearer = req.headers.authorization === `Bearer ${TOKEN}`;
  dump({
    at: new Date().toISOString(),
    method: req.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    bearer,
    version: req.headers["linkedin-version"] ?? null,
    restli: req.headers["x-restli-protocol-version"] ?? null,
    body,
  });

  if (req.method === "GET" && url.pathname === "/oauth/v2/authorization") {
    const redirect = url.searchParams.get("redirect_uri") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (url.searchParams.get("client_id") !== CLIENT_ID || redirect === "") {
      return json(res, 400, { error: "invalid_request", error_description: "client_id ou redirect_uri" });
    }
    const target = new URL(redirect);
    target.searchParams.set("state", state);
    if (fileContent("MOCK_DENY") === "deny") {
      target.searchParams.set("error", "user_cancelled_authorize");
      target.searchParams.set("error_description", "The user cancelled the authorization");
    } else {
      const code = `mock-code-${++issued}`;
      codes.set(code, redirect);
      target.searchParams.set("code", code);
    }
    res.writeHead(302, { Location: target.toString() });
    return res.end();
  }

  if (req.method === "POST" && url.pathname === "/oauth/v2/accessToken") {
    const form = new URLSearchParams(body);
    const code = form.get("code") ?? "";
    const expected = codes.get(code);
    if (form.get("grant_type") !== "authorization_code" || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) {
      return json(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
    }
    if (expected === undefined || expected !== form.get("redirect_uri")) {
      return json(res, 400, { error: "invalid_request", error_description: "Unable to retrieve access token: appid/redirect uri/code verifier does not match authorization code" });
    }
    codes.delete(code);
    return json(res, 200, { access_token: TOKEN, expires_in: 5_184_000, scope: "openid,profile,w_member_social" });
  }

  if (req.method === "GET" && url.pathname === "/v2/userinfo") {
    if (!bearer) return json(res, 401, { message: "Invalid access token" });
    return json(res, 200, { sub: "recetteSub01", name: "Recette LinkedIn", given_name: "Recette", family_name: "LinkedIn" });
  }

  const comment = /^\/rest\/socialActions\/([^/]+)\/comments$/.exec(url.pathname);
  if (req.method === "POST" && comment !== null) {
    if (!bearer) return json(res, 401, { message: "Invalid access token", status: 401 });
    if (!/^\d{6}$/.test(String(req.headers["linkedin-version"] ?? "")) || req.headers["x-restli-protocol-version"] !== "2.0.0") {
      return json(res, 400, { message: "Missing or invalid version headers", status: 400 });
    }
    const urn = decodeURIComponent(comment[1] ?? "");
    let parsed: { actor?: unknown; object?: unknown; message?: { text?: unknown } } = {};
    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      return json(res, 400, { message: "Invalid JSON", status: 400 });
    }
    if (parsed.actor !== "urn:li:person:recetteSub01" || parsed.object !== urn || typeof parsed.message?.text !== "string") {
      return json(res, 422, { message: "actor, object or message invalid", status: 422 });
    }
    const mode = fileContent("MOCK_COMMENT");
    if (mode === "drop") {
      req.socket.destroy();
      return;
    }
    if (mode !== "" && mode !== "201") {
      const status = Number(mode);
      const messages: Record<number, string> = {
        403: "Not enough permissions to access: socialActions.CREATE",
        404: "Not Found",
        429: "Resource level throttle limit reached",
        500: "Internal Server Error",
      };
      return json(res, status, { message: messages[status] ?? "Error", status });
    }
    const id = `7102986562019213${String(++comments).padStart(3, "0")}`;
    return json(
      res,
      201,
      { commentUrn: `urn:li:comment:(${urn},${id})`, id, message: { text: parsed.message.text } },
      { "x-restli-id": id },
    );
  }

  json(res, 404, { message: "Not Found (substitut LinkedIn)" });
});

server.listen(PORT, "127.0.0.1", () => console.log(`mock-linkedin sur http://127.0.0.1:${PORT}`));
