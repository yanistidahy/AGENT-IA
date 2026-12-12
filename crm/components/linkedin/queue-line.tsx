"use client";

import { useEffect, useState } from "react";
import { Tag } from "@/components/ui/primitives";
import { ReplyForm } from "./reply-form";
import { LineGestures } from "./line-gestures";
import { ApiPublish, type ApiState } from "./api-publish";
import { FIELD, send, type Feedback, type QueueLine } from "./shared";

/**
 * **Une ligne de la file** : qui, pourquoi, le texte, et les gestes.
 *
 * Deux règles tiennent tout le composant.
 *
 * 1. **On ne copie que ce que le serveur a vérifié.** « Copier et ouvrir »
 *    n'existe que si le brouillon est « Prêt » *et* que le texte à l'écran est
 *    exactement celui enregistré. Dès qu'on tape, le bouton cède la place à
 *    « Vérifier le texte » : le serveur relit avec les mêmes règles que pour le
 *    modèle, renvoie le texte corrigé, et c'est ce texte qui remplace la saisie.
 *    Ce qu'on copie est donc toujours ce qu'on lit.
 * 2. **Le serveur est la seule mémoire.** Chaque geste rend la ligne telle
 *    qu'elle est en base ; l'écran la remplace, il ne la devine pas.
 */
interface QueueLineCardProps {
  readonly line: QueueLine;
  readonly api: ApiState;
  readonly onChanged: (line: QueueLine | null, feedback: Feedback) => void;
}

type Action = "sent" | "skip" | "regenerate" | "published" | "api";

function tone(state: QueueLine["draftState"]) {
  if (state === "ready") return "win" as const;
  if (state === "pending") return "mute" as const;
  return "gold" as const;
}

export function QueueLineCard({ line, api, onChanged }: QueueLineCardProps) {
  const [text, setText] = useState(line.text);
  const [busy, setBusy] = useState<Action | "verify" | null>(null);
  const [replying, setReplying] = useState(false);

  // Le serveur a rendu un nouveau texte (vérification, régénération) : il
  // remplace la saisie, pour que l'écran et la base disent la même chose.
  useEffect(() => setText(line.text), [line.text]);

  const dirty = text !== line.text;
  const isDm = line.kind === "dm";

  const act = async (action: Action) => {
    if (busy !== null) return;
    setBusy(action);
    const result = await send<{ message: string; line: QueueLine | null }>(
      `/api/linkedin/queue/${line.id}`,
      "POST",
      { action },
    );
    setBusy(null);
    if (result.ok) onChanged(result.data.line, { tone: "ok", text: result.data.message });
    else onChanged(line, { tone: "error", text: result.message });
  };

  const verify = async () => {
    if (busy !== null) return;
    setBusy("verify");
    const result = await send<{ message: string; line: QueueLine | null }>(
      `/api/linkedin/queue/${line.id}`,
      "PATCH",
      { text },
    );
    setBusy(null);
    if (result.ok) onChanged(result.data.line, { tone: "ok", text: result.data.message });
    else onChanged(line, { tone: "error", text: result.message });
  };

  return (
    <article
      data-linkedin-line={line.id}
      data-kind={line.kind}
      data-draft-state={line.draftState}
      className="rounded-card border border-line bg-surface p-4"
    >
      <header className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold text-ink" data-line-person>
            {line.person === "" ? (isDm ? "Fiche sans nom" : "Auteur non précisé") : line.person}
          </p>
          <p className="text-[12.5px] text-muted">
            {[line.title, line.company].filter((part) => part !== "").join(" · ") ||
              (isDm ? "Société non renseignée" : "Commentaire sur un post")}
          </p>
        </div>
        <span className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Tag tone={isDm ? "violet" : "sky"}>{isDm ? "DM" : "Commentaire"}</Tag>
          <span data-line-draft>
            <Tag tone={tone(line.draftState)}>{line.draftLabel}</Tag>
          </span>
        </span>
      </header>

      <p className="mt-2 text-[12.5px] text-muted" data-line-reason>
        <b className="font-semibold text-ink">Pourquoi :</b> {line.reasonText}
        {isDm && line.tutoiement ? " · tutoiement" : ""}
      </p>

      {!isDm && line.postText !== "" && (
        <details className="mt-2 text-[12.5px] text-muted">
          <summary className="min-h-11 cursor-pointer content-center font-medium text-brand-d">
            Relire le post collé
          </summary>
          <p className="whitespace-pre-line rounded-control bg-surface-2 p-2.5">{line.postText}</p>
        </details>
      )}

      <label className="mt-3 block">
        <span className="sr-only">Texte du {isDm ? "message" : "commentaire"}</span>
        <textarea
          data-line-text
          value={text}
          rows={isDm ? 7 : 4}
          disabled={line.draftState === "pending"}
          onChange={(event) => setText(event.target.value)}
          className={FIELD}
        />
      </label>

      {line.issues.length > 0 && (
        <ul data-line-issues className="mt-2 space-y-1 rounded-control border border-[#E8C37A] bg-gold-l p-2.5 text-[12.5px] text-gold-d">
          {line.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {line.apiDetail !== "" && (
        <p data-line-api-detail className="mt-2 rounded-control border border-[#E8C37A] bg-gold-l p-2.5 text-[12.5px] text-gold-d">
          {line.apiDetail}
        </p>
      )}
      {line.corrections.length > 0 && (
        <p data-line-corrections className="mt-2 text-[12px] text-muted">
          Corrigé par le serveur : {line.corrections.join(" ; ")}.
        </p>
      )}

      {replying && line.contactId !== null ? (
        <div className="mt-3">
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
      ) : (
        <>
          <ApiPublish line={line} api={api} dirty={dirty} busy={busy !== null} onPublish={() => void act("api")} />
          <LineGestures
            line={line}
            text={text}
            dirty={dirty}
            busy={busy}
            onAct={(action) => void act(action)}
            onVerify={() => void verify()}
            onReply={() => setReplying(true)}
          />
        </>
      )}
    </article>
  );
}
