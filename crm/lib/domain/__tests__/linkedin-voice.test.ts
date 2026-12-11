import { describe, expect, it } from "vitest";
import {
  BASE_FORBIDDEN_TERMS,
  COMMENT_RULES,
  DM_CLOSING,
  HONESTY_RULES,
  dmRules,
  enforceClosing,
  finaliseComment,
  finaliseDm,
  forbiddenTerms,
  parseModelReply,
  parseTerms,
  sentencesOf,
  withMissing,
  type CommentContext,
  type DmContext,
} from "../linkedin-voice";
import { hasDash } from "../em-dash";

/**
 * **La voix, éprouvée cas par cas.**
 *
 * Chaque règle vérifiable du brief a ici son injection : un texte qui la viole
 * doit ressortir **corrigé** (tiret long, fin de message) ou **refusé** (tout
 * le reste). « Refusé » veut dire une ligne dans `issues` : c'est elle qui
 * empêche le brouillon d'être présenté comme prêt.
 */

const DASH = "—";

const dm: DmContext = {
  forbidden: forbiddenTerms(""),
  clientNames: [],
  firstMessage: true,
  mustThank: false,
  tutoiement: false,
  maxChars: 400,
};

const CLEAN = "Bonjour Camille,\n\nMerci d'avoir accepté ma demande de connexion. Votre parcours dans le retail m'a interpellé.\n\nÀ bientôt";

describe("un DM conforme", () => {
  it("passe sans refus ni correction", () => {
    const verdict = finaliseDm(CLEAN, { ...dm, mustThank: true });
    expect(verdict.issues).toEqual([]);
    expect(verdict.corrections).toEqual([]);
    expect(verdict.text).toBe(CLEAN);
  });
});

describe("ce que le serveur corrige de lui-même", () => {
  it("retire le tiret long, et le dit", () => {
    const verdict = finaliseDm(`Bonjour Camille,\n\nVotre parcours ${DASH} dans le retail ${DASH} m'a interpellé.\n\nÀ bientôt`, dm);
    expect(hasDash(verdict.text)).toBe(false);
    expect(verdict.corrections).toContain("Tiret long retiré.");
    expect(verdict.issues).toEqual([]);
  });

  it("ajoute « À bientôt » quand il manque", () => {
    const verdict = finaliseDm("Bonjour Camille,\n\nVotre parcours dans le retail m'a interpellé.", dm);
    expect(verdict.text.endsWith(`\n\n${DM_CLOSING}`)).toBe(true);
    expect(verdict.corrections.some((line) => line.includes(DM_CLOSING))).toBe(true);
  });

  it("coupe une signature posée après « À bientôt »", () => {
    const closed = enforceClosing("Bonjour,\n\nUn mot.\n\nÀ bientôt,\nYanis");
    expect(closed.text.endsWith(DM_CLOSING)).toBe(true);
    expect(closed.text).not.toContain("Yanis");
  });

  it("ramène une fin en ligne (« ... à bientôt ! ») sur sa propre ligne", () => {
    const closed = enforceClosing("Bonjour,\n\nUn mot, à bientôt !");
    expect(closed.text.split("\n").at(-1)).toBe(DM_CLOSING);
  });

  it("tout DM finalisé non vide finit par « À bientôt »", () => {
    for (const raw of ["Bonjour.", "Bonjour,\n\nÀ bientôt", "Bonjour\nA bientot.", `Un mot ${DASH} deux.\nCordialement`]) {
      expect(finaliseDm(raw, dm).text.endsWith(DM_CLOSING)).toBe(true);
    }
  });
});

describe("ce que le serveur refuse", () => {
  const refused = (text: string, context: DmContext = dm) => finaliseDm(text, context).issues;

  it("un lien, avec ou sans schéma", () => {
    expect(refused("Bonjour,\n\nVoici https://exemple.com/page\n\nÀ bientôt")).toContain("Contient un lien.");
    expect(refused("Bonjour,\n\nVoyez exemple.fr pour la suite.\n\nÀ bientôt")).toContain("Contient un lien.");
  });

  it("chaque terme interdit de base, accents et casse pliés", () => {
    for (const term of BASE_FORBIDDEN_TERMS) {
      const issues = refused(`Bonjour,\n\nUn mot sur ${term.toUpperCase()} ici.\n\nÀ bientôt`);
      expect(issues.some((line) => line.startsWith("Contient un terme interdit")), term).toBe(true);
    }
    expect(refused("Bonjour,\n\nJ'ai monté cela SANS CODE.\n\nÀ bientôt").join(" ")).toContain("sans code");
    expect(refused("Bonjour,\n\nPendant mes études, j'ai vu cela.\n\nÀ bientôt").join(" ")).toContain("mes etudes");
    expect(refused("Bonjour,\n\nNotre société, immatriculée en 2024.\n\nÀ bientôt").join(" ")).toContain("immatricul");
    expect(refused("Bonjour,\n\nLes marques de cosmétique avancent.\n\nÀ bientôt").join(" ")).toContain("cosmetique");
  });

  it("un terme ajouté par l'utilisateur", () => {
    const context = { ...dm, forbidden: forbiddenTerms("Maison Durand\n\nmaison durand") };
    expect(refused("Bonjour,\n\nComme chez Maison Durand.\n\nÀ bientôt", context).join(" ")).toContain("maison durand");
    expect(parseTerms("Maison Durand\n\nmaison durand")).toEqual(["maison durand"]);
  });

  it("un client cité, mot entier seulement", () => {
    const context = { ...dm, clientNames: ["Lumen"] };
    expect(refused("Bonjour,\n\nNous travaillons avec Lumen.\n\nÀ bientôt", context)).toContain("Cite un client : « Lumen ».");
    expect(refused("Bonjour,\n\nUn volume en lumens.\n\nÀ bientôt", context)).toEqual([]);
  });

  it("« Aura Flow », un produit ou une démo dans un premier message", () => {
    expect(refused("Bonjour,\n\nJe travaille chez Aura Flow AI.\n\nÀ bientôt")).toContain(
      "Nomme Aura Flow dans un premier message.",
    );
    expect(refused("Bonjour,\n\nJe peux vous montrer une démo.\n\nÀ bientôt")).toContain(
      "Parle de produit ou de démo dans un premier message.",
    );
    expect(refused("Bonjour,\n\nNotre solution pourrait vous aider.\n\nÀ bientôt")).toContain(
      "Parle de produit ou de démo dans un premier message.",
    );
  });

  it("mais pas dans un message suivant", () => {
    const later = { ...dm, firstMessage: false };
    expect(refused("Bonjour,\n\nComme convenu, voici le point sur Aura Flow.\n\nÀ bientôt", later)).toEqual([]);
  });

  it("une formule enthousiaste", () => {
    expect(refused("Bonjour,\n\nJ'adore votre parcours.\n\nÀ bientôt").join(" ")).toContain("Formule enthousiaste");
  });

  it("l'absence de remerciement quand la relation est récente", () => {
    const fresh = { ...dm, mustThank: true };
    expect(refused("Bonjour Camille,\n\nVotre parcours m'a interpellé.\n\nÀ bientôt", fresh)).toContain(
      "Ne commence pas par remercier de la connexion.",
    );
    // Un « merci » en fin de message ne suffit pas : c'est la première phrase.
    expect(
      refused("Bonjour Camille,\n\nVotre parcours m'a interpellé. Merci pour la connexion.\n\nÀ bientôt", fresh),
    ).toContain("Ne commence pas par remercier de la connexion.");
    expect(refused("Bonjour Camille,\n\nMerci pour la connexion.\n\nÀ bientôt", fresh)).toEqual([]);
  });

  it("le mauvais registre", () => {
    expect(refused("Bonjour Camille,\n\nJ'ai vu que tu avances vite.\n\nÀ bientôt").join(" ")).toContain("Tutoie");
    expect(
      refused("Salut Camille,\n\nJ'ai vu que vous avancez vite.\n\nÀ bientôt", { ...dm, tutoiement: true }).join(" "),
    ).toContain("Vouvoie");
    expect(refused("Salut Camille,\n\nJ'ai vu que tu avances vite.\n\nÀ bientôt", { ...dm, tutoiement: true })).toEqual([]);
  });

  it("un passage à compléter, un texte trop long, un texte vide", () => {
    expect(refused("Bonjour [Prénom],\n\nUn mot.\n\nÀ bientôt")).toContain("Contient un passage à compléter.");
    expect(refused(`Bonjour,\n\n${"Un mot de plus. ".repeat(40)}\n\nÀ bientôt`).join(" ")).toContain("Trop long");
    expect(finaliseDm("   ", dm).issues).toEqual(["Le brouillon est vide."]);
  });
});

describe("un commentaire", () => {
  const POST =
    "Nous avons réduit nos délais de livraison de moitié en regroupant les expéditions par entrepôt régional.";
  const comment: CommentContext = { forbidden: forbiddenTerms(""), clientNames: [], postText: POST, recent: [] };
  const refused = (text: string, context: CommentContext = comment) => finaliseComment(text, context).issues;

  it("conforme : une réaction au contenu, trois phrases au plus", () => {
    const verdict = finaliseComment(
      "Le regroupement par entrepôt régional est souvent sous-estimé. Avez-vous mesuré l'effet sur les retours ?",
      comment,
    );
    expect(verdict.issues).toEqual([]);
    expect(sentencesOf(verdict.text).length).toBeLessThanOrEqual(3);
  });

  it("refuse un lien, un hashtag, plus de trois phrases", () => {
    expect(refused("Le regroupement des expéditions compte. Voir www.exemple.com")).toContain("Contient un lien.");
    expect(refused("Le regroupement des expéditions compte. #logistique")).toContain("Contient un hashtag.");
    expect(
      refused("Les délais comptent. Le regroupement aussi. Les entrepôts encore plus. Et la livraison enfin.").join(" "),
    ).toContain("Trop long : 4 phrases");
  });

  it("refuse le générique et ce qui ne reprend rien du post", () => {
    expect(refused("Super post ! Le regroupement des expéditions compte.")).toContain(
      "Formule générique, qui irait sous n'importe quel post.",
    );
    expect(refused("Merci pour ce partage sur les expéditions.")).toContain(
      "Formule générique, qui irait sous n'importe quel post.",
    );
    expect(refused("Une vraie question de fond, à creuser.")).toContain("Ne reprend rien du post collé.");
  });

  it("refuse le pitch et corrige le tiret long", () => {
    expect(refused("Chez Aura Flow nous voyons aussi le regroupement des expéditions.")).toContain(
      "Fait la promotion d'Aura Flow ou d'un produit.",
    );
    const verdict = finaliseComment(`Le regroupement ${DASH} par entrepôt ${DASH} change tout.`, comment);
    expect(hasDash(verdict.text)).toBe(false);
    expect(verdict.corrections).toContain("Tiret long retiré.");
  });

  it("refuse de commencer comme un commentaire récent", () => {
    const context = { ...comment, recent: ["Le regroupement par région, bien vu."] };
    expect(refused("Le regroupement par entrepôt est sous-estimé.", context)).toContain(
      "Commence comme un commentaire récent.",
    );
  });
});

describe("la réponse du modèle", () => {
  it("se lit en JSON, clôtures de code comprises", () => {
    expect(parseModelReply('{"text":"Bonjour","missing":""}')).toEqual({ text: "Bonjour", missing: "" });
    expect(parseModelReply('```json\n{"text":"Bonjour","missing":"le prénom"}\n```')).toEqual({
      text: "Bonjour",
      missing: "le prénom",
    });
    expect(parseModelReply("Bonjour")).toBeNull();
    expect(parseModelReply('{"missing":"x"}')).toBeNull();
  });

  it("un contexte manquant signalé par le modèle empêche le « prêt »", () => {
    const verdict = withMissing(finaliseDm(CLEAN, { ...dm, mustThank: true }), "le prénom du destinataire");
    expect(verdict.issues[0]).toBe("Contexte manquant : le prénom du destinataire");
    expect(withMissing(finaliseDm(CLEAN, { ...dm, mustThank: true }), "").issues).toEqual([]);
  });
});

describe("les consignes envoyées au modèle", () => {
  it("ne contiennent aucun tiret long (le filtre d'Alex)", () => {
    const all = [
      dmRules({ mustThank: true, firstMessage: true, tutoiement: false, maxChars: 400 }),
      dmRules({ mustThank: false, firstMessage: false, tutoiement: true, maxChars: 400 }),
      COMMENT_RULES,
      HONESTY_RULES,
    ].join("\n");
    expect(hasDash(all)).toBe(false);
  });

  it("disent le remerciement, le registre et l'interdit du premier message", () => {
    const rules = dmRules({ mustThank: true, firstMessage: true, tutoiement: false, maxChars: 400 });
    expect(rules).toContain("remercie de la connexion");
    expect(rules).toContain("Vouvoie");
    expect(rules).toContain("ne nomme jamais Aura Flow AI");
    expect(rules).toContain(DM_CLOSING);
  });
});
