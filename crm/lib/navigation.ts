import type { IconName } from "@/components/ui/icon";

/**
 * Structure de navigation du CRM — source unique.
 *
 * Le rail *et* les cartes de la page d'accueil lisent cette liste. Avant, chacun
 * portait la sienne : livrer un écran demandait deux modifications, et en oublier
 * une laissait l'accueil parler d'un produit qui n'existait plus.
 *
 * `href: null` signale un écran non encore livré : il reste visible pour que la
 * structure du produit soit lisible, mais inerte, sans lien mort vers une 404.
 * Rien ne peut deviner qu'un écran est livré — c'est un jugement, pas un fait
 * mesurable. Mais il n'y a plus qu'un seul endroit où le déclarer.
 */

export interface NavEntry {
  readonly label: string;
  readonly href: string | null;
  readonly icon: IconName;
  /** Phrase affichée sur la carte d'accueil. */
  readonly desc: string;
}

export interface NavGroup {
  readonly title: string;
  readonly entries: readonly NavEntry[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    // Nommé « Pilotage » jusqu'au jalon 109, où ce mot est devenu le nom d'un
    // écran : deux « Pilotage » dans le même rail auraient fait chercher.
    title: "Le travail du jour",
    entries: [
      {
        label: "Accueil",
        href: "/",
        icon: "dash",
        desc: "État de la base et raccourcis.",
      },
      {
        label: "Pipeline",
        href: "/pipeline",
        icon: "pipe",
        desc: "Kanban glisser-déposer, fluxbar en tête.",
      },
      {
        label: "Campagnes",
        href: "/campagnes",
        icon: "mail",
        desc: "Une boîte, une sélection, une séquence — et l'entonnoir de chacune.",
      },
      {
        label: "Départs du jour",
        href: "/departs",
        icon: "mail",
        desc: "Les emails de séquence à valider ce matin, un geste par ligne.",
      },
      {
        label: "Tâches",
        href: "/taches",
        icon: "task",
        desc: "Relances et échéances, groupées par urgence.",
      },
    ],
  },
  {
    title: "Données",
    entries: [
      {
        label: "Affaires",
        href: "/affaires",
        icon: "deal",
        desc: "Liste filtrable, tri, fiche détaillée.",
      },
      {
        label: "Contacts",
        href: "/contacts",
        icon: "people",
        desc: "Recherche, cycle de vie, import et export CSV.",
      },
      {
        label: "Clients",
        href: "/clients",
        icon: "people",
        desc: "Portefeuille signé : CA par client, dernière interaction.",
      },
      {
        label: "Sociétés",
        href: "/societes",
        icon: "build",
        desc: "Cartes, pipeline ouvert et chiffre d'affaires signé.",
      },
    ],
  },
  {
    title: "Analyse",
    entries: [
      {
        label: "Pilotage",
        href: "/pilotage",
        icon: "chart",
        desc: "Messages, réponses, démos : un seul tableau de bord, sur un seul journal.",
      },
      {
        label: "Emails",
        href: "/emails",
        icon: "mail",
        desc: "Ce qui est parti, et qui n'a pas encore répondu.",
      },
      {
        label: "Réglages",
        href: "/reglages",
        icon: "gear",
        desc: "Étapes, listes, seuils d'alerte, sauvegarde.",
      },
    ],
  },
  /**
   * Le conseil n'est plus une entrée de navigation mais **les agents
   * eux-mêmes**, rendus par le rail depuis la base (voir `components/nav/rail.tsx`).
   *
   * Ils ne figurent donc pas ici : ce fichier décrit des écrans, et un agent
   * n'est pas un écran — cliquer sur lui ouvre un panneau par-dessus celui qu'on
   * regarde, sans naviguer. `/conseil` reste joignable depuis le panneau, pour
   * la vue pleine largeur.
   */
];

/** Le groupe des agents, rendu à part parce que ses entrées viennent de la base. */
/**
 * **L'entrée du copilote LinkedIn**, hors de `NAV_GROUPS`.
 *
 * Elle n'existe que derrière `LINKEDIN_COPILOT_ENABLED` : la laisser dans la
 * liste statique l'afficherait, interrupteur coupé, comme un lien vers une 404.
 * Le serveur lit le drapeau et le passe au rail ; `navGroups` la glisse alors
 * après « Départs du jour », parce que c'est une file du matin comme elle.
 */
export const LINKEDIN_ENTRY: NavEntry = {
  label: "LinkedIn",
  href: "/linkedin",
  icon: "linkedin",
  desc: "La file du jour : DM à envoyer de votre main, commentaires à coller.",
};

/**
 * **L'entrée de la machine d'acquisition (jalon 120)**, derrière
 * `ACQUISITION_ENABLED`, pour la même raison que LinkedIn : interrupteur coupé,
 * un lien vers une 404 serait pire que pas de lien. Elle se glisse après
 * « Départs du jour » (et après LinkedIn quand il est là) : ce sont les trois
 * files du matin.
 */
export const ACQUISITION_ENTRY: NavEntry = {
  label: "Acquisition",
  href: "/acquisition",
  icon: "bot",
  desc: "Les agents planifiés : inscriptions et appels à valider, rapport du matin.",
};

export function navGroups(options: {
  readonly linkedin: boolean;
  readonly acquisition?: boolean;
}): readonly NavGroup[] {
  const extra = [
    ...(options.linkedin ? [LINKEDIN_ENTRY] : []),
    ...(options.acquisition === true ? [ACQUISITION_ENTRY] : []),
  ];
  if (extra.length === 0) return NAV_GROUPS;
  return NAV_GROUPS.map((group, index) => {
    if (index !== 0) return group;
    const entries = [...group.entries];
    const after = entries.findIndex((entry) => entry.href === "/departs");
    entries.splice(after === -1 ? entries.length : after + 1, 0, ...extra);
    return { ...group, entries };
  });
}

export const COUNCIL_TITLE = "Conseil";

/** Écrans livrés, hors accueil : ce que les cartes de la page d'accueil proposent. */
export function shippedEntries(): NavEntry[] {
  return NAV_GROUPS.flatMap((group) => group.entries).filter(
    (entry) => entry.href !== null && entry.href !== "/",
  );
}
