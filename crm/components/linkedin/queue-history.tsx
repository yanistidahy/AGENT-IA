"use client";

import { useState } from "react";
import { Tag } from "@/components/ui/primitives";
import { ReplyForm } from "./reply-form";
import { BUTTON, QUIET, shortDate, type Feedback, type QueueLine } from "./shared";

/**
 * **Ce qui est fait, et ce qui attend une réponse.**
 *
 * Deux listes sous la file. « Traité aujourd'hui » prouve que le geste a été
 * pris en compte. « En attente de réponse » garde à portée du pouce les DM
 * envoyés les jours précédents : c'est là qu'on revient dire « A répondu »,
 * puisque la réponse arrive rarement le jour de l'envoi.
 */
interface QueueHistoryProps {
  readonly done: readonly QueueLine[];
  readonly awaiting: readonly QueueLine[];
  readonly onChanged: (line: QueueLine | null, feedback: Feedback) => void;
}

const STATE_LABELS: Readonly<Record<QueueLine["state"], string>> = {
  open: "À traiter",
  sent: "Envoyé",
  skipped: "Passé",
  published: "Publié",
  posting: "Publication en cours",
  uncertain: "Résultat incertain",
};

function Row({ line, onChanged }: { line: QueueLine; onChanged: QueueHistoryProps["onChanged"] }) {
  const [replying, setReplying] = useState(false);
  const canReply = line.kind === "dm" && line.state === "sent" && line.contactId !== null && line.repliedAt === null;

  return (
    <li data-history-line={line.id} data-state={line.state} className="py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-semibold text-ink">
            {line.person === "" ? "Auteur non précisé" : line.person}
          </p>
          <p className="text-[12px] text-muted">
            {line.kind === "dm" ? "DM" : "Commentaire"}
            {line.company === "" ? "" : ` · ${line.company}`}
            {line.doneAt === null ? "" : ` · ${shortDate(line.doneAt)}`}
          </p>
        </div>
        {line.repliedAt !== null ? (
          <span data-history-replied>
            <Tag tone="win">A répondu{line.replyLabel === "" ? "" : ` · ${line.replyLabel}`}</Tag>
          </span>
        ) : (
          <Tag tone={line.state === "skipped" ? "mute" : "brand"}>
            {line.postedVia === "api" ? "Publié par l'API" : STATE_LABELS[line.state]}
          </Tag>
        )}
        {canReply && !replying && (
          <button type="button" data-gesture="replied" onClick={() => setReplying(true)} className={`${BUTTON} ${QUIET}`}>
            A répondu
          </button>
        )}
      </div>
      {replying && line.contactId !== null && (
        <div className="mt-2">
          <ReplyForm
            contactId={line.contactId}
            itemId={line.id}
            person={line.person}
            onCancel={() => setReplying(false)}
            onDone={(message) => {
              setReplying(false);
              onChanged(null, { tone: "ok", text: message });
            }}
          />
        </div>
      )}
    </li>
  );
}

export function QueueHistory({ done, awaiting, onChanged }: QueueHistoryProps) {
  if (done.length === 0 && awaiting.length === 0) return null;
  return (
    <>
      {done.length > 0 && (
        <section data-queue-done className="rounded-card border border-line bg-surface p-4">
          <h2 className="font-display text-[16px] font-semibold tracking-tight">
            Traité aujourd&apos;hui <span className="font-normal text-muted">({done.length})</span>
          </h2>
          <ul className="mt-1 divide-y divide-line-2">
            {done.map((line) => (
              <Row key={line.id} line={line} onChanged={onChanged} />
            ))}
          </ul>
        </section>
      )}
      {awaiting.length > 0 && (
        <section data-queue-awaiting className="rounded-card border border-line bg-surface p-4">
          <h2 className="font-display text-[16px] font-semibold tracking-tight">
            En attente de réponse <span className="font-normal text-muted">({awaiting.length})</span>
          </h2>
          <ul className="mt-1 divide-y divide-line-2">
            {awaiting.map((line) => (
              <Row key={line.id} line={line} onChanged={onChanged} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
