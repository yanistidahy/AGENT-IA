import { describe, expect, it } from "vitest";
import { nameConfirms } from "../campaign-deletion";
import {
  deletionVerdict,
  describeDeletion,
  describeForcedDeletion,
  describeRefusal,
  type DeletionFacts,
} from "../deal-deletion";

/** Une affaire créée il y a trente secondes : une visite d'étape, rien d'autre. */
const FRESH: DeletionFacts = {
  status: "open",
  realActivities: 0,
  notes: 0,
  stageVisits: 1,
  tasks: 0,
  orphanActivities: 0,
};

describe("ce qui se supprime", () => {
  it("un doublon tout neuf", () => {
    expect(deletionVerdict(FRESH).deletable).toBe(true);
  });

  it("une affaire née d'une qualification — sa note ne la retient pas", () => {
    // `qualifyContact` consigne une note « Créée à la qualification du
    // contact. ». La compter rendrait indélébile toute affaire ouverte sur le
    // mauvais contact, c'est-à-dire l'erreur même que la suppression répare.
    const verdict = deletionVerdict({ ...FRESH, notes: 1 });
    expect(verdict.deletable).toBe(true);
    expect(verdict.collateral).toContain("1 note(s) d'historique");
  });
});

/*
  Depuis le jalon 117, « retenir » ne veut plus dire « interdire » : ces faits
  font de la suppression un second geste, où il faut taper le nom de l'affaire.
  Les cas ci-dessous fixent **ce qui** déclenche ce second geste.
*/
describe("ce qui demande de taper le nom", () => {
  it("un échange consigné", () => {
    const facts = { ...FRESH, realActivities: 2 };
    const verdict = deletionVerdict(facts);
    expect(verdict.deletable).toBe(false);
    expect(verdict.blockers).toEqual(["activities"]);
    expect(describeRefusal(facts, verdict)).toContain("2 échange(s) consigné(s)");
  });

  it("un déplacement d'étape — mais pas la visite de création", () => {
    expect(deletionVerdict({ ...FRESH, stageVisits: 1 }).deletable).toBe(true);
    const moved = deletionVerdict({ ...FRESH, stageVisits: 2 });
    expect(moved.deletable).toBe(false);
    expect(moved.blockers).toEqual(["stage-moves"]);
  });

  it("compte les déplacements, pas les visites", () => {
    const facts = { ...FRESH, stageVisits: 4 };
    expect(describeRefusal(facts, deletionVerdict(facts))).toContain(
      "3 déplacement(s) d'étape",
    );
  });

  it("une affaire gagnée, en nommant le chiffre d'affaires", () => {
    const facts: DeletionFacts = { ...FRESH, status: "won" };
    const verdict = deletionVerdict(facts);
    expect(verdict.deletable).toBe(false);
    expect(describeRefusal(facts, verdict)).toContain("chiffre d'affaires");
  });

  it("une affaire déjà perdue — le geste est déjà fait", () => {
    const facts: DeletionFacts = { ...FRESH, status: "lost" };
    expect(deletionVerdict(facts).deletable).toBe(false);
    expect(describeRefusal(facts, deletionVerdict(facts))).toContain(
      "statistiques de perte",
    );
  });

  it("une tâche rattachée", () => {
    expect(deletionVerdict({ ...FRESH, tasks: 1 }).blockers).toEqual(["tasks"]);
  });

  it("cumule les raisons plutôt que de s'arrêter à la première", () => {
    const facts: DeletionFacts = {
      status: "won",
      realActivities: 3,
      notes: 5,
      stageVisits: 4,
      tasks: 2,
      orphanActivities: 0,
    };
    expect(deletionVerdict(facts).blockers).toEqual([
      "activities",
      "stage-moves",
      "closed",
      "tasks",
    ]);
  });
});

describe("l'avertissement renvoie vers le bon geste", () => {
  it("nomme « perdue » et ce qu'elle préserve", () => {
    const facts = { ...FRESH, realActivities: 1 };
    const message = describeRefusal(facts, deletionVerdict(facts));
    expect(message).toContain("on la marque perdue");
    expect(message).toMatch(/montant.*historique.*motif/);
  });

  it("ne dit plus que c'est impossible", () => {
    // C'était la phrase du jalon 47, et elle fermait la porte : une affaire de
    // test qu'on avait fait avancer restait pour toujours dans les pertes.
    const facts = { ...FRESH, realActivities: 1 };
    const message = describeRefusal(facts, deletionVerdict(facts));
    expect(message).not.toContain("impossible");
    expect(message).not.toContain("ferait mentir");
  });

  it("ne dit rien quand rien ne retient", () => {
    expect(describeRefusal(FRESH, deletionVerdict(FRESH))).toBe("");
  });
});

describe("la suppression forcée dit ce qu'elle coûte", () => {
  const LIVED: DeletionFacts = {
    status: "open",
    realActivities: 3,
    notes: 4,
    stageVisits: 3,
    tasks: 2,
    orphanActivities: 0,
  };

  it("nomme ce qui part", () => {
    const text = describeForcedDeletion("3 480 €", LIVED);
    expect(text).toContain("2 tâche(s)");
    expect(text).toContain("4 note(s) d'historique");
    expect(text).toContain("3 visite(s) d'étape");
  });

  it("dit que les échanges restent sur la fiche de la personne", () => {
    // La première question de quiconque supprime un conteneur qui a touché
    // des gens : « et ce que j'ai dit à ce contact ? ».
    expect(describeForcedDeletion("3 480 €", LIVED)).toContain(
      "3 échange(s) consigné(s) resteront sur la fiche du contact ou de la société",
    );
  });

  it("compte à part les échanges qui n'ont nulle part où rester", () => {
    const text = describeForcedDeletion("0 €", { ...LIVED, orphanActivities: 3 });
    expect(text).toContain("3 échange(s) rattaché(s) à elle seule");
    expect(text).not.toContain("resteront sur la fiche");
  });

  it("nomme le chiffre d'affaires d'une affaire gagnée", () => {
    expect(describeForcedDeletion("3 480 €", { ...LIVED, status: "won" })).toContain(
      "3 480 € sortiront du chiffre d'affaires signé",
    );
  });

  it("nomme les statistiques de perte d'une affaire perdue", () => {
    expect(describeForcedDeletion("0 €", { ...LIVED, status: "lost" })).toContain(
      "statistiques de perte",
    );
  });

  it("dit toujours que c'est définitif", () => {
    expect(describeForcedDeletion("0 €", LIVED)).toContain("C'est définitif.");
  });
});

describe("le nom tapé", () => {
  it("doit être exact — ni casse ni accents assouplis", () => {
    expect(nameConfirms("Assistant IA — Terra Cave", "Assistant IA — Terra Cave")).toBe(true);
    expect(nameConfirms("  Assistant IA — Terra Cave ", "Assistant IA — Terra Cave")).toBe(true);
    expect(nameConfirms("assistant ia — terra cave", "Assistant IA — Terra Cave")).toBe(false);
    expect(nameConfirms("", "Assistant IA — Terra Cave")).toBe(false);
  });
});

describe("la confirmation nomme l'affaire et son montant", () => {
  it("plutôt qu'un « Êtes-vous sûr ? » nu", () => {
    const text = describeDeletion("Doublon — Kotto", "6 480 €", deletionVerdict(FRESH));
    expect(text).toContain("« Doublon — Kotto »");
    expect(text).toContain("6 480 €");
    expect(text).not.toContain("Êtes-vous sûr");
  });

  it("annonce ce qui part avec elle", () => {
    const verdict = deletionVerdict({ ...FRESH, notes: 2 });
    expect(describeDeletion("Essai", "0 €", verdict)).toContain("2 note(s) d'historique");
  });
});
