"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import type { ContactPickerOption } from "@/lib/domain/contact-picker";
import { QueueLineCard } from "./queue-line";
import { CommentForm } from "./comment-form";
import { ConnectionsImport, type ConnectionsState } from "./connections-import";
import { QueueHistory } from "./queue-history";
import { BUTTON, PRIMARY, send, type Feedback, type QueueLine, type QueueView as View } from "./shared";

/**
 * **La file LinkedIn du jour.**
 *
 * Une colonne, parce qu'elle se traite au téléphone : ce qu'il y a à faire en
 * tête, puis le commentaire à coller, puis ce qui est fait, puis l'import. Rien
 * ne part d'ici : chaque message est copié puis envoyé par l'utilisateur, de sa
 * main, dans LinkedIn.
 *
 * **Ouvrir l'écran ne coûte rien.** La file est lue, jamais préparée, au
 * chargement ; les brouillons du jour viennent du passage quotidien ou du
 * bouton « Préparer maintenant », qui dit ce qu'il a fait.
 */
interface QueueViewProps {
  readonly initial: View;
  readonly contacts: readonly ContactPickerOption[];
  readonly connections: ConnectionsState;
}

export function QueueView({ initial, contacts, connections }: QueueViewProps) {
  const [view, setView] = useState(initial);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [preparing, setPreparing] = useState(false);

  const reload = useCallback(async () => {
    const fresh = await send<View>("/api/linkedin/queue", "GET");
    if (fresh.ok) setView(fresh.data);
  }, []);

  const onChanged = useCallback(
    (_line: QueueLine | null, next: Feedback) => {
      setFeedback(next);
      void reload();
    },
    [reload],
  );

  const prepare = async () => {
    if (preparing) return;
    setPreparing(true);
    const result = await send<{ status: string; created: number; message: string }>(
      "/api/linkedin/queue/prepare",
      "POST",
    );
    setPreparing(false);
    setFeedback(result.ok ? { tone: "ok", text: result.data.message } : { tone: "error", text: result.message });
    await reload();
  };

  const openDm = view.open.filter((line) => line.kind === "dm").length;
  const openComments = view.open.length - openDm;

  return (
    <div className="mx-auto max-w-[760px] space-y-4 px-4 py-5 sm:px-6" data-linkedin-queue>
      <header className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-2xl font-semibold tracking-tight">LinkedIn</h1>
          <p className="mt-0.5 text-[13px] text-closed" data-queue-summary>
            {openDm} DM et {openComments} commentaire{openComments > 1 ? "s" : ""} à traiter ·{" "}
            {view.cap === null ? "plafond quotidien non réglé" : `plafond : ${view.cap} DM par jour`}
          </p>
        </div>
        {view.cap !== null && (
          <button
            type="button"
            data-queue-prepare
            disabled={preparing}
            onClick={() => void prepare()}
            className={`${BUTTON} ${PRIMARY}`}
          >
            {preparing ? "Préparation…" : "Préparer maintenant"}
          </button>
        )}
      </header>

      {view.cap === null && (
        <p data-queue-no-cap className="rounded-card border border-line bg-surface p-4 text-[13px] text-muted">
          <b className="font-semibold text-ink">Aucun brouillon de DM n&apos;est préparé.</b> Le plafond quotidien est
          vide : tant que vous ne l&apos;avez pas fixé vous-même dans{" "}
          <Link href="/reglages#linkedin" className="font-medium text-brand-d underline">
            Réglages
          </Link>
          , l&apos;agent ne rédige rien et n&apos;appelle pas le modèle.
        </p>
      )}

      {feedback !== null && (
        <p
          role="status"
          data-queue-feedback={feedback.tone}
          className={`rounded-control border px-3 py-2 text-[13px] font-medium ${
            feedback.tone === "ok"
              ? "border-win bg-win-l text-win-d"
              : "border-[#F0C9C2] bg-pulse-l text-[#B2311F]"
          }`}
        >
          {feedback.text}
        </p>
      )}

      <section aria-label="À traiter" className="space-y-3" data-queue-open>
        {view.open.length === 0 ? (
          <p className="rounded-card border border-dashed border-line bg-surface p-4 text-[13px] text-muted">
            Rien à traiter pour l&apos;instant.
            {view.cap !== null ? " « Préparer maintenant » rédige les brouillons du jour, dans la limite du plafond." : ""}
          </p>
        ) : (
          view.open.map((line) => <QueueLineCard key={line.id} line={line} onChanged={onChanged} />)
        )}
      </section>

      <CommentForm contacts={contacts} onCreated={onChanged} />
      <QueueHistory done={view.done} awaiting={view.awaiting} onChanged={onChanged} />
      <ConnectionsImport initial={connections} onImported={() => void reload()} />
    </div>
  );
}
