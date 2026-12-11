import "server-only";
import { z } from "zod";
import { prisma } from "../db";
import { linkedinEnabled } from "./linkedin-flag";
import { parseCap } from "../domain/linkedin-queue";

/**
 * **Les réglages du copilote LinkedIn**, une ligne unique.
 *
 * Trois choses y vivent, et toutes sont à la main de l'utilisateur :
 *
 * - **« lemlist n'est plus utilisé »**, réversible, faux par défaut ;
 * - **le plafond quotidien de DM**, vide par défaut. Vide ne veut pas dire
 *   « une valeur raisonnable » : il veut dire aucun brouillon et aucun appel au
 *   modèle. Le produit ne choisit pas de limite à la place de l'utilisateur ;
 * - **la voix** : les termes interdits ajoutés aux interdits du code, et deux
 *   textes libres (exemples, tournures) joints au prompt.
 *
 * Une table à part plutôt que des colonnes de `settings` : la ligne de réglages
 * est dans la sauvegarde, et y ajouter des colonnes changerait le format d'un
 * fichier que ce jalon n'a aucune raison de toucher.
 */

export interface LinkedinSettings {
  readonly lemlistRetired: boolean;
  readonly lemlistRetiredAt: Date | null;
  /** `null` = vide = aucun brouillon, aucun appel. */
  readonly dmDailyCap: number | null;
  readonly thanksDays: number;
  readonly dmMaxChars: number;
  readonly forbiddenTerms: string;
  readonly voiceDm: string;
  readonly voiceComment: string;
}

const DEFAULTS: LinkedinSettings = {
  lemlistRetired: false,
  lemlistRetiredAt: null,
  dmDailyCap: null,
  thanksDays: 14,
  dmMaxChars: 400,
  forbiddenTerms: "",
  voiceDm: "",
  voiceComment: "",
};

/** Lecture seule : une installation qui n'a rien réglé n'écrit aucune ligne. */
export async function readLinkedinSettings(): Promise<LinkedinSettings> {
  const row = await prisma.linkedinConfig.findUnique({ where: { id: "singleton" } });
  if (row === null) return DEFAULTS;
  return {
    lemlistRetired: row.lemlistRetired,
    lemlistRetiredAt: row.lemlistRetiredAt,
    dmDailyCap: row.dmDailyCap,
    thanksDays: row.thanksDays,
    dmMaxChars: row.dmMaxChars,
    forbiddenTerms: row.forbiddenTerms,
    voiceDm: row.voiceDm,
    voiceComment: row.voiceComment,
  };
}

/**
 * **lemlist est-il déclaré hors d'usage ?**
 *
 * Vrai seulement quand l'interrupteur du copilote est mis **et** que le réglage
 * est coché. Interrupteur coupé, le réglage n'existe pas à l'écran : le laisser
 * agir en silence changerait le comportement d'un produit censé être
 * « exactement celui d'avant ».
 *
 * Lu par le relevé, le test de connexion, le panneau, l'inscription en campagne
 * et le Pilotage : une seule question, cinq appelants, aucune recopie.
 */
export async function lemlistRetired(): Promise<boolean> {
  if (!linkedinEnabled()) return false;
  const row = await prisma.linkedinConfig.findUnique({
    where: { id: "singleton" },
    select: { lemlistRetired: true },
  });
  return row?.lemlistRetired === true;
}

export const linkedinSettingsSchema = z
  .object({
    lemlistRetired: z.boolean(),
    /** Le champ tel que tapé : vide, ou un entier positif. */
    dmDailyCap: z.string().max(8),
    thanksDays: z.number().int().min(0).max(365),
    dmMaxChars: z.number().int().min(80).max(2000),
    forbiddenTerms: z.string().max(4000),
    voiceDm: z.string().max(6000),
    voiceComment: z.string().max(6000),
  })
  .partial();

export type LinkedinSettingsPatch = z.infer<typeof linkedinSettingsSchema>;

export type SettingsOutcome =
  | { readonly ok: true; readonly settings: LinkedinSettings }
  | { readonly ok: false; readonly message: string };

export async function updateLinkedinSettings(
  patch: LinkedinSettingsPatch,
  now = new Date(),
): Promise<SettingsOutcome> {
  const data: Record<string, unknown> = {};

  if (patch.dmDailyCap !== undefined) {
    const cap = parseCap(patch.dmDailyCap);
    if (!cap.ok) return { ok: false, message: cap.message };
    data["dmDailyCap"] = cap.cap;
  }
  if (patch.lemlistRetired !== undefined) {
    data["lemlistRetired"] = patch.lemlistRetired;
    data["lemlistRetiredAt"] = patch.lemlistRetired ? now : null;
  }
  if (patch.thanksDays !== undefined) data["thanksDays"] = patch.thanksDays;
  if (patch.dmMaxChars !== undefined) data["dmMaxChars"] = patch.dmMaxChars;
  if (patch.forbiddenTerms !== undefined) data["forbiddenTerms"] = patch.forbiddenTerms.trim();
  if (patch.voiceDm !== undefined) data["voiceDm"] = patch.voiceDm.trim();
  if (patch.voiceComment !== undefined) data["voiceComment"] = patch.voiceComment.trim();

  await prisma.linkedinConfig.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", ...data },
    update: data,
  });
  return { ok: true, settings: await readLinkedinSettings() };
}
