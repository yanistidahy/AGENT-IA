"use client";

import { useState } from "react";
import { LINKEDIN_REPLY_CHOICES, type LinkedinReplyCategory } from "@/lib/domain/linkedin-queue";
import { BUTTON, FIELD, PRIMARY, QUIET, send } from "./shared";

/**
 * **« A répondu »** : la réponse, sa catégorie, et rien d'autre.
 *
 * Le même formulaire sert la ligne de la file et la fiche, parce que c'est le
 * même geste et qu'il n'existe qu'une route pour lui. La catégorie est
 * obligatoire : c'est elle que le Pilotage compte, et une réponse non classée
 * se retrouverait dans « à classer » au lieu d'être rangée au moment où on la
 * lit. Le texte est facultatif : on consigne parfois depuis le téléphone, sans
 * recopier le message.
 */
interface ReplyFormProps {
  readonly contactId: string;
  /** La ligne de la file à laquelle la personne répond, quand il y en a une. */
  readonly itemId?: string;
  readonly person: string;
  readonly onDone: (message: string) => void;
  readonly onCancel: () => void;
}

export function ReplyForm({ contactId, itemId, person, onDone, onCancel }: ReplyFormProps) {
  const [category, setCategory] = useState<LinkedinReplyCategory | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (category === null || busy) return;
    setBusy(true);
    setError(null);
    const result = await send<{ message: string }>("/api/linkedin/reply", "POST", {
      contactId,
      itemId,
      text,
      category,
    });
    setBusy(false);
    if (result.ok) onDone(result.data.message);
    else setError(result.message);
  };

  return (
    <div data-linkedin-reply-form className="space-y-3 rounded-control border border-brand bg-brand-l/40 p-3">
      <p className="text-[13px] font-semibold text-ink">Réponse de {person}</p>
      <fieldset>
        <legend className="mb-1.5 text-[12px] text-muted">Catégorie de la réponse (obligatoire)</legend>
        <div className="grid grid-cols-2 gap-2">
          {LINKEDIN_REPLY_CHOICES.map((choice) => (
            <button
              key={choice.category}
              type="button"
              data-reply-category={choice.category}
              aria-pressed={category === choice.category}
              onClick={() => setCategory(choice.category)}
              className={`${BUTTON} ${category === choice.category ? PRIMARY : QUIET}`}
            >
              {choice.label}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="mb-1 block text-[12px] text-muted">Ce qu&apos;elle a répondu (facultatif)</span>
        <textarea
          value={text}
          rows={3}
          onChange={(event) => setText(event.target.value)}
          className={FIELD}
          placeholder="Collez ou résumez la réponse"
        />
      </label>
      <p className="text-[12px] text-muted">
        Enregistrer arrête les séquences email en cours pour cette personne.
      </p>
      {error !== null && (
        <p role="alert" className="text-[12.5px] font-medium text-[#B2311F]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-reply-submit
          disabled={category === null || busy}
          onClick={() => void submit()}
          className={`${BUTTON} ${PRIMARY}`}
        >
          {busy ? "Enregistrement…" : "Enregistrer la réponse"}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className={`${BUTTON} ${QUIET}`}>
          Annuler
        </button>
      </div>
    </div>
  );
}
