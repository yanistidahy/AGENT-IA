"use client";

import { useState } from "react";
import { BUTTON, PRIMARY, QUIET, copyNow, type QueueLine } from "./shared";

/**
 * **Les gestes d'une ligne.**
 *
 * « Copier et ouvrir » est un **lien**, pas un bouton qui appelle
 * `window.open` : sur un téléphone, une fenêtre ouverte après coup est bloquée
 * comme une publicité, un lien suivi par un doigt ne l'est jamais. Le lien
 * ouvre le profil (ou le post) dans un nouvel onglet ; le CRM, lui, ne charge
 * jamais cette adresse.
 */
interface LineGesturesProps {
  readonly line: QueueLine;
  /** Le texte **affiché**, celui que la copie emporte. */
  readonly text: string;
  readonly dirty: boolean;
  readonly busy: string | null;
  readonly onAct: (action: "sent" | "skip" | "regenerate" | "published" | "api") => void;
  readonly onVerify: () => void;
  readonly onReply: () => void;
}

export function LineGestures({ line, text, dirty, busy, onAct, onVerify, onReply }: LineGesturesProps) {
  const [copied, setCopied] = useState(false);
  const isDm = line.kind === "dm";
  const target = isDm ? line.profileUrl : line.postUrl;
  const ready = line.draftState === "ready" && !dirty;
  const pending = line.draftState === "pending";
  // Réclamée ou incertaine après un appel à l'API : seuls « Publié » et
  // « Passer » restent, et rien ne se régénère ni ne se recopie.
  const apiPending = line.state === "posting" || line.state === "uncertain";
  const locked = busy !== null || pending || line.state === "posting";

  const copy = () => setCopied(copyNow(text));

  return (
    <div className="mt-3 space-y-2">
      {apiPending ? null : dirty ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-gesture="verify"
            disabled={locked}
            onClick={onVerify}
            className={`${BUTTON} ${PRIMARY}`}
          >
            {busy === "verify" ? "Vérification…" : "Vérifier le texte"}
          </button>
          <span className="text-[12px] text-muted">
            Texte modifié : il est relu par le serveur avant de pouvoir être copié. Aucun appel au modèle.
          </span>
        </div>
      ) : ready ? (
        <div className="flex flex-wrap items-center gap-2">
          {target === "" ? (
            <button type="button" data-gesture="copy" onClick={copy} className={`${BUTTON} ${PRIMARY}`}>
              Copier le texte
            </button>
          ) : (
            <a
              data-gesture="copy-open"
              href={target}
              target="_blank"
              rel="noopener noreferrer"
              onClick={copy}
              className={`${BUTTON} ${PRIMARY}`}
            >
              {isDm ? "Copier et ouvrir" : "Copier et ouvrir le post"}
            </a>
          )}
          {copied && (
            <span role="status" data-copied className="text-[12.5px] font-medium text-win-d">
              Texte copié.
            </span>
          )}
          {target === "" && (
            <span className="text-[12px] text-muted">
              La fiche ne porte pas d&apos;adresse LinkedIn : ouvrez le profil vous-même.
            </span>
          )}
        </div>
      ) : (
        <p data-line-not-ready className="text-[12.5px] text-muted">
          {pending
            ? "Rédaction en cours…"
            : "Ce brouillon n'est pas prêt : corrigez le texte, ou régénérez-le. Il ne se copie pas tant qu'il enfreint une règle."}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {isDm ? (
          <button
            type="button"
            data-gesture="sent"
            disabled={locked || dirty}
            onClick={() => onAct("sent")}
            className={`${BUTTON} ${QUIET}`}
          >
            {busy === "sent" ? "…" : "Envoyé"}
          </button>
        ) : (
          <button
            type="button"
            data-gesture="published"
            disabled={locked || dirty}
            onClick={() => onAct("published")}
            className={`${BUTTON} ${QUIET}`}
          >
            {busy === "published" ? "…" : "Publié"}
          </button>
        )}
        <button
          type="button"
          data-gesture="skip"
          disabled={busy !== null}
          onClick={() => onAct("skip")}
          className={`${BUTTON} ${QUIET}`}
        >
          Passer
        </button>
        {!apiPending && (
          <button
            type="button"
            data-gesture="regenerate"
            disabled={locked}
            onClick={() => onAct("regenerate")}
            className={`${BUTTON} ${QUIET}`}
            title="Un appel de plus au modèle"
          >
            {busy === "regenerate" ? "Rédaction…" : "Régénérer (1 appel de plus)"}
          </button>
        )}
        {isDm && line.contactId !== null && (
          <button type="button" data-gesture="replied" disabled={busy !== null} onClick={onReply} className={`${BUTTON} ${QUIET}`}>
            A répondu
          </button>
        )}
      </div>
      {isDm && (
        <p className="text-[12px] text-muted">
          « Envoyé » compte ce message au Pilotage : ne l&apos;ajoutez pas une seconde fois au compteur manuel.
          {line.calls > 1 ? ` ${line.calls} appels au modèle pour cette ligne.` : ""}
        </p>
      )}
    </div>
  );
}
