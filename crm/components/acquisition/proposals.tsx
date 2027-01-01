"use client";

import { useState } from "react";
import { AGENT_INFO } from "@/lib/domain/acquisition";
import { ProposalRow } from "./proposal-row";
import { send, type Feedback, type ItemRecord } from "./shared";

/**
 * **Ce que les agents proposent, à valider ou écarter.**
 *
 * Valider une inscription passe par la même porte que /campagnes ; valider un
 * appel crée la tâche dans l'onglet « Appels » de /taches ; valider un tri pose
 * la catégorie de la réponse. Écarter est définitif : la même proposition ne
 * revient pas.
 */
const STATUS_LABELS: Record<ItemRecord["status"], string> = {
  proposed: "À valider",
  done: "Fait",
  dismissed: "Écartée",
  failed: "Refusée",
};

interface ProposalsProps {
  readonly pending: readonly ItemRecord[];
  readonly recent: readonly ItemRecord[];
  readonly onChanged: (feedback: Feedback) => void;
}

export function Proposals({ pending, recent, onChanged }: ProposalsProps) {
  const [busy, setBusy] = useState<string | null>(null);

  const decide = async (item: ItemRecord, action: "accept" | "dismiss", category?: string) => {
    if (busy !== null) return;
    setBusy(item.id);
    const result = await send<{ status: string; detail: string }>(`/api/acquisition/items/${item.id}`, "POST", {
      action,
      ...(category !== undefined ? { category } : {}),
    });
    setBusy(null);
    onChanged(
      result.ok
        ? { tone: result.data.status === "failed" ? "error" : "ok", text: `${item.contactName} : ${result.data.detail}` }
        : { tone: "error", text: result.message },
    );
  };

  return (
    <section data-proposals className="space-y-3">
      <h2 className="text-[15px] font-semibold">
        À valider <span className="font-normal text-muted">({pending.length})</span>
      </h2>
      {pending.length === 0 ? (
        <p data-proposals-empty className="rounded-card border border-line bg-surface p-4 text-[13px] text-muted">
          Rien à valider. Les agents en mode « Proposer » déposent ici ce qu&apos;ils ont préparé.
        </p>
      ) : (
        <ul className="space-y-2">
          {pending.map((item) => (
            <ProposalRow key={item.id} item={item} disabled={busy !== null} onDecide={(i, a, c) => void decide(i, a, c)} />
          ))}
        </ul>
      )}

      {recent.length > 0 && (
        <details data-proposals-recent className="rounded-card border border-line bg-surface p-3 text-[13px]">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Dernières décisions</summary>
          <ul className="mt-2 space-y-1 text-muted">
            {recent.map((item) => (
              <li key={item.id}>
                <b className="font-semibold text-ink">{item.contactName}</b> · {AGENT_INFO[item.agentSlug].title} ·{" "}
                {STATUS_LABELS[item.status]}
                {item.detail !== "" ? ` — ${item.detail}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
