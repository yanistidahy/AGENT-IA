"use client";

import { useState } from "react";
import { BUTTON, PRIMARY, QUIET, type QueueLine } from "./shared";

/**
 * **« Publier par l'API LinkedIn »** (jalon 119), pour un commentaire prêt.
 *
 * Deux gestes, parce que le commentaire part **publiquement, sous le nom de
 * l'utilisateur** : le premier montre ce qui va se passer, le second publie.
 * Quand l'API n'est pas utilisable, le bouton n'existe pas et la raison est
 * écrite ; la copie à la main reste toujours possible à côté.
 */

/** Ce que la file sait de la connexion : de quoi décider, jamais le jeton. */
export interface ApiState {
  readonly connected: boolean;
  readonly ready: boolean;
  readonly blocked: string;
  readonly expiry: "ok" | "soon" | "expired" | null;
  readonly daysLeft: number | null;
  readonly haltLabel: string;
}

interface Props {
  readonly line: QueueLine;
  readonly api: ApiState;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onPublish: () => void;
}

export function ApiPublish({ line, api, dirty, busy, onPublish }: Props) {
  const [confirming, setConfirming] = useState(false);
  if (line.kind !== "comment" || line.state !== "open" || !api.connected) return null;
  if (line.draftState !== "ready" || dirty) return null;

  if (!api.ready) {
    return (
      <p data-api-blocked className="text-[12px] text-muted">
        Publication par l&apos;API indisponible : {api.blocked}
      </p>
    );
  }

  if (!confirming) {
    return (
      <button type="button" data-gesture="api" disabled={busy} onClick={() => setConfirming(true)} className={`${BUTTON} ${QUIET}`}>
        Publier par l&apos;API LinkedIn…
      </button>
    );
  }

  return (
    <div data-api-confirm className="rounded-control border border-line bg-surface-2 p-3 text-[12.5px]">
      <p className="text-ink">
        Ce texte part <b>maintenant</b>, en public, sous votre nom, sous ce post. Une seule tentative : si LinkedIn ne
        répond pas clairement, rien n&apos;est retenté.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          data-gesture="api-confirm"
          disabled={busy}
          onClick={() => {
            setConfirming(false);
            onPublish();
          }}
          className={`${BUTTON} ${PRIMARY}`}
        >
          {busy ? "Publication…" : "Publier ce commentaire"}
        </button>
        <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={`${BUTTON} ${QUIET}`}>
          Annuler
        </button>
      </div>
    </div>
  );
}
