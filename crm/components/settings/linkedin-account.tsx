"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { AccountStatus } from "@/lib/api/linkedin-account";

/**
 * **La connexion LinkedIn** (jalon 119) : connecter, voir l'échéance du jeton,
 * lever un arrêt, se déconnecter.
 *
 * L'écran ne voit jamais le jeton : il reçoit `AccountStatus`, qui ne le porte
 * pas. « Connecter » est un lien vers notre propre route, qui renvoie chez
 * LinkedIn : rien ici n'ouvre linkedin.com par le code.
 */

const BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-control px-3.5 text-[13px] font-semibold transition-colors disabled:opacity-50";

const RETURNS: Record<string, string> = {
  connected: "LinkedIn est connecté.",
  denied: "Connexion refusée sur LinkedIn.",
  state: "Retour refusé : l'état de sécurité ne correspond pas (lien expiré, ou ouvert dans un autre navigateur). Relancez « Connecter LinkedIn ».",
  failed: "La connexion n'a pas abouti.",
  missing: "La connexion ne peut pas démarrer : des variables manquent sur Railway (voir ci-dessous).",
};

function frDate(iso: string | null): string {
  if (iso === null) return "";
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" }).format(new Date(iso));
}

interface Props {
  readonly status: AccountStatus;
  /** Le retour de LinkedIn, lu dans l'adresse de la page. */
  readonly returned: { readonly code: string; readonly message: string } | null;
}

export function LinkedinAccountPanel({ status, returned }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(
    returned === null
      ? null
      : {
          ok: returned.code === "connected",
          text: [RETURNS[returned.code] ?? "Retour de LinkedIn inattendu.", returned.message].filter(Boolean).join(" "),
        },
  );

  const act = async (method: "DELETE" | "PATCH") => {
    setBusy(true);
    const response = await fetch("/api/linkedin/oauth", {
      method,
      headers: method === "PATCH" ? { "Content-Type": "application/json" } : undefined,
      body: method === "PATCH" ? JSON.stringify({ clearHalt: true }) : undefined,
    }).catch(() => null);
    const payload: unknown = await response?.json().catch(() => null);
    setBusy(false);
    const message =
      typeof payload === "object" && payload !== null && "message" in payload && typeof payload.message === "string"
        ? payload.message
        : "Le serveur n'a pas répondu.";
    setNotice({ ok: response?.ok === true, text: message });
    router.refresh();
  };

  const expiryTone =
    status.expiry === "expired" ? "text-danger" : status.expiry === "soon" ? "text-gold-d" : "text-closed";

  return (
    <div data-linkedin-account className="mb-5 rounded-card border border-line bg-surface p-4">
      <h3 className="text-[14px] font-semibold text-ink">Connexion à LinkedIn (API officielle)</h3>
      <p className="mt-1 text-[12.5px] text-muted">
        Sert à publier un commentaire <b>prêt</b> de la file, par l&apos;API de LinkedIn, d&apos;un clic. Aucun post
        n&apos;est publié, aucun DM n&apos;est envoyé, le fil d&apos;actualité n&apos;est pas lu : LinkedIn ne
        l&apos;autorise pas.
      </p>

      {notice !== null && (
        <p
          role="status"
          data-linkedin-account-notice={notice.ok ? "ok" : "error"}
          className={`mt-3 rounded-control px-3 py-2 text-[12.5px] ${notice.ok ? "bg-win-l text-win-d" : "bg-gold-l text-gold-d"}`}
        >
          {notice.text}
        </p>
      )}

      {status.missing.length > 0 && (
        <p data-linkedin-missing className="mt-3 text-[12.5px] text-gold-d">
          À poser sur Railway avant de connecter : {status.missing.join(", ")}.
        </p>
      )}

      {status.redirectUri !== "" && (
        <p className="mt-3 text-[12px] text-muted">
          Adresse de retour à déclarer dans l&apos;application LinkedIn (onglet Auth, « Authorized redirect URLs ») :{" "}
          <code data-linkedin-redirect className="break-all rounded bg-surface-2 px-1 py-0.5 text-ink">
            {status.redirectUri}
          </code>
        </p>
      )}

      {status.connected ? (
        <div className="mt-3 space-y-1.5 text-[13px]" data-linkedin-connected>
          <p>
            Connecté : <b data-linkedin-member>{status.memberName === "" ? "membre sans nom rendu" : status.memberName}</b>
            {status.connectedAt !== null ? `, depuis le ${frDate(status.connectedAt)}` : ""}.
          </p>
          <p className={expiryTone} data-linkedin-expiry={status.expiry ?? ""}>
            {status.expiry === "expired"
              ? "Le jeton a expiré : reconnectez LinkedIn."
              : `Le jeton expire le ${frDate(status.expiresAt)} (dans ${status.daysLeft} jour${status.daysLeft === 1 ? "" : "s"}).${
                  status.expiry === "soon" ? " Reconnectez avant : LinkedIn ne donne pas de jeton de renouvellement." : ""
                }`}
          </p>
          {!status.canComment && (
            <p className="text-gold-d">LinkedIn n&apos;a pas accordé w_member_social : ajoutez « Share on LinkedIn » à l&apos;application.</p>
          )}
          {status.unreadable && <p className="text-gold-d">Le jeton stocké ne s&apos;ouvre plus : reconnectez LinkedIn.</p>}
          {status.halt !== null && (
            <div data-linkedin-halt={status.halt.reason} className="rounded-control border border-[#E8C37A] bg-gold-l p-2.5 text-[12.5px] text-gold-d">
              <p className="font-semibold">Arrêt : {status.halt.label}. Plus rien ne part.</p>
              <p className="mt-0.5">{status.halt.detail}</p>
            </div>
          )}
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-closed" data-linkedin-disconnected>
          Non connecté.
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {status.missing.length === 0 && (
          <a data-linkedin-connect href="/api/linkedin/oauth/start" className={`${BUTTON} bg-brand text-white hover:bg-brand-d`}>
            {status.connected ? "Reconnecter LinkedIn" : "Connecter LinkedIn"}
          </a>
        )}
        {status.halt !== null && (
          <button type="button" data-linkedin-clear-halt disabled={busy} onClick={() => void act("PATCH")} className={`${BUTTON} border border-line bg-surface text-ink hover:bg-surface-2`}>
            Lever l&apos;arrêt
          </button>
        )}
        {status.connected && (
          <button type="button" data-linkedin-disconnect disabled={busy} onClick={() => void act("DELETE")} className={`${BUTTON} border border-line bg-surface text-ink hover:bg-surface-2`}>
            Déconnecter
          </button>
        )}
      </div>
      {status.connected && (
        <p className="mt-2 text-[12px] text-muted">
          « Déconnecter » efface le jeton du CRM. Pour retirer aussi l&apos;autorisation chez LinkedIn : Préférences,
          Confidentialité des données, Services autorisés.
        </p>
      )}
    </div>
  );
}
