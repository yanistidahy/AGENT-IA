import "server-only";
import { z } from "zod";
import { prisma } from "../../db";
import {
  AGENT_MODES,
  AGENT_SLUGS,
  CAP_INPUT_MAX,
  type AgentMode,
  type AgentSlug,
} from "../../domain/acquisition";

/**
 * **Les réglages des agents, lus et écrits à un seul endroit.**
 *
 * Une ligne par agent, créée au besoin avec les défauts du schéma — éteint,
 * mode « proposer », plafond vide. La créer ne décide donc rien.
 */

export interface AgentSettings {
  readonly slug: AgentSlug;
  readonly enabled: boolean;
  readonly mode: AgentMode;
  readonly dailyCap: number | null;
  readonly campaignId: string;
  readonly lastRunDay: string;
  readonly failures: number;
  readonly stoppedReason: string;
}

function toMode(value: string): AgentMode {
  return value === "auto" ? "auto" : "propose";
}

export async function ensureAgents(): Promise<void> {
  await prisma.acquisitionAgent.createMany({
    data: AGENT_SLUGS.map((slug) => ({ slug })),
    skipDuplicates: true,
  });
}

export async function readAgents(): Promise<AgentSettings[]> {
  await ensureAgents();
  const rows = await prisma.acquisitionAgent.findMany();
  const bySlug = new Map(rows.map((row) => [row.slug, row]));
  return AGENT_SLUGS.flatMap((slug) => {
    const row = bySlug.get(slug);
    if (row === undefined) return [];
    return [
      {
        slug,
        enabled: row.enabled,
        mode: toMode(row.mode),
        dailyCap: row.dailyCap,
        campaignId: row.campaignId,
        lastRunDay: row.lastRunDay,
        failures: row.failures,
        stoppedReason: row.stoppedReason,
      },
    ];
  });
}

export async function readAgent(slug: AgentSlug): Promise<AgentSettings> {
  const agents = await readAgents();
  const agent = agents.find((candidate) => candidate.slug === slug);
  if (agent === undefined) throw new Error(`Agent d'acquisition absent : ${slug}`);
  return agent;
}

export const agentPatchSchema = z
  .object({
    slug: z.enum(AGENT_SLUGS),
    enabled: z.boolean().optional(),
    mode: z.enum(AGENT_MODES).optional(),
    /** `null` efface le plafond — l'agent ne fait alors plus rien. */
    dailyCap: z.number().int().min(1).max(CAP_INPUT_MAX).nullable().optional(),
    campaignId: z.string().max(64).optional(),
  })
  .strict();

export type AgentPatch = z.infer<typeof agentPatchSchema>;

export async function updateAgent(
  patch: AgentPatch,
): Promise<{ ok: true; agent: AgentSettings } | { ok: false; message: string }> {
  await ensureAgents();
  if (patch.campaignId !== undefined && patch.campaignId !== "") {
    const campaign = await prisma.campaign.findUnique({
      where: { id: patch.campaignId },
      select: { archivedAt: true },
    });
    if (campaign === null) return { ok: false, message: "Campagne introuvable." };
    if (campaign.archivedAt !== null) return { ok: false, message: "Cette campagne est archivée." };
  }

  /*
    **Rallumer efface la cause de l'arrêt et le compteur d'échecs.** L'agent
    s'était éteint tout seul en disant pourquoi ; le rallumer est la réponse de
    l'utilisateur à ce message, et garder l'ancien compteur le rééteindrait au
    premier incident.
  */
  const reviving = patch.enabled === true;
  await prisma.acquisitionAgent.update({
    where: { slug: patch.slug },
    data: {
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.dailyCap !== undefined ? { dailyCap: patch.dailyCap } : {}),
      ...(patch.campaignId !== undefined ? { campaignId: patch.campaignId } : {}),
      ...(reviving ? { failures: 0, stoppedReason: "" } : {}),
    },
  });
  return { ok: true, agent: await readAgent(patch.slug) };
}

/**
 * **Réserve le passage planifié du jour** : vrai une seule fois par jour.
 *
 * Le `updateMany` conditionné est atomique en base : deux crons du même matin
 * (une relance manuelle du workflow, un doublon) n'en font qu'un.
 */
export async function claimDay(slug: AgentSlug, day: string): Promise<boolean> {
  const claimed = await prisma.acquisitionAgent.updateMany({
    where: { slug, lastRunDay: { not: day } },
    data: { lastRunDay: day },
  });
  return claimed.count === 1;
}

export interface CampaignChoice {
  readonly id: string;
  readonly name: string;
  /** Sans sélection enregistrée, l'agent d'inscription n'aurait personne à prendre. */
  readonly hasSelection: boolean;
}

/** Les campagnes que l'agent d'inscription peut alimenter : actives, avec une séquence. */
export async function listCampaignChoices(): Promise<CampaignChoice[]> {
  const rows = await prisma.campaign.findMany({
    where: { archivedAt: null, sequence: { isNot: null } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, selection: true },
  });
  return rows.map((row) => ({ id: row.id, name: row.name, hasSelection: row.selection.trim() !== "" }));
}
