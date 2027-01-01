"use client";

import { useCallback, useState } from "react";
import { PENDING_AGENTS } from "@/lib/domain/acquisition";
import { AgentCard } from "./agent-card";
import { Proposals } from "./proposals";
import { Reports } from "./reports";
import { send, type AcquisitionState, type Feedback } from "./shared";

/**
 * **La machine d'acquisition : trois agents, ce qu'ils proposent, le rapport.**
 *
 * Une colonne, qui se lit au téléphone : ce qu'il y a à valider d'abord, puis le
 * rapport, puis les réglages des agents. Rien ne part d'ici : l'inscription
 * alimente une campagne dont les départs se valident dans /departs, et un appel
 * est une tâche.
 */
export function AcquisitionView({ initial }: { readonly initial: AcquisitionState }) {
  const [state, setState] = useState(initial);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const reload = useCallback(async () => {
    const fresh = await send<AcquisitionState>("/api/acquisition/state", "GET");
    if (fresh.ok) setState(fresh.data);
  }, []);

  const onChanged = useCallback(
    (next: Feedback) => {
      setFeedback(next);
      void reload();
    },
    [reload],
  );

  const active = state.agents.filter((agent) => agent.enabled).length;

  return (
    <div className="mx-auto max-w-[760px] space-y-5 px-4 py-5 sm:px-6" data-acquisition>
      <header>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Machine d&apos;acquisition</h1>
        <p className="mt-0.5 text-[13px] text-closed" data-acquisition-summary>
          {active} agent{active > 1 ? "s" : ""} allumé{active > 1 ? "s" : ""} sur {state.agents.length} ·{" "}
          {state.items.pending.length} proposition{state.items.pending.length > 1 ? "s" : ""} à valider
        </p>
      </header>

      {feedback !== null && (
        <p
          role="status"
          data-acquisition-feedback={feedback.tone}
          className={`rounded-card border p-3 text-[13px] ${
            feedback.tone === "ok" ? "border-line bg-surface text-ink" : "border-[#E8C37A] bg-gold-l text-gold-d"
          }`}
        >
          {feedback.text}
        </p>
      )}

      <Proposals pending={state.items.pending} recent={state.items.recent} onChanged={onChanged} />
      <Reports reports={state.reports} />

      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold">Les agents</h2>
        {state.agents.map((agent) => (
          <AgentCard
            key={`${agent.slug}-${agent.dailyCap ?? "vide"}`}
            agent={agent}
            campaigns={state.campaigns}
            runs={state.runs.filter((run) => run.agentSlug === agent.slug)}
            onChanged={onChanged}
          />
        ))}
        <div data-agents-pending className="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
          <p className="font-medium text-ink">Pas encore construits</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {PENDING_AGENTS.map((pending) => (
              <li key={pending.title}>
                {pending.title} — attend {pending.waits}.
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
