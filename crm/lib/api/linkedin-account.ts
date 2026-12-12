import "server-only";
import { prisma } from "../db";
import { publicBaseUrl } from "./email-sends";
import { exchangeCode, fetchUserinfo, oauthBase } from "./linkedin-http";
import { openToken, sealToken } from "./linkedin-secret";
import {
  authorizeUrl,
  expiryState,
  grantsMemberSocial,
  haltLabel,
  readTokenResponse,
  readUserinfo,
  type ExpiryState,
  type HaltReason,
} from "../domain/linkedin-oauth";

/**
 * **Le compte LinkedIn connecté** (jalon 119) : se connecter, savoir où l'on
 * en est, se déconnecter, et prêter le jeton à la seule fonction qui publie.
 *
 * Le jeton ne sort de ce module que vers `lib/api/linkedin-http.ts`, au moment
 * de l'appel. `readAccountStatus` — ce que lisent l'écran et les routes — ne
 * sélectionne même pas la colonne : une garde statique le vérifie.
 */

export const CALLBACK_PATH = "/api/linkedin/oauth/callback";

function clientId(): string {
  return (process.env.LINKEDIN_CLIENT_ID ?? "").trim();
}

function clientSecret(): string {
  return (process.env.LINKEDIN_CLIENT_SECRET ?? "").trim();
}

export interface OauthConfig {
  /** Les variables à poser sur Railway, nommées ; vide quand tout est là. */
  readonly missing: readonly string[];
  /** L'adresse de retour à déclarer dans l'application LinkedIn. */
  readonly redirectUri: string;
}

export function oauthConfig(): OauthConfig {
  const missing: string[] = [];
  if (clientId() === "") missing.push("LINKEDIN_CLIENT_ID");
  if (clientSecret() === "") missing.push("LINKEDIN_CLIENT_SECRET");
  const root = publicBaseUrl();
  if (root === "") missing.push("CRM_PUBLIC_URL (ou RAILWAY_PUBLIC_DOMAIN)");
  return { missing, redirectUri: root === "" ? "" : `${root}${CALLBACK_PATH}` };
}

export function startUrl(state: string): string | null {
  const config = oauthConfig();
  if (config.missing.length > 0) return null;
  return authorizeUrl({ base: oauthBase(), clientId: clientId(), redirectUri: config.redirectUri, state });
}

export interface AccountStatus {
  readonly missing: readonly string[];
  readonly redirectUri: string;
  readonly connected: boolean;
  readonly memberName: string;
  readonly connectedAt: string | null;
  readonly expiresAt: string | null;
  readonly expiry: ExpiryState | null;
  readonly daysLeft: number | null;
  /** Faux si LinkedIn n'a pas accordé `w_member_social` : rien ne pourra partir. */
  readonly canComment: boolean;
  /** Vrai si le jeton stocké ne s'ouvre plus (secret de l'application régénéré). */
  readonly unreadable: boolean;
  readonly halt: { readonly reason: string; readonly label: string; readonly detail: string; readonly at: string } | null;
  /** Peut-on publier maintenant ? Sinon, `blocked` dit pourquoi. */
  readonly ready: boolean;
  readonly blocked: string;
}

export async function readAccountStatus(now = new Date()): Promise<AccountStatus> {
  const config = oauthConfig();
  const row = await prisma.linkedinAccount.findUnique({
    where: { id: "singleton" },
    select: {
      memberName: true,
      scope: true,
      expiresAt: true,
      connectedAt: true,
      haltReason: true,
      haltDetail: true,
      haltedAt: true,
    },
  });
  const unreadable = row === null ? false : !(await tokenReadable());
  const expiry = row === null ? null : expiryState(row.expiresAt, now);
  const halt =
    row === null || row.haltReason === ""
      ? null
      : {
          reason: row.haltReason,
          label: haltLabel(row.haltReason),
          detail: row.haltDetail,
          at: (row.haltedAt ?? now).toISOString(),
        };
  const canComment = row !== null && grantsMemberSocial(row.scope);

  let blocked = "";
  if (config.missing.length > 0) blocked = `À poser sur Railway : ${config.missing.join(", ")}.`;
  else if (row === null) blocked = "LinkedIn n'est pas connecté.";
  else if (unreadable) blocked = "Le jeton stocké ne s'ouvre plus (secret de l'application changé) : reconnectez LinkedIn.";
  else if (expiry?.state === "expired") blocked = "Le jeton LinkedIn a expiré : reconnectez LinkedIn.";
  else if (!canComment) blocked = "LinkedIn n'a pas accordé le droit w_member_social (produit « Share on LinkedIn ») : rien ne peut partir.";
  else if (halt !== null) blocked = `Arrêt : ${halt.label}. Levez l'arrêt dans Réglages, ou reconnectez LinkedIn.`;

  return {
    missing: config.missing,
    redirectUri: config.redirectUri,
    connected: row !== null,
    memberName: row?.memberName ?? "",
    connectedAt: row?.connectedAt.toISOString() ?? null,
    expiresAt: row?.expiresAt.toISOString() ?? null,
    expiry: expiry?.state ?? null,
    daysLeft: expiry?.daysLeft ?? null,
    canComment,
    unreadable,
    halt,
    ready: blocked === "",
    blocked,
  };
}

async function tokenReadable(): Promise<boolean> {
  const row = await prisma.linkedinAccount.findUnique({ where: { id: "singleton" }, select: { tokenSealed: true } });
  return row !== null && openToken(row.tokenSealed, clientSecret()) !== null;
}

export type ConnectOutcome = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string };

/**
 * **Le retour de LinkedIn** : le code devient un jeton, le jeton dit qui l'on
 * est, et les deux s'enregistrent — le jeton scellé. Se reconnecter remplace
 * la ligne et **lève l'arrêt** : c'est le geste qui répare un 401.
 */
export async function completeConnection(code: string, now = new Date()): Promise<ConnectOutcome> {
  const config = oauthConfig();
  if (config.missing.length > 0) return { ok: false, message: `À poser sur Railway : ${config.missing.join(", ")}.` };

  const exchanged = await exchangeCode({
    code,
    redirectUri: config.redirectUri,
    clientId: clientId(),
    clientSecret: clientSecret(),
  });
  if (!exchanged.reached) return { ok: false, message: "LinkedIn n'a pas répondu à l'échange du code. Réessayez la connexion." };
  const token = readTokenResponse(exchanged.body);
  if (!token.ok) return { ok: false, message: token.message };

  const info = await fetchUserinfo(token.accessToken);
  if (!info.reached) return { ok: false, message: "LinkedIn n'a pas dit qui s'est connecté (userinfo sans réponse)." };
  if (info.status !== 200) return { ok: false, message: `LinkedIn a refusé la lecture du profil (${info.status}) : vérifiez le produit « Sign In with LinkedIn using OpenID Connect ».` };
  const member = readUserinfo(info.body);
  if (!member.ok) return { ok: false, message: member.message };

  const data = {
    memberSub: member.sub,
    memberName: member.name,
    scope: token.scope,
    tokenSealed: sealToken(token.accessToken, clientSecret()),
    expiresAt: new Date(now.getTime() + token.expiresIn * 1000),
    connectedAt: now,
    haltReason: "",
    haltDetail: "",
    haltedAt: null,
  };
  await prisma.linkedinAccount.upsert({ where: { id: "singleton" }, create: { id: "singleton", ...data }, update: data });
  return { ok: true, name: member.name };
}

/**
 * **Se déconnecter** : la ligne disparaît, jeton compris. LinkedIn garde
 * l'autorisation de l'application tant que le membre ne la retire pas de son
 * côté (Préférences, « Services autorisés ») : l'écran le dit.
 */
export async function disconnect(): Promise<void> {
  await prisma.linkedinAccount.deleteMany({});
}

export async function clearHalt(): Promise<boolean> {
  const updated = await prisma.linkedinAccount.updateMany({
    where: { id: "singleton", haltReason: { not: "" } },
    data: { haltReason: "", haltDetail: "", haltedAt: null },
  });
  return updated.count === 1;
}

export async function haltAccount(reason: HaltReason, detail: string, now = new Date()): Promise<void> {
  await prisma.linkedinAccount.updateMany({
    where: { id: "singleton" },
    data: { haltReason: reason, haltDetail: detail.slice(0, 600), haltedAt: now },
  });
}

export type Credentials =
  | { readonly ok: true; readonly accessToken: string; readonly actorUrn: string }
  | { readonly ok: false; readonly message: string };

/**
 * **Le jeton, prêté pour un appel**, et seulement si rien ne s'y oppose :
 * connecté, lisible, non expiré, droit accordé, aucun arrêt posé.
 */
export async function credentialsForCall(now = new Date()): Promise<Credentials> {
  const status = await readAccountStatus(now);
  if (!status.ready) return { ok: false, message: status.blocked };
  const row = await prisma.linkedinAccount.findUnique({
    where: { id: "singleton" },
    select: { tokenSealed: true, memberSub: true },
  });
  const accessToken = row === null ? null : openToken(row.tokenSealed, clientSecret());
  if (row === null || accessToken === null) return { ok: false, message: "Le jeton LinkedIn ne s'ouvre pas : reconnectez LinkedIn." };
  return { ok: true, accessToken, actorUrn: `urn:li:person:${row.memberSub}` };
}
