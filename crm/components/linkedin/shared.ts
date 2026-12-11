import type { QueueLine, QueueView } from "@/lib/api/linkedin-queue";

/**
 * Ce que partagent les écrans de la file LinkedIn : les formes, deux classes,
 * et **le seul geste de copie du produit**.
 */

export type { QueueLine, QueueView };

/** 44 px partout : la file se traite au téléphone, pouce compris. */
export const BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-control px-3.5 text-[13px] font-semibold transition-colors disabled:opacity-50";

export const FIELD =
  "w-full rounded-control border border-line bg-surface px-3 py-2.5 text-[14px] leading-relaxed focus:border-brand focus:outline-none";

export const PRIMARY = "bg-brand text-white hover:bg-brand-d";
export const QUIET = "border border-line bg-surface text-ink hover:bg-surface-2";

export type Feedback = { readonly tone: "ok" | "error"; readonly text: string } | null;

function hasMessage(value: unknown): value is { message: string } {
  return typeof value === "object" && value !== null && "message" in value && typeof value.message === "string";
}

function errorMessage(value: unknown, status: number): string {
  if (typeof value === "object" && value !== null && "error" in value && hasMessage(value.error)) {
    return value.error.message;
  }
  return `Erreur serveur (${status}).`;
}

export type Sent<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly message: string };

/**
 * Un aller-retour JSON, sans garde de forme : les réponses viennent de nos
 * propres routes, et le type est celui que le service exporte.
 */
export async function send<T>(url: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown): Promise<Sent<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, message: "Le serveur est injoignable. Vérifiez votre connexion." };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, message: errorMessage(payload, response.status) };
  return { ok: true, data: payload as T };
}

/**
 * **Copier, de façon synchrone.**
 *
 * « Copier et ouvrir » est un lien : le navigateur ouvre l'onglet dans le même
 * geste, et la page perd le focus aussitôt. Une copie qui attendrait une
 * promesse arriverait après, et `navigator.clipboard` refuse d'écrire depuis un
 * document qui n'a plus le focus. La copie par zone de texte est synchrone :
 * elle a fini avant que l'onglet ne s'ouvre. L'API moderne est tentée en plus,
 * parce qu'elle est la seule qui marche dans certains navigateurs mobiles.
 */
export function copyNow(text: string): boolean {
  let copied = false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    copied = document.execCommand("copy");
    document.body.removeChild(area);
  } catch {
    copied = false;
  }
  try {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    copied = copied || navigator.clipboard !== undefined;
  } catch {
    // Contexte non sécurisé : la copie synchrone a déjà fait le travail, ou pas.
  }
  return copied;
}

export function shortDate(iso: string | null): string {
  if (iso === null) return "";
  return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" }).format(
    new Date(iso),
  );
}
