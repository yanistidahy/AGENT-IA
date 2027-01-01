import { describe, expect, it } from "vitest";
import {
  activityLine,
  afterRun,
  AGENT_INFO,
  AGENT_SLUGS,
  callTaskKey,
  composeReport,
  isAgentSlug,
  isWeekendDay,
  itemScope,
  MAX_AGENT_FAILURES,
  notReadyReason,
  previousDay,
  remainingToday,
  reportSpan,
} from "../acquisition";

const ready = { enabled: true, dailyCap: 10, campaignId: "c1" };

describe("un agent ne tourne que si l'utilisateur l'a décidé", () => {
  it("éteint par défaut : rien", () => {
    for (const slug of AGENT_SLUGS) {
      expect(notReadyReason(slug, { enabled: false, dailyCap: null, campaignId: "" })).toBe("Éteint.");
    }
  });

  it("plafond vide ou nul : rien, et la raison le dit", () => {
    expect(notReadyReason("calls", { ...ready, dailyCap: null })).toMatch(/Aucun plafond/);
    expect(notReadyReason("enroll", { ...ready, dailyCap: 0 })).toMatch(/Aucun plafond/);
  });

  it("l'inscription sans campagne ne tourne pas", () => {
    expect(notReadyReason("enroll", { ...ready, campaignId: "" })).toBe("Aucune campagne choisie.");
  });

  it("le rapport n'a pas de plafond", () => {
    expect(AGENT_INFO.report.capped).toBe(false);
    expect(notReadyReason("report", { enabled: true, dailyCap: null, campaignId: "" })).toBeNull();
  });

  it("prêt quand tout est réglé", () => {
    expect(notReadyReason("enroll", ready)).toBeNull();
    expect(notReadyReason("calls", { ...ready, campaignId: "" })).toBeNull();
  });
});

describe("le plafond du jour", () => {
  it("retranche ce qui est déjà produit, sans jamais passer sous zéro", () => {
    expect(remainingToday(10, 3)).toBe(7);
    expect(remainingToday(10, 12)).toBe(0);
    expect(remainingToday(null, 0)).toBe(0);
  });
});

describe("trois échecs de suite éteignent l'agent", () => {
  it("un succès remet le compteur à zéro", () => {
    expect(afterRun(2, false, "")).toEqual({ failures: 0, stop: null });
  });

  it("s'éteint au troisième, en nommant la cause", () => {
    expect(afterRun(MAX_AGENT_FAILURES - 2, true, "x").stop).toBeNull();
    const stop = afterRun(MAX_AGENT_FAILURES - 1, true, "La campagne choisie n'existe plus.");
    expect(stop.failures).toBe(MAX_AGENT_FAILURES);
    expect(stop.stop).toContain("La campagne choisie n'existe plus.");
  });
});

describe("l'unicité des propositions", () => {
  it("par campagne pour l'inscription, par jour pour les appels", () => {
    expect(itemScope("enroll", "2027-01-04", "c1")).toBe("campaign:c1");
    expect(itemScope("calls", "2027-01-04", "c1")).toBe("day:2027-01-04");
    expect(callTaskKey("k1", "2027-01-04")).toBe("acq-call:k1:2027-01-04");
  });

  it("reconnaît ses agents et eux seuls", () => {
    expect(isAgentSlug("enroll")).toBe(true);
    expect(isAgentSlug("sourcing")).toBe(false);
  });
});

describe("les jours", () => {
  it("la veille, à travers un mois et une année", () => {
    expect(previousDay("2027-01-01")).toBe("2026-12-31");
    expect(previousDay("2027-03-01")).toBe("2027-02-28");
  });

  it("le week-end", () => {
    expect(isWeekendDay("2027-01-02")).toBe(true); // samedi
    expect(isWeekendDay("2027-01-03")).toBe(true); // dimanche
    expect(isWeekendDay("2027-01-04")).toBe(false); // lundi
  });

  it("le rapport du lundi couvre vendredi, samedi et dimanche", () => {
    expect(reportSpan("2027-01-11", "2027-01-07")).toEqual({ from: "2027-01-08", to: "2027-01-10" });
  });

  it("premier rapport : la veille seule ; longue absence : sept jours au plus", () => {
    expect(reportSpan("2027-01-05", null)).toEqual({ from: "2027-01-04", to: "2027-01-04" });
    expect(reportSpan("2027-01-31", "2026-12-01")).toEqual({ from: "2027-01-24", to: "2027-01-30" });
  });
});

describe("le texte du rapport", () => {
  it("met en forme les chiffres reçus, sans en calculer", () => {
    const body = composeReport("lundi 4 janvier", [{ label: "Réponses", count: 3 }], [
      { title: "Liste d'appels", line: "2 lignes produites." },
    ]);
    expect(body).toBe("Journée du lundi 4 janvier\n\nRéponses : 3\n\nLes agents\nListe d'appels : 2 lignes produites.");
  });

  it("dit ce que les agents ont fait, échec compris", () => {
    expect(activityLine([])).toBe("aucun passage.");
    expect(activityLine([{ outcome: "ok", produced: 1, detail: "" }, { outcome: "ok", produced: 2, detail: "" }])).toBe(
      "3 lignes produites.",
    );
    expect(activityLine([{ outcome: "failed", produced: 0, detail: "panne" }])).toBe("échec — panne");
    expect(activityLine([{ outcome: "empty", produced: 0, detail: "" }])).toBe("rien à faire.");
  });
});
