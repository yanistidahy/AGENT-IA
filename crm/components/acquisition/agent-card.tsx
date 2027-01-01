"use client";

import { useState } from "react";
import { AGENT_INFO, CAP_INPUT_MAX, notReadyReason } from "@/lib/domain/acquisition";
import {
  BUTTON,
  FIELD,
  OUTCOME_LABELS,
  PRIMARY,
  QUIET,
  formatTime,
  send,
  type AgentSettings,
  type CampaignChoice,
  type Feedback,
  type RunRecord,
} from "./shared";

/**
 * **Un agent : son interrupteur, son mode, son plafond, son journal.**
 *
 * Le plafond se saisit ; il n'est jamais proposé. Vide, l'agent ne fait rien,
 * et la carte le dit en toutes lettres au lieu d'un « prêt » trompeur.
 */
interface AgentCardProps {
  readonly agent: AgentSettings;
  readonly campaigns: readonly CampaignChoice[];
  readonly runs: readonly RunRecord[];
  readonly onChanged: (feedback: Feedback) => void;
}

export function AgentCard({ agent, campaigns, runs, onChanged }: AgentCardProps) {
  const info = AGENT_INFO[agent.slug];
  const [cap, setCap] = useState(agent.dailyCap === null ? "" : String(agent.dailyCap));
  const [busy, setBusy] = useState(false);
  const notReady = notReadyReason(agent.slug, agent);

  const patch = async (change: Record<string, unknown>) => {
    setBusy(true);
    const result = await send<{ ok: true }>("/api/acquisition/agents", "PATCH", { slug: agent.slug, ...change });
    setBusy(false);
    onChanged(result.ok ? { tone: "ok", text: `${info.title} : enregistré.` } : { tone: "error", text: result.message });
  };

  const saveCap = () => {
    const trimmed = cap.trim();
    if (trimmed === "") return void patch({ dailyCap: null });
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < 1 || value > CAP_INPUT_MAX) {
      onChanged({ tone: "error", text: `Le plafond est un nombre entier de 1 à ${CAP_INPUT_MAX}, ou vide.` });
      return;
    }
    void patch({ dailyCap: value });
  };

  const runNow = async () => {
    setBusy(true);
    const result = await send<{ outcome: string; detail: string }>(`/api/acquisition/agents/${agent.slug}/run`, "POST");
    setBusy(false);
    onChanged(
      result.ok
        ? { tone: result.data.outcome === "failed" ? "error" : "ok", text: `${info.title} : ${result.data.detail}` }
        : { tone: "error", text: result.message },
    );
  };

  const selected = campaigns.find((campaign) => campaign.id === agent.campaignId);

  return (
    <section data-agent={agent.slug} className="space-y-3 rounded-card border border-line bg-surface p-4">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{info.title}</h2>
          <p className="mt-0.5 text-[13px] text-muted">{info.does}</p>
        </div>
        <button
          type="button"
          data-agent-toggle
          disabled={busy}
          aria-pressed={agent.enabled}
          onClick={() => void patch({ enabled: !agent.enabled })}
          className={`${BUTTON} ${agent.enabled ? PRIMARY : QUIET}`}
        >
          {agent.enabled ? "Allumé" : "Éteint"}
        </button>
      </header>

      {agent.stoppedReason !== "" && (
        <p data-agent-stopped className="rounded-control border border-[#E8C37A] bg-gold-l p-3 text-[13px] text-gold-d">
          {agent.stoppedReason}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        {info.proposes && (
          <label className="text-[13px]">
            <span className="mb-1 block font-medium">Mode</span>
            <select
              data-agent-mode
              value={agent.mode}
              disabled={busy}
              onChange={(event) => void patch({ mode: event.target.value })}
              className={`${FIELD} min-h-11 w-auto`}
            >
              <option value="propose">Proposer (je valide)</option>
              <option value="auto">Agir sans me demander</option>
            </select>
          </label>
        )}
        {info.capped && (
          <div className="text-[13px]">
            <label htmlFor={`cap-${agent.slug}`} className="mb-1 block font-medium">
              Plafond par jour
            </label>
            <div className="flex gap-2">
              <input
                id={`cap-${agent.slug}`}
                data-agent-cap
                inputMode="numeric"
                value={cap}
                placeholder="vide"
                onChange={(event) => setCap(event.target.value)}
                className={`${FIELD.replace("w-full ", "")} min-h-11 w-24`}
              />
              <button type="button" data-agent-cap-save disabled={busy} onClick={saveCap} className={`${BUTTON} ${QUIET}`}>
                Enregistrer
              </button>
            </div>
          </div>
        )}
        {agent.slug === "enroll" && (
          <label className="min-w-[220px] flex-1 text-[13px]">
            <span className="mb-1 block font-medium">Campagne alimentée</span>
            <select
              data-agent-campaign
              value={agent.campaignId}
              disabled={busy}
              onChange={(event) => void patch({ campaignId: event.target.value })}
              className={`${FIELD} min-h-11`}
            >
              <option value="">— Choisir —</option>
              {campaigns.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name}
                  {campaign.hasSelection ? "" : " (sans sélection)"}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {selected !== undefined && !selected.hasSelection && (
        <p className="text-[13px] text-gold-d">
          Cette campagne n&apos;a pas de sélection enregistrée : inscrivez-y une sélection depuis /contacts pour que
          l&apos;agent sache qui prendre.
        </p>
      )}

      {agent.slug === "replies" && (
        <p data-agent-privacy className="text-[13px] text-muted">
          Lit le corps des réponses en lecture seule (rien n&apos;est marqué lu) et n&apos;envoie au modèle que le texte
          de la réponse, sans notre message cité. Seule la phrase qui justifie la catégorie est gardée, et effacée à la
          décision. Estimation : environ 0,001 $ par réponse (Haiku 4.5), dans le plafond mensuel de Réglages → Coûts.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <p data-agent-ready className="min-w-0 flex-1 text-[13px] text-muted">
          {notReady === null ? "Prêt : passe chaque matin de semaine avec le cron du CRM." : `Ne tourne pas : ${notReady}`}
        </p>
        <button
          type="button"
          data-agent-run
          disabled={busy || notReady !== null}
          onClick={() => void runNow()}
          className={`${BUTTON} ${QUIET}`}
        >
          Lancer maintenant
        </button>
      </div>

      {runs.length > 0 && (
        <ul data-agent-runs className="space-y-1 border-t border-line pt-2 text-[12px] text-muted">
          {runs.slice(0, 3).map((run) => (
            <li key={run.id}>
              {formatTime(run.startedAt)} · {run.manual ? "à la main" : "planifié"} ·{" "}
              <b className="font-semibold text-ink">{OUTCOME_LABELS[run.outcome] ?? run.outcome}</b> — {run.detail}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
