import type { DealStatus } from "./types";

/**
 * Supprimer une affaire — sans friction quand elle est neuve, en tapant son nom
 * quand elle a vécu.
 *
 * ## Ce que le jalon 117 a changé
 *
 * Jusque-là, une affaire qui portait une histoire **ne se supprimait pas** :
 * l'écran répondait « marquez-la perdue » et s'arrêtait là. C'était juste pour
 * empêcher un clic distrait d'effacer du chiffre d'affaires — et faux comme
 * règle absolue. Une affaire de test qu'on a fait avancer pour voir, un doublon
 * sur lequel un appel a été consigné par erreur, une saisie rattachée à la
 * mauvaise société : toutes portent « une histoire », et aucune ne devrait
 * rester dans les statistiques de perte pour autant. L'utilisateur l'a dit sans
 * détour : il doit pouvoir supprimer.
 *
 * Le refus devient donc un **second geste**, délibéré — exactement le chemin du
 * jalon 61 pour une campagne qui a déjà envoyé : la confirmation dit ce qui
 * part et ce qui reste, et il faut **taper le nom exact** de l'affaire. Le
 * verdict ne dit plus « impossible », il dit « ceci coûte quelque chose ».
 *
 * ## Pourquoi un verdict plutôt qu'un bouton
 *
 * Une affaire qui a vécu est un **fait** : elle a produit des appels, des
 * déplacements d'étape, peut-être une signature. L'effacer ne corrige pas une
 * erreur, elle réécrit l'histoire — et les taux de conversion, la vélocité,
 * l'entonnoir et le chiffre du mois se mettent alors à décrire un passé qui n'a
 * pas eu lieu. La suppression n'existe donc que pour ce qu'elle est censée
 * réparer : un doublon, une saisie d'essai, une affaire créée par erreur, dans
 * les minutes qui suivent et avant que quoi que ce soit s'y accroche.
 *
 * Tout le reste se marque d'ordinaire **perdu** (`deal-loss.ts`), et la
 * confirmation le rappelle avant de laisser passer.
 *
 * ## Ce qui compte comme histoire, et l'exception qui a demandé à réfléchir
 *
 * « Compte » veut dire : **demande de taper le nom**. Rien n'interdit plus.
 *
 * | Fait | Compte ? | Pourquoi |
 * |---|---|---|
 * | Interaction réelle — appel, email, réunion, démo, LinkedIn | **oui** | quelqu'un a parlé à quelqu'un |
 * | Deuxième visite d'étape et suivantes | **oui** | l'affaire a bougé dans le pipeline |
 * | Statut gagné ou perdu | **oui** | une décision a été prise et comptée |
 * | Tâche rattachée | **oui** | du travail a été planifié dessus |
 * | **Note** | **non** | voir ci-dessous |
 * | Première visite d'étape | **non** | elle est écrite par la création elle-même |
 *
 * **Les notes ne comptent pas, et ce n'est pas un oubli.** Le produit en écrit
 * une à *chaque* déplacement d'étape (`moveDealStage`) et une à la
 * qualification d'un contact : les compter rendrait indélébile toute affaire
 * née d'une qualification, y compris celle qu'on vient de créer sur le mauvais
 * contact — c'est-à-dire précisément l'erreur que la suppression doit réparer.
 * Une note ne sait pas dire si elle vient d'un humain ou de la comptabilité
 * interne du produit ; tant qu'elle ne le sait pas, elle ne peut pas servir de
 * preuve. Ce qu'une note emporte est donc **nommé dans la confirmation** plutôt
 * que d'y faire obstacle : on supprime en sachant ce qu'on perd.
 *
 * Même raison pour la première visite d'étape : `createDeal` l'écrit dans la
 * transaction de création. Une affaire jamais déplacée en porte exactement une.
 */

export interface DeletionFacts {
  readonly status: DealStatus;
  /** Interactions dont le type n'est pas « note » — le travail réel. */
  readonly realActivities: number;
  /** Notes, système comprises. Nommées à la confirmation, jamais bloquantes. */
  readonly notes: number;
  /** Visites d'étape, **création incluse** : une affaire neuve en a une. */
  readonly stageVisits: number;
  readonly tasks: number;
  /**
   * Parmi les échanges réels, ceux qui **n'ont nulle part où rester** : ni
   * contact, ni société, sur l'échange comme sur l'affaire. Eux partent avec
   * elle. Les autres survivent sur la fiche de la personne — un appel a eu
   * lieu, que l'affaire existe encore ou non (règle du jalon 3 : supprimer
   * détache, ne réécrit pas ce qui s'est dit).
   */
  readonly orphanActivities: number;
}

export type DeletionBlocker =
  | "activities"
  | "stage-moves"
  | "closed"
  | "tasks";

export interface DeletionVerdict {
  /**
   * Vrai : rien n'y est accroché, une confirmation simple suffit. Faux : elle
   * porte une histoire, et il faudra **taper son nom** — plus jamais « non ».
   */
  readonly deletable: boolean;
  readonly blockers: readonly DeletionBlocker[];
  /** Ce qui disparaîtrait avec l'affaire, à nommer avant de demander. */
  readonly collateral: readonly string[];
}

const BLOCKER_TEXT: Record<DeletionBlocker, (facts: DeletionFacts) => string> = {
  activities: (facts) =>
    `${facts.realActivities} échange(s) consigné(s) — appels, emails ou rendez-vous`,
  "stage-moves": (facts) =>
    `${facts.stageVisits - 1} déplacement(s) d'étape dans le pipeline`,
  closed: (facts) =>
    facts.status === "won"
      ? "elle est gagnée, donc comptée dans le chiffre d'affaires"
      : "elle est déjà marquée perdue, donc comptée dans les statistiques de perte",
  tasks: (facts) => `${facts.tasks} tâche(s) rattachée(s)`,
};

export function deletionVerdict(facts: DeletionFacts): DeletionVerdict {
  const blockers: DeletionBlocker[] = [];
  if (facts.realActivities > 0) blockers.push("activities");
  if (facts.stageVisits > 1) blockers.push("stage-moves");
  if (facts.status !== "open") blockers.push("closed");
  if (facts.tasks > 0) blockers.push("tasks");

  const collateral: string[] = [];
  if (facts.notes > 0) collateral.push(`${facts.notes} note(s) d'historique`);
  if (facts.stageVisits > 0) {
    collateral.push(`${facts.stageVisits} visite(s) d'étape`);
  }

  return { deletable: blockers.length === 0, blockers, collateral };
}

/**
 * L'avertissement, en une phrase qui nomme *ce qui* retient et *quoi faire à la
 * place*. Ce n'est plus un refus : c'est ce qu'on lit avant de taper le nom.
 * « Êtes-vous sûr ? » seul ne dirait rien de ce qu'on s'apprête à défaire.
 */
export function describeRefusal(facts: DeletionFacts, verdict: DeletionVerdict): string {
  if (verdict.deletable) return "";
  const reasons = verdict.blockers.map((blocker) => BLOCKER_TEXT[blocker](facts));
  return `Cette affaire porte une histoire : ${reasons.join(", ")}. D'ordinaire on la marque perdue — elle sort du pipeline et garde son montant, son historique et son motif.`;
}

/**
 * Ce que coûte la suppression d'une affaire qui a vécu — **littéralement**.
 *
 * Trois choses à dire, et chacune répond à une question qu'on se pose au moment
 * de taper le nom :
 *
 * 1. **qu'est-ce qui disparaît ?** les tâches, les notes, les visites d'étape,
 *    et les échanges qui n'ont aucune fiche où rester ;
 * 2. **qu'est-ce qui reste ?** les échanges consignés avec une personne : ils
 *    demeurent sur sa fiche. C'est la première inquiétude de quiconque supprime
 *    un conteneur qui a touché des gens (jalon 61) ;
 * 3. **qu'est-ce que ça fausse ?** le chiffre d'affaires si elle est gagnée,
 *    les statistiques de perte si elle est perdue, et dans tous les cas les
 *    taux de conversion, recalculés sans elle.
 */
export function describeForcedDeletion(amount: string, facts: DeletionFacts): string {
  const gone: string[] = [];
  if (facts.tasks > 0) gone.push(`${facts.tasks} tâche(s)`);
  if (facts.notes > 0) gone.push(`${facts.notes} note(s) d'historique`);
  if (facts.stageVisits > 0) gone.push(`${facts.stageVisits} visite(s) d'étape`);
  if (facts.orphanActivities > 0) {
    gone.push(`${facts.orphanActivities} échange(s) rattaché(s) à elle seule`);
  }

  const kept = facts.realActivities - facts.orphanActivities;
  const sentences: string[] = [];
  if (gone.length > 0) sentences.push(`Partiront avec elle : ${gone.join(", ")}.`);
  if (kept > 0) {
    sentences.push(
      `${kept} échange(s) consigné(s) resteront sur la fiche du contact ou de la société.`,
    );
  }
  if (facts.status === "won") {
    sentences.push(`${amount} sortiront du chiffre d'affaires signé.`);
  } else if (facts.status === "lost") {
    sentences.push("Elle sortira des statistiques de perte.");
  }
  sentences.push("Vos taux de conversion seront recalculés sans elle. C'est définitif.");
  return sentences.join(" ");
}

/** Le texte de la confirmation : elle nomme l'affaire, son montant, et le reste. */
export function describeDeletion(
  name: string,
  amount: string,
  verdict: DeletionVerdict,
): string {
  const tail =
    verdict.collateral.length === 0
      ? ""
      : ` Partiront avec elle : ${verdict.collateral.join(" et ")}.`;
  return `Supprimer « ${name} » (${amount}) définitivement ?${tail}`;
}
