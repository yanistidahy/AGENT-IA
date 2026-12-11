"use client";

import { useState } from "react";
import { ContactPicker } from "@/components/contacts/contact-picker";
import type { ContactPickerOption } from "@/lib/domain/contact-picker";
import { BUTTON, FIELD, PRIMARY, send, type Feedback, type QueueLine } from "./shared";

/**
 * **Un commentaire « à coller ».**
 *
 * L'utilisateur colle le lien du post et son texte. Le CRM ne charge jamais le
 * lien : il le garde pour le bouton « Copier et ouvrir le post », et c'est le
 * navigateur de l'utilisateur qui l'ouvrira. Le texte, lui, est la seule chose
 * que l'agent lit ; sans lui le serveur refuse, et le formulaire ne masque pas
 * ce refus en grisant le bouton : la cause s'affiche, nommée.
 */
interface CommentFormProps {
  readonly contacts: readonly ContactPickerOption[];
  readonly onCreated: (line: QueueLine | null, feedback: Feedback) => void;
}

export function CommentForm({ contacts, onCreated }: CommentFormProps) {
  const [postUrl, setPostUrl] = useState("");
  const [postText, setPostText] = useState("");
  const [authorId, setAuthorId] = useState<string | null>(null);
  const [authorName, setAuthorName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await send<{ message: string; line: QueueLine | null }>("/api/linkedin/queue/comment", "POST", {
      postUrl,
      postText,
      authorContactId: authorId ?? undefined,
      authorName: authorId === null ? authorName : undefined,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setPostUrl("");
    setPostText("");
    setAuthorId(null);
    setAuthorName("");
    onCreated(result.data.line, { tone: "ok", text: result.data.message });
  };

  return (
    <section data-linkedin-comment-form className="rounded-card border border-line bg-surface p-4">
      <h2 className="font-display text-[16px] font-semibold tracking-tight">Commenter un post</h2>
      <p className="mt-0.5 text-[12.5px] text-muted">
        Collez le lien du post et son texte. L&apos;agent rédige une réaction ; vous la publiez de votre main.
        Un appel au modèle par brouillon.
      </p>
      <div className="mt-3 space-y-3">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-ink">Lien du post</span>
          <input
            data-comment-url
            type="url"
            inputMode="url"
            value={postUrl}
            onChange={(event) => setPostUrl(event.target.value)}
            placeholder="https://www.linkedin.com/posts/…"
            className={FIELD}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-ink">Texte du post</span>
          <textarea
            data-comment-text
            value={postText}
            rows={5}
            onChange={(event) => setPostText(event.target.value)}
            placeholder="Collez ici le texte du post"
            className={FIELD}
          />
        </label>
        <div>
          <span className="mb-1 block text-[12px] font-medium text-ink">Auteur, s&apos;il est dans vos contacts</span>
          <ContactPicker options={contacts} value={authorId} onChange={setAuthorId} emptyLabel="Aucun contact" />
        </div>
        {authorId === null && (
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-ink">Sinon, son nom (facultatif)</span>
            <input
              data-comment-author
              value={authorName}
              onChange={(event) => setAuthorName(event.target.value)}
              className={FIELD}
            />
          </label>
        )}
        {error !== null && (
          <p role="alert" data-comment-error className="rounded-control border border-[#F0C9C2] bg-pulse-l px-3 py-2 text-[12.5px] font-medium text-[#B2311F]">
            {error}
          </p>
        )}
        <button
          type="button"
          data-comment-submit
          disabled={busy}
          onClick={() => void submit()}
          className={`${BUTTON} ${PRIMARY}`}
        >
          {busy ? "Rédaction…" : "Rédiger le commentaire"}
        </button>
      </div>
    </section>
  );
}
