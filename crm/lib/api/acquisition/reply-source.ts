import "server-only";
import { ImapFlow } from "imapflow";
import { configOf } from "../mail";
import { listMailboxes, mailboxPassword, type Mailbox } from "../mailboxes";
import { describeImapError, imapMissingFields, readImapConfig } from "../imap";
import { REPLY_SOURCE_MAX_BYTES } from "../../domain/reply-text";

export interface SourceRequest {
  /** La boîte qui a envoyé le message auquel on répond ; vide si inconnue. */
  readonly mailboxId: string;
  readonly messageId: string;
}

export interface SourceReport {
  /** Source brute (un caractère par octet), par `Message-ID` trouvé. */
  readonly sources: ReadonlyMap<string, string>;
  /** Une boîte injoignable : le passage échoue plutôt que de juger « introuvable ». */
  readonly error: string | null;
}

/**
 * **La seule lecture de corps du CRM**, pour le tri des réponses.
 *
 * Mêmes garanties que le relevé du jalon 41 : `INBOX` ouverte en `readOnly`,
 * `BODY.PEEK` (aucun drapeau `\Seen` armé), journal d'imapflow coupé, mot de
 * passe lu ici et nulle part ailleurs. Chaque message est cherché par son
 * `Message-ID` et lu **borné** à `REPLY_SOURCE_MAX_BYTES` : une pièce jointe ne
 * se télécharge pas. Rien n'est écrit sur disque ni journalisé.
 */
export async function readReplySources(requests: readonly SourceRequest[]): Promise<SourceReport> {
  const boxes = (await listMailboxes()).filter((box) => box.active);
  const known = new Set(boxes.map((box) => box.id));
  const byBox = new Map<string, Set<string>>();
  for (const request of requests) {
    // Boîte inconnue ou retirée : on cherche dans toutes les boîtes actives.
    const targets = known.has(request.mailboxId) ? [request.mailboxId] : boxes.map((box) => box.id);
    for (const id of targets) {
      const set = byBox.get(id) ?? new Set<string>();
      set.add(request.messageId);
      byBox.set(id, set);
    }
  }

  const sources = new Map<string, string>();
  for (const box of boxes) {
    const wanted = [...(byBox.get(box.id) ?? [])].filter((id) => !sources.has(id));
    if (wanted.length === 0) continue;
    const error = await readFromBox(box, wanted, sources);
    if (error !== null) return { sources, error };
  }
  return { sources, error: null };
}

async function readFromBox(box: Mailbox, messageIds: readonly string[], into: Map<string, string>): Promise<string | null> {
  const mail = configOf(box, { label: "", url: "" });
  const password = mailboxPassword(box);
  const config = await readImapConfig(box.id);
  const missing = imapMissingFields(config, mail, password !== "");
  if (missing.length > 0) return `Relevé de « ${box.label} » non configuré : il manque ${missing.join(", ")}.`;

  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.encryption === "tls",
    auth: { user: mail.user, pass: password },
    logger: false,
  });

  try {
    await client.connect();
    await client.mailboxOpen("INBOX", { readOnly: true });
    for (const messageId of messageIds) {
      const bare = messageId.replace(/^<|>$/g, "").trim();
      if (bare === "") continue;
      const uids = await client.search({ header: { "message-id": bare } }, { uid: true });
      if (uids === false) return `« ${box.label} » : le serveur IMAP a refusé la recherche dans INBOX.`;
      const uid = uids[uids.length - 1];
      if (uid === undefined) continue;
      const message = await client.fetchOne(String(uid), { uid: true, source: { maxLength: REPLY_SOURCE_MAX_BYTES } }, { uid: true });
      if (message !== false && message.source !== undefined) into.set(messageId, message.source.toString("latin1"));
    }
    return null;
  } catch (error) {
    return `« ${box.label} » : ${describeImapError(error)}`;
  } finally {
    await client.logout().catch(() => undefined);
  }
}
