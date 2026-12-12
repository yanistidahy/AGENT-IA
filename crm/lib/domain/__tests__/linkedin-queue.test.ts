import { describe, expect, it } from "vitest";
import {
  LINKEDIN_REPLY_CHOICES,
  commentDedupeKey,
  daysSince,
  dmDedupeKey,
  freeSlots,
  isLinkedinPostUrl,
  isPartner,
  isRecentConnection,
  openableUrl,
  parseCap,
  postKey,
  rankCandidates,
  replyChoice,
  type QueueCandidateInput,
} from "../linkedin-queue";
import {
  OUTREACH_TYPES,
  REPLY_CATEGORIES,
  TYPE_LABELS,
  isLinkedinReplyCategory,
  replyCategoryLabel,
} from "../outreach";
import { parseConnectedOn } from "../linkedin-connections";
import { ANSWERED_OUTCOMES } from "../status";
import { SENT_TYPES, messagesSent, type EventRow } from "../pilotage";

/**
 * **La file LinkedIn, éprouvée sans base** : le plafond, l'ordre, les clés qui
 * empêchent le doublon, et l'effet d'un commentaire sur « messages envoyés ».
 */

const NOW = new Date("2026-12-11T09:00:00Z");
const day = (iso: string) => new Date(`${iso}T12:00:00Z`);

function input(overrides: Partial<QueueCandidateInput> & { contactId: string }): QueueCandidateInput {
  return {
    lifecycle: "Lead",
    tag: "",
    optedOut: false,
    connectedOn: null,
    connected: false,
    messaged: false,
    queued: false,
    ...overrides,
  };
}

describe("le plafond quotidien", () => {
  it("vide veut dire aucun brouillon, et zéro n'est pas un plafond", () => {
    expect(parseCap("")).toEqual({ ok: true, cap: null });
    expect(parseCap("   ")).toEqual({ ok: true, cap: null });
    expect(parseCap("3")).toEqual({ ok: true, cap: 3 });
    expect(parseCap("0").ok).toBe(false);
    expect(parseCap("-2").ok).toBe(false);
    expect(parseCap("trois").ok).toBe(false);
    expect(parseCap("2.5").ok).toBe(false);
  });

  it("sans plafond, aucune place ; avec, exactement les places libres", () => {
    expect(freeSlots(null, [])).toEqual([]);
    expect(freeSlots(3, [])).toEqual([1, 2, 3]);
    expect(freeSlots(3, [1, 3])).toEqual([2]);
    expect(freeSlots(3, [1, 2, 3])).toEqual([]);
    // Un plafond abaissé en cours de journée ne rouvre rien.
    expect(freeSlots(2, [1, 2, 3])).toEqual([]);
  });
});

describe("l'ordre de la file", () => {
  it("nouvelles relations, puis partenaires, puis prospects en relation", () => {
    const ranked = rankCandidates(
      [
        input({ contactId: "prospect", connected: true, connectedOn: day("2026-06-01") }),
        input({ contactId: "partenaire", tag: "Partenaire agence" }),
        input({ contactId: "recente", connected: true, connectedOn: day("2026-12-08") }),
      ],
      NOW,
      14,
    );
    expect(ranked.map((row) => [row.contactId, row.reason])).toEqual([
      ["recente", "new_connection"],
      ["partenaire", "partner"],
      ["prospect", "prospect"],
    ]);
  });

  it("une relation de 3 jours doit être remerciée, une de 15 non", () => {
    const ranked = rankCandidates(
      [
        input({ contactId: "j3", connected: true, connectedOn: day("2026-12-08") }),
        input({ contactId: "j15", connected: true, connectedOn: day("2026-11-25") }),
      ],
      NOW,
      14,
    );
    expect(ranked.find((row) => row.contactId === "j3")?.mustThank).toBe(true);
    expect(ranked.find((row) => row.contactId === "j15")?.mustThank).toBe(false);
    expect(ranked.find((row) => row.contactId === "j3")?.reasonText).toContain("il y a 3 jours");
  });

  it("le délai de remerciement est celui du réglage, borne incluse", () => {
    // Jours calendaires de Paris : le 27 novembre est à 14 jours du 11 décembre,
    // encore à remercier ; le 26, à 15, plus.
    expect(isRecentConnection(day("2026-11-27"), NOW, 14)).toBe(true);
    expect(isRecentConnection(day("2026-11-26"), NOW, 14)).toBe(false);
    expect(isRecentConnection(day("2026-11-26"), NOW, 30)).toBe(true);
    expect(isRecentConnection(null, NOW, 14)).toBe(false);
  });

  it("écarte l'opposition, le déjà contacté, le déjà en file, le perdu", () => {
    const ranked = rankCandidates(
      [
        input({ contactId: "oppose", optedOut: true, connected: true, connectedOn: day("2026-12-10") }),
        input({ contactId: "contacte", messaged: true, connected: true, connectedOn: day("2026-12-10") }),
        input({ contactId: "file", queued: true, connected: true, connectedOn: day("2026-12-10") }),
        input({ contactId: "perdu", lifecycle: "Perdu", connected: true, connectedOn: day("2026-12-10") }),
      ],
      NOW,
      14,
    );
    expect(ranked).toEqual([]);
  });

  it("un prospect sans relation attestée n'est pas proposé, un client non plus", () => {
    const ranked = rankCandidates(
      [
        input({ contactId: "inconnu" }),
        input({ contactId: "client", lifecycle: "Client", connected: true, connectedOn: day("2026-01-10") }),
      ],
      NOW,
      14,
    );
    expect(ranked).toEqual([]);
  });

  it("l'ordre ne dépend pas de celui de la requête", () => {
    const rows = [
      input({ contactId: "b", connected: true, connectedOn: day("2026-12-09") }),
      input({ contactId: "a", connected: true, connectedOn: day("2026-12-09") }),
      input({ contactId: "c", connected: true, connectedOn: day("2026-12-10") }),
    ];
    const forward = rankCandidates(rows, NOW, 14).map((row) => row.contactId);
    const backward = rankCandidates([...rows].reverse(), NOW, 14).map((row) => row.contactId);
    expect(forward).toEqual(["c", "a", "b"]);
    expect(backward).toEqual(forward);
  });

  it("« partenaire » se lit dans l'étiquette ou le cycle de vie", () => {
    expect(isPartner({ lifecycle: "Partenaire", tag: "" })).toBe(true);
    expect(isPartner({ lifecycle: "Lead", tag: "PARTENAIRE revendeur" })).toBe(true);
    expect(isPartner({ lifecycle: "Lead", tag: "" })).toBe(false);
  });
});

describe("les clés qui empêchent le doublon", () => {
  it("un DM par personne et par jour", () => {
    expect(dmDedupeKey("c1", "2026-12-11")).toBe(dmDedupeKey("c1", "2026-12-11"));
    expect(dmDedupeKey("c1", "2026-12-11")).not.toBe(dmDedupeKey("c1", "2026-12-12"));
  });

  it("un commentaire par post, quels que soient le schéma et les paramètres de suivi", () => {
    const a = "https://www.linkedin.com/posts/camille_logistique-activity-7300000000000000000-AbCd?utm_source=share&utm_medium=member_desktop";
    const b = "http://linkedin.com/posts/camille_logistique-activity-7300000000000000000-AbCd/";
    expect(commentDedupeKey(a)).toBe(commentDedupeKey(b));
    expect(postKey(a)).not.toContain("utm_source");
  });

  it("reconnaît un lien de post LinkedIn sans jamais le charger, et refuse le reste", () => {
    expect(isLinkedinPostUrl("https://www.linkedin.com/posts/camille_x-activity-73-AbCd")).toBe(true);
    expect(isLinkedinPostUrl("https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000000/")).toBe(true);
    expect(isLinkedinPostUrl("https://fr.linkedin.com/pulse/un-article-camille")).toBe(true);
    expect(isLinkedinPostUrl("https://www.linkedin.com/in/camille-durand")).toBe(false);
    expect(isLinkedinPostUrl("https://exemple.com/posts/123")).toBe(false);
    expect(isLinkedinPostUrl("https://linkedin.com.exemple.com/posts/1")).toBe(false);
    expect(isLinkedinPostUrl("")).toBe(false);
  });

  it("rend une adresse ouvrable sans toucher à celle qui l'est déjà", () => {
    expect(openableUrl("linkedin.com/in/camille")).toBe("https://linkedin.com/in/camille");
    expect(openableUrl("https://www.linkedin.com/in/camille")).toBe("https://www.linkedin.com/in/camille");
    expect(openableUrl("  ")).toBe("");
  });
});

describe("les catégories d'une réponse LinkedIn", () => {
  it("sont les quatre du brief, chacune avec une issue que le jalon 106 sait lire", () => {
    expect(LINKEDIN_REPLY_CHOICES.map((choice) => choice.label)).toEqual([
      "Intéressé",
      "Question",
      "Refus",
      "Partenaire",
    ]);
    for (const choice of LINKEDIN_REPLY_CHOICES) {
      expect(ANSWERED_OUTCOMES as readonly string[], choice.category).toContain(choice.outcome);
    }
    expect(replyChoice("inconnue")).toBeNull();
  });

  it("s'ajoutent aux catégories du jalon 109 sans les modifier", () => {
    expect(REPLY_CATEGORIES).toHaveLength(7);
    expect(REPLY_CATEGORIES as readonly string[]).not.toContain("question");
    expect(REPLY_CATEGORIES as readonly string[]).not.toContain("partner");
    expect(isLinkedinReplyCategory("question")).toBe(true);
    expect(isLinkedinReplyCategory("partner")).toBe(true);
    expect(isLinkedinReplyCategory("interested")).toBe(false);
    expect(replyCategoryLabel("question")).toBe("Question");
    expect(replyCategoryLabel("partner")).toBe("Partenaire");
  });
});

describe("un commentaire publié n'est pas un message envoyé", () => {
  const row = (type: EventRow["type"], channel: EventRow["channel"]): EventRow => ({
    id: `${type}-${channel}`,
    contactId: "c1",
    contactName: "Camille Durand",
    companyName: "",
    campaignId: null,
    campaignName: "",
    extCampaignId: "",
    extCampaignName: "",
    channel,
    type,
    occurredAt: NOW,
    owner: "Yanis",
    source: "crm",
    replyCategory: "",
    size: "unknown",
    niche: "",
    stepIndex: null,
    stepType: "",
    group: "autre",
  });

  it("le type existe, porte un libellé, et n'est pas un type d'envoi", () => {
    expect(OUTREACH_TYPES as readonly string[]).toContain("comment_posted");
    expect(TYPE_LABELS.comment_posted).toBe("Commentaire publié");
    expect(SENT_TYPES as readonly string[]).not.toContain("comment_posted");
  });

  it("« messages envoyés » compte le DM de la file et ignore le commentaire", () => {
    const rows = [row("message_sent", "linkedin_message"), row("comment_posted", "other")];
    expect(messagesSent(rows).map((entry) => entry.type)).toEqual(["message_sent"]);
  });
});

describe("l'âge d'une relation se compte en jours calendaires de Paris", () => {
  const parsed = parseConnectedOn("9 Dec 2026");
  if (parsed === null) throw new Error("date d'export illisible");
  const ninth: Date = parsed;

  it("une relation du 9 lue le 12 au matin a 3 jours, pas 2", () => {
    expect(daysSince(ninth, new Date("2026-12-12T07:59:00Z"))).toBe(3);
    expect(daysSince(ninth, new Date("2026-12-12T22:30:00Z"))).toBe(3);
  });

  it("à 23 h 30 UTC, Paris est déjà le lendemain", () => {
    expect(daysSince(ninth, new Date("2026-12-12T23:30:00Z"))).toBe(4);
  });

  it("le jour même vaut zéro, et jamais moins", () => {
    expect(daysSince(ninth, new Date("2026-12-09T06:00:00Z"))).toBe(0);
    expect(daysSince(ninth, new Date("2026-12-01T12:00:00Z"))).toBe(0);
  });
});
