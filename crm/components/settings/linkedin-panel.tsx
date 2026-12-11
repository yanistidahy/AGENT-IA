"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BASE_FORBIDDEN_TERMS } from "@/lib/domain/linkedin-voice";

/**
 * **La section LinkedIn de `/reglages`.**
 *
 * Trois choses s'y règlent, et aucune n'a de valeur décidée à la place de
 * l'utilisateur :
 *
 * 1. **« lemlist n'est plus utilisé »**, décoché par défaut et réversible.
 *    Coché, le CRM n'appelle plus lemlist et n'en parle plus ; l'historique
 *    importé reste, compté à l'identique.
 * 2. **Le plafond quotidien de DM**, **vide** par défaut. Vide veut dire : aucun
 *    brouillon, aucun appel au modèle. Ce n'est pas un zéro déguisé, c'est
 *    l'absence de décision, et c'est l'utilisateur qui la prend.
 * 3. **La voix** : les termes interdits et les exemples, que le serveur applique
 *    à tout texte généré comme à tout texte retouché.
 */
export interface LinkedinPanelState {
  readonly lemlistRetired: boolean;
  readonly dmDailyCap: number | null;
  readonly thanksDays: number;
  readonly dmMaxChars: number;
  readonly forbiddenTerms: string;
  readonly voiceDm: string;
  readonly voiceComment: string;
}

const FIELD =
  "w-full rounded-control border border-line bg-surface px-2.5 py-2 text-[13px] focus:border-brand focus:outline-none";
const LABEL = "mb-1 block text-[12px] font-medium text-ink";
const HINT = "mt-1 text-[12px] text-muted";

function hasMessage(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("error" in value)) return null;
  const { error } = value;
  return typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : null;
}

export function LinkedinPanel({ initial }: { readonly initial: LinkedinPanelState }) {
  const router = useRouter();
  const [retired, setRetired] = useState(initial.lemlistRetired);
  const [cap, setCap] = useState(initial.dmDailyCap === null ? "" : String(initial.dmDailyCap));
  const [thanksDays, setThanksDays] = useState(String(initial.thanksDays));
  const [maxChars, setMaxChars] = useState(String(initial.dmMaxChars));
  const [terms, setTerms] = useState(initial.forbiddenTerms);
  const [voiceDm, setVoiceDm] = useState(initial.voiceDm);
  const [voiceComment, setVoiceComment] = useState(initial.voiceComment);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    setBusy(true);
    setNotice(null);
    let response: Response;
    try {
      response = await fetch("/api/linkedin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lemlistRetired: retired,
          dmDailyCap: cap,
          thanksDays: Number(thanksDays),
          dmMaxChars: Number(maxChars),
          forbiddenTerms: terms,
          voiceDm,
          voiceComment,
        }),
      });
    } catch {
      setBusy(false);
      setNotice({ ok: false, text: "Le serveur est injoignable." });
      return;
    }
    const payload: unknown = await response.json().catch(() => null);
    setBusy(false);
    if (!response.ok) {
      setNotice({ ok: false, text: hasMessage(payload) ?? `Erreur serveur (${response.status}).` });
      return;
    }
    setNotice({
      ok: true,
      text:
        cap.trim() === ""
          ? "Enregistré. Plafond vide : aucun brouillon de DM ne sera préparé."
          : `Enregistré. Au plus ${cap.trim()} brouillons de DM par jour.`,
    });
    // Le panneau lemlist, juste au-dessus, lit le même réglage côté serveur.
    router.refresh();
  };

  return (
    <div data-linkedin-settings className="space-y-4 rounded-card border border-line bg-surface p-4">
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          data-lemlist-retired-toggle
          checked={retired}
          onChange={(event) => setRetired(event.target.checked)}
          className="mt-0.5 size-4 accent-brand"
        />
        <span>
          <span className="block text-[13px] font-semibold text-ink">lemlist n&apos;est plus utilisé</span>
          <span className={HINT}>
            Coché : le relevé périodique et le webhook n&apos;appellent plus lemlist, plus aucune alerte lemlist, et
            un contact « actif dans lemlist » peut être inscrit dans une campagne du CRM. L&apos;historique importé
            reste et reste compté à l&apos;identique. Décocher rétablit tout.
          </span>
        </span>
      </label>

      <div className="grid gap-4 sm:grid-cols-3">
        <label className="block">
          <span className={LABEL}>Plafond quotidien de DM</span>
          <input
            data-linkedin-cap
            inputMode="numeric"
            value={cap}
            onChange={(event) => setCap(event.target.value)}
            placeholder="vide"
            className={FIELD}
          />
          <span className={HINT}>Vide : aucun brouillon, aucun appel au modèle. C&apos;est vous qui fixez la valeur.</span>
        </label>
        <label className="block">
          <span className={LABEL}>Remercier une relation de moins de (jours)</span>
          <input
            data-linkedin-thanks
            inputMode="numeric"
            value={thanksDays}
            onChange={(event) => setThanksDays(event.target.value)}
            className={FIELD}
          />
          <span className={HINT}>En dessous, le DM commence par remercier de la connexion.</span>
        </label>
        <label className="block">
          <span className={LABEL}>Longueur maximale d&apos;un DM (caractères)</span>
          <input
            data-linkedin-maxchars
            inputMode="numeric"
            value={maxChars}
            onChange={(event) => setMaxChars(event.target.value)}
            className={FIELD}
          />
        </label>
      </div>

      <label className="block">
        <span className={LABEL}>Vos termes interdits, un par ligne</span>
        <textarea
          data-linkedin-terms
          rows={3}
          value={terms}
          onChange={(event) => setTerms(event.target.value)}
          className={FIELD}
          placeholder="Par exemple le nom d'une marque ou d'un client"
        />
        <span className={HINT}>
          Toujours interdits, en plus des vôtres : {BASE_FORBIDDEN_TERMS.join(", ")}, tout client du CRM, les liens et
          le tiret long. Un texte qui en contient un n&apos;est jamais présenté comme prêt.
        </span>
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={LABEL}>Votre voix en DM : consignes et exemples</span>
          <textarea
            data-linkedin-voice-dm
            rows={5}
            value={voiceDm}
            onChange={(event) => setVoiceDm(event.target.value)}
            className={FIELD}
            placeholder="Collez ici des messages que vous avez réellement écrits"
          />
        </label>
        <label className="block">
          <span className={LABEL}>Votre voix en commentaire : consignes et exemples</span>
          <textarea
            data-linkedin-voice-comment
            rows={5}
            value={voiceComment}
            onChange={(event) => setVoiceComment(event.target.value)}
            className={FIELD}
          />
        </label>
      </div>
      <p className={HINT}>
        Règles fixes, vérifiées par le serveur : DM court, vouvoiement sauf fiche marquée « tutoiement », jamais Aura
        Flow AI, produit ni démo dans un premier message, fin par « À bientôt » ; commentaire de 1 à 3 phrases, sans
        lien ni hashtag.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          data-linkedin-save
          disabled={busy}
          onClick={() => void save()}
          className="rounded-control bg-brand px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-brand-d disabled:opacity-50"
        >
          {busy ? "Enregistrement…" : "Enregistrer"}
        </button>
        {notice !== null && (
          <span
            role="status"
            data-linkedin-notice={notice.ok ? "ok" : "error"}
            className={`text-[12.5px] font-medium ${notice.ok ? "text-win-d" : "text-[#B2311F]"}`}
          >
            {notice.text}
          </span>
        )}
      </div>
    </div>
  );
}
