"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { ContactLinkedinState } from "@/lib/api/linkedin-queue";
import { ReplyForm } from "./reply-form";
import { BUTTON, QUIET, send, shortDate, type Feedback } from "./shared";

/**
 * **LinkedIn, sur la fiche.**
 *
 * Trois gestes : préparer un DM à la demande, dire que la personne a répondu,
 * et marquer la fiche « tutoiement » (le défaut reste le vouvoiement). Le bloc
 * n'est monté que si le copilote est activé : c'est la page qui le sait, et
 * elle le dit par une propriété, jamais par une requête qui répondrait 404.
 */
interface ContactLinkedinBoxProps {
  readonly contactId: string;
  readonly person: string;
  readonly onChanged: () => void;
}

export function ContactLinkedinBox({ contactId, person, onChanged }: ContactLinkedinBoxProps) {
  const [state, setState] = useState<ContactLinkedinState | null>(null);
  const [busy, setBusy] = useState(false);
  const [replying, setReplying] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  useEffect(() => {
    let alive = true;
    setState(null);
    setFeedback(null);
    setReplying(false);
    void send<ContactLinkedinState>(`/api/linkedin/contact/${contactId}`, "GET").then((result) => {
      if (alive && result.ok) setState(result.data);
    });
    return () => {
      alive = false;
    };
  }, [contactId]);

  const reload = async () => {
    const fresh = await send<ContactLinkedinState>(`/api/linkedin/contact/${contactId}`, "GET");
    if (fresh.ok) setState(fresh.data);
  };

  const prepare = async () => {
    if (busy) return;
    setBusy(true);
    const result = await send<{ message: string }>("/api/linkedin/queue/dm", "POST", { contactId });
    setBusy(false);
    setFeedback(result.ok ? { tone: "ok", text: result.data.message } : { tone: "error", text: result.message });
    await reload();
  };

  const toggle = async (tutoiement: boolean) => {
    setState((current) => (current === null ? current : { ...current, tutoiement }));
    const result = await send<{ tutoiement: boolean }>(`/api/linkedin/contact/${contactId}`, "PUT", { tutoiement });
    if (!result.ok) {
      setFeedback({ tone: "error", text: result.message });
      await reload();
    }
  };

  if (state === null) return null;

  return (
    <section data-contact-linkedin className="mt-4 rounded-control border border-line bg-surface-2 p-3">
      <h3 className="font-mono text-[10px] tracking-[0.1em] text-muted uppercase">LinkedIn</h3>
      <p className="mt-1 text-[12.5px] text-muted">
        {state.connectedOn === null
          ? "Pas dans les relations importées."
          : `Relation depuis le ${shortDate(state.connectedOn)}.`}
        {state.lastSentAt === null ? "" : ` Dernier DM consigné le ${shortDate(state.lastSentAt)}.`}
      </p>

      <label className="mt-2 flex min-h-11 items-center gap-2 text-[13px] text-ink">
        <input
          type="checkbox"
          data-contact-tutoiement
          checked={state.tutoiement}
          onChange={(event) => void toggle(event.target.checked)}
          className="size-4 accent-brand"
        />
        Tutoiement (sinon, les brouillons vouvoient)
      </label>

      {replying ? (
        <div className="mt-2">
          <ReplyForm
            contactId={contactId}
            itemId={undefined}
            person={person}
            onCancel={() => setReplying(false)}
            onDone={(message) => {
              setReplying(false);
              setFeedback({ tone: "ok", text: message });
              onChanged();
            }}
          />
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {state.openItemId === null ? (
            <button
              type="button"
              data-contact-prepare-dm
              disabled={busy || !state.hasCap}
              onClick={() => void prepare()}
              className={`${BUTTON} ${QUIET}`}
            >
              {busy ? "Rédaction…" : "Préparer un DM (1 appel)"}
            </button>
          ) : (
            <Link href="/linkedin" data-contact-open-queue className={`${BUTTON} ${QUIET}`}>
              Voir le brouillon dans la file
            </Link>
          )}
          <button type="button" data-contact-replied onClick={() => setReplying(true)} className={`${BUTTON} ${QUIET}`}>
            A répondu sur LinkedIn
          </button>
        </div>
      )}
      {!state.hasCap && (
        <p data-contact-no-cap className="mt-2 text-[12px] text-muted">
          Le plafond quotidien de DM est vide : fixez-le dans Réglages pour autoriser les brouillons.
        </p>
      )}
      {feedback !== null && (
        <p
          role="status"
          data-contact-linkedin-feedback={feedback.tone}
          className={`mt-2 text-[12.5px] font-medium ${feedback.tone === "ok" ? "text-win-d" : "text-[#B2311F]"}`}
        >
          {feedback.text}
        </p>
      )}
    </section>
  );
}
