import "server-only";
import { prisma } from "../db";
import { credentialsForCall, haltAccount } from "./linkedin-account";
import { postComment } from "./linkedin-http";
import { queueLine, writeCommentPosted, type GestureOutcome } from "./linkedin-queue";
import { classifyCommentFailure, createdCommentUrn, postUrnFromUrl } from "../domain/linkedin-oauth";

/**
 * **Publier un commentaire par l'API LinkedIn** (jalon 119) — un geste de
 * l'utilisateur, sur une ligne de la file, et rien d'autre.
 *
 * Aucun mode automatique ici : chaque publication est un clic. Les garanties du
 * brief, et où elles vivent :
 *
 * - **seul un texte vérifié part** : la ligne doit être un commentaire « Prêt »,
 *   donc jugé par les règles de voix du jalon 118 ;
 * - **jamais deux commentaires sur le même post** : une ligne par post, unique
 *   en base depuis le jalon 118 (`comment:<post>`), et une ligne ne part qu'une fois ;
 * - **au plus une fois** : la ligne passe « ouverte » → « en cours » par un
 *   `updateMany` conditionné **avant** l'appel. Un second clic, un second
 *   onglet, trouvent la ligne déjà réclamée ;
 * - **cas incertain jamais retenté** : sans réponse, ou sur un 5xx, la ligne
 *   devient « incertaine » et aucun chemin ne la renvoie ;
 * - **une erreur d'autorisation ou de limite arrête tout** : 401, 403, 429
 *   posent l'arrêt du compte, et plus rien ne part avant qu'il soit levé ;
 * - **journal avec son lien** : `comment_posted` porte le lien du post, et la
 *   ligne l'URN du commentaire que LinkedIn a rendu.
 */
export async function publishViaApi(id: string, now = new Date()): Promise<GestureOutcome> {
  const row = await prisma.linkedinQueueItem.findUnique({ where: { id } });
  if (row === null) return { ok: false, status: 404, message: "Cette ligne n'existe plus." };
  if (row.kind !== "comment") return { ok: false, status: 400, message: "Seul un commentaire se publie par l'API : les DM partent de votre main." };
  if (row.state !== "open") return { ok: false, status: 409, message: "Cette ligne est déjà traitée : elle ne part pas une seconde fois." };
  if (row.draftState !== "ready" || row.text.trim() === "") {
    return { ok: false, status: 409, message: "Ce commentaire n'est pas prêt : seul un texte vérifié par le serveur peut partir." };
  }

  const urn = postUrnFromUrl(row.postUrl);
  if (!urn.ok) return { ok: false, status: 400, message: urn.message };

  const credentials = await credentialsForCall(now);
  if (!credentials.ok) return { ok: false, status: 409, message: credentials.message };

  // La réclamation : avant l'appel, conditionnée à « ouverte ».
  const claimed = await prisma.linkedinQueueItem.updateMany({
    where: { id, state: "open", draftState: "ready", text: row.text },
    data: { state: "posting", apiDetail: "" },
  });
  if (claimed.count !== 1) {
    return { ok: false, status: 409, message: "Cette ligne vient d'être traitée ou modifiée : rien n'est parti." };
  }

  const result = await postComment({
    accessToken: credentials.accessToken,
    postUrn: urn.urn,
    actorUrn: credentials.actorUrn,
    text: row.text,
  });

  if (result.reached && result.status === 201) {
    const commentUrn = createdCommentUrn(result.body, result.restliId);
    await prisma.$transaction(async (tx) => {
      await tx.linkedinQueueItem.update({
        where: { id },
        data: { state: "published", doneAt: now, postedVia: "api", commentUrn, apiDetail: "" },
      });
      await writeCommentPosted(tx, row, now);
    });
    const note = urn.documented ? "" : " (identifiant tiré d'un lien /posts/, forme non documentée par LinkedIn : vérifiez qu'il est sous le bon post)";
    return {
      ok: true,
      message: `Commentaire publié sur LinkedIn par l'API${note}. Il n'entre pas dans « messages envoyés ».`,
      line: await queueLine(id),
    };
  }

  const failure = classifyCommentFailure(result.reached ? result.status : null, result.reached ? result.body : null);
  if (failure.kind === "uncertain") {
    await prisma.linkedinQueueItem.update({ where: { id }, data: { state: "uncertain", apiDetail: failure.message } });
    return { ok: false, status: 409, message: failure.message };
  }

  // Un refus : rien n'est parti, la ligne redevient ouverte (copiable à la main).
  await prisma.linkedinQueueItem.update({ where: { id }, data: { state: "open", apiDetail: failure.message } });
  if (failure.halt !== null) await haltAccount(failure.halt, failure.message, now);
  return { ok: false, status: 409, message: failure.message };
}
