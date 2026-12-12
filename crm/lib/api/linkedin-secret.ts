import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * **Le jeton LinkedIn, scellé** (jalon 119).
 *
 * AES-256-GCM : le chiffrement **et** l'intégrité. Un jeton altéré en base ne
 * se déchiffre pas, il ne devient pas un autre jeton. La clé dérive par HKDF
 * de `LINKEDIN_CLIENT_SECRET`, déjà exigée pour l'échange du code : aucune
 * variable de plus à poser, et la clé ne vit qu'en mémoire du serveur.
 *
 * Conséquence assumée : régénérer le secret de l'application sur LinkedIn rend
 * le jeton stocké illisible. `openToken` rend alors `null` et l'écran demande
 * de se reconnecter — ce qu'un secret régénéré impose de toute façon.
 *
 * Format : `v1.<iv>.<tag>.<chiffré>`, en base64url.
 */

const VERSION = "v1";

function key(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "auraflow-crm", "linkedin-token-v1", 32));
}

export function sealToken(token: string, secret: string): string {
  if (secret === "") throw new Error("LINKEDIN_CLIENT_SECRET manquant : le jeton ne peut pas être scellé.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const sealed = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), sealed.toString("base64url")].join(".");
}

/** `null` si le scellé est altéré, d'un autre format, ou scellé avec un autre secret. */
export function openToken(sealed: string, secret: string): string | null {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION || secret === "") return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(parts[1] ?? "", "base64url"));
    decipher.setAuthTag(Buffer.from(parts[2] ?? "", "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[3] ?? "", "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
