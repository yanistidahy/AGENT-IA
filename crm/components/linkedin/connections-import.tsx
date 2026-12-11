"use client";

import { useRef, useState } from "react";
import type { ImportReport } from "@/lib/api/linkedin-import";
import { BUTTON, QUIET, send, shortDate } from "./shared";

/**
 * **L'import des relations LinkedIn.**
 *
 * Le fichier est le CSV « Connections » de l'export de données officiel, que
 * l'utilisateur télécharge lui-même depuis ses paramètres LinkedIn. Il est lu
 * dans le navigateur et envoyé tel quel : le serveur ignore les lignes de
 * notes du début, reconnaît les fiches par l'adresse LinkedIn puis par l'email,
 * crée les absentes, et **liste les correspondances ambiguës sans jamais
 * fusionner**. Le rapport dit chaque compte : un import qui répondrait
 * seulement « terminé » ne permettrait pas de savoir s'il a fait quelque chose.
 */
export interface ConnectionsState {
  readonly total: number;
  readonly linked: number;
  readonly lastImportAt: string | null;
  readonly ambiguous: readonly { readonly id: string; readonly name: string; readonly url: string; readonly detail: string }[];
}

interface ConnectionsImportProps {
  readonly initial: ConnectionsState;
  readonly onImported: () => void;
}

export function ConnectionsImport({ initial, onImported }: ConnectionsImportProps) {
  const [overview, setOverview] = useState(initial);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    const fresh = await send<ConnectionsState>("/api/linkedin/connections", "GET");
    if (fresh.ok) setOverview(fresh.data);
  };

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    setReport(null);
    const csv = await file.text();
    const result = await send<ImportReport>("/api/linkedin/connections", "POST", { csv });
    setBusy(false);
    if (input.current !== null) input.current.value = "";
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setReport(result.data);
    await refresh();
    onImported();
  };

  const erase = async () => {
    setBusy(true);
    const result = await send<{ deleted: number }>("/api/linkedin/connections", "DELETE");
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setReport(null);
    await refresh();
  };

  return (
    <section data-linkedin-import className="rounded-card border border-line bg-surface p-4">
      <h2 className="font-display text-[16px] font-semibold tracking-tight">Relations LinkedIn</h2>
      <p className="mt-0.5 text-[12.5px] text-muted" data-connections-overview>
        {overview.total === 0
          ? "Aucune relation importée."
          : `${overview.total} relations importées, dont ${overview.linked} rattachées à une fiche. Dernier import le ${shortDate(overview.lastImportAt)}.`}
      </p>
      <p className="mt-2 text-[12.5px] text-muted">
        Fichier attendu : <b className="font-semibold text-ink">Connections.csv</b>, tiré de l&apos;export de données
        de votre compte LinkedIn. Aucune page LinkedIn n&apos;est lue par le CRM.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className={`${BUTTON} ${QUIET} cursor-pointer`}>
          {busy ? "Import en cours…" : "Choisir le fichier Connections.csv"}
          <input
            ref={input}
            data-connections-file
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) void upload(file);
            }}
          />
        </label>
        {overview.total > 0 &&
          (confirming ? (
            <>
              <button type="button" data-connections-erase-confirm disabled={busy} onClick={() => void erase()} className={`${BUTTON} border border-[#F0C9C2] text-[#B2311F] hover:bg-pulse-l`}>
                Confirmer l&apos;effacement
              </button>
              <button type="button" onClick={() => setConfirming(false)} className={`${BUTTON} ${QUIET}`}>
                Annuler
              </button>
            </>
          ) : (
            <button type="button" data-connections-erase onClick={() => setConfirming(true)} className={`${BUTTON} ${QUIET}`}>
              Effacer les relations importées
            </button>
          ))}
      </div>
      {confirming && (
        <p className="mt-2 text-[12.5px] text-muted">
          Efface la copie de l&apos;export ({overview.total} lignes). Les fiches contacts restent, avec leur historique.
        </p>
      )}

      {error !== null && (
        <p role="alert" data-connections-error className="mt-3 rounded-control border border-[#F0C9C2] bg-pulse-l px-3 py-2 text-[12.5px] font-medium text-[#B2311F]">
          {error}
        </p>
      )}

      {report !== null && (
        <dl data-connections-report className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 rounded-control bg-surface-2 p-3 text-[12.5px] sm:grid-cols-3">
          {(
            [
              ["Lignes lues", report.total, "total"],
              ["Reconnues par l'adresse LinkedIn", report.matchedUrl, "matchedUrl"],
              ["Reconnues par l'email", report.matchedEmail, "matchedEmail"],
              ["Fiches créées", report.created, "created"],
              ["Déjà importées", report.alreadyKnown, "alreadyKnown"],
              ["Ambiguës (non fusionnées)", report.ambiguous.length, "ambiguous"],
              ["Lignes de notes ignorées", report.notes, "notes"],
              ["Sans adresse LinkedIn", report.withoutUrl, "withoutUrl"],
              ["Dates illisibles", report.unreadableDates, "unreadableDates"],
              ["Fiche supprimée depuis", report.detached, "detached"],
            ] as const
          ).map(([label, value, key]) => (
            <div key={key} className="flex items-baseline justify-between gap-2">
              <dt className="text-muted">{label}</dt>
              <dd data-report={key} className="font-semibold text-ink tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {overview.ambiguous.length > 0 && (
        <div data-connections-ambiguous className="mt-3">
          <p className="text-[12.5px] font-semibold text-ink">
            {overview.ambiguous.length} correspondance{overview.ambiguous.length > 1 ? "s" : ""} ambiguë
            {overview.ambiguous.length > 1 ? "s" : ""} : rien n&apos;a été fusionné
          </p>
          <ul className="mt-1 space-y-1 text-[12.5px] text-muted">
            {overview.ambiguous.map((row) => (
              <li key={row.id}>
                <b className="font-semibold text-ink">{row.name === "" ? "Sans nom" : row.name}</b> · {row.detail}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
