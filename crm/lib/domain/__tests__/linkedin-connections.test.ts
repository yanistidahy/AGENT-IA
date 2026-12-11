import { describe, expect, it } from "vitest";
import {
  addToIndex,
  indexContacts,
  matchConnection,
  parseConnectedOn,
  parseConnections,
} from "../linkedin-connections";

/**
 * **L'export « Connections » de LinkedIn, lu sans base.**
 *
 * Le fichier réel commence par quelques lignes de notes, puis l'en-tête. Les
 * tests partent de cette forme, guillemets et virgule dans une cellule compris.
 */

const EXPORT = [
  "Notes:",
  '"When exporting your connection data, you may notice that some of the email addresses are missing. You will only see email addresses for connections who have allowed their connections to see or download their email address."',
  "",
  "First Name,Last Name,URL,Email Address,Company,Position,Connected On",
  "Camille,Durand,https://www.linkedin.com/in/camille-durand,camille@maison-durand.fr,Maison Durand,Directrice e-commerce,10 Dec 2026",
  'Léa,Martin,https://www.linkedin.com/in/lea-martin/,,"Atelier Martin, Paris",Fondatrice,08 Dec 2026',
  "Sans,Adresse,,,Nulle Part,Rien,01 Dec 2026",
  "Hugo,Petit,linkedin.com/in/hugo-petit,HUGO@Petit.io,Petit & Fils,CEO,pas une date",
].join("\n");

describe("la lecture du fichier", () => {
  const parsed = parseConnections(EXPORT);

  it("ignore les lignes de notes et trouve l'en-tête", () => {
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file.notes).toBeGreaterThanOrEqual(2);
    expect(parsed.file.rows.map((row) => row.firstName)).toEqual(["Camille", "Léa", "Hugo"]);
  });

  it("garde une virgule entre guillemets dans sa cellule", () => {
    if (!parsed.ok) return;
    expect(parsed.file.rows[1]?.company).toBe("Atelier Martin, Paris");
    expect(parsed.file.rows[1]?.position).toBe("Fondatrice");
  });

  it("compte les lignes sans adresse et les dates illisibles au lieu de les deviner", () => {
    if (!parsed.ok) return;
    expect(parsed.file.withoutUrl).toBe(1);
    expect(parsed.file.unreadableDates).toBe(1);
    expect(parsed.file.rows[2]?.connectedOn).toBeNull();
  });

  it("normalise l'adresse du profil et l'email pour le rapprochement", () => {
    if (!parsed.ok) return;
    const [camille, lea, hugo] = parsed.file.rows;
    expect(camille?.urlKey).toBe(lea?.urlKey.replace("lea-martin", "camille-durand"));
    expect(hugo?.email).toBe("hugo@petit.io");
    expect(hugo?.urlKey).toContain("hugo-petit");
  });

  it("refuse un fichier qui n'est pas l'export, en nommant l'en-tête attendu", () => {
    const other = parseConnections("Prénom;Nom;Email\nCamille;Durand;c@d.fr");
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.message).toContain("First Name, Last Name, URL, Connected On");
  });
});

describe("la date de connexion", () => {
  it("lit le format de l'export, le français et l'ISO, à midi UTC", () => {
    expect(parseConnectedOn("10 Dec 2026")?.toISOString()).toBe("2026-12-10T12:00:00.000Z");
    expect(parseConnectedOn("3 févr. 2026")?.toISOString()).toBe("2026-02-03T12:00:00.000Z");
    expect(parseConnectedOn("2026-08-01")?.toISOString()).toBe("2026-08-01T12:00:00.000Z");
  });

  it("rend nul plutôt qu'une date inventée", () => {
    expect(parseConnectedOn("")).toBeNull();
    expect(parseConnectedOn("31 Feb 2026")).toBeNull();
    expect(parseConnectedOn("12/10/2026")).toBeNull();
    expect(parseConnectedOn("10 Foo 2026")).toBeNull();
  });
});

describe("le rapprochement avec les fiches", () => {
  const index = indexContacts([
    { id: "c1", linkedin: "https://linkedin.com/in/camille-durand/", email: "autre@exemple.fr" },
    { id: "c2", linkedin: "", email: "Lea@Atelier-Martin.fr" },
    { id: "c3", linkedin: "", email: "double@exemple.fr" },
    { id: "c4", linkedin: "", email: "double@exemple.fr" },
    { id: "c5", linkedin: "www.linkedin.com/in/jumeau", email: "" },
    { id: "c6", linkedin: "https://www.linkedin.com/in/jumeau/", email: "" },
  ]);
  const key = (slug: string) => {
    const parsed = parseConnections(
      `First Name,Last Name,URL,Email Address,Company,Position,Connected On\nA,B,https://www.linkedin.com/in/${slug},,,,`,
    );
    return parsed.ok ? (parsed.file.rows[0]?.urlKey ?? "") : "";
  };

  it("reconnaît d'abord par l'adresse LinkedIn, quelle que soit son écriture", () => {
    expect(matchConnection({ urlKey: key("camille-durand"), email: "" }, index)).toEqual({
      kind: "matched_url",
      contactId: "c1",
    });
  });

  it("puis par l'email, casse pliée", () => {
    expect(matchConnection({ urlKey: key("lea-martin"), email: "lea@atelier-martin.fr" }, index)).toEqual({
      kind: "matched_email",
      contactId: "c2",
    });
  });

  it("l'adresse LinkedIn gagne sur l'email quand les deux désignent des fiches différentes", () => {
    expect(matchConnection({ urlKey: key("camille-durand"), email: "lea@atelier-martin.fr" }, index)).toEqual({
      kind: "matched_url",
      contactId: "c1",
    });
  });

  it("plusieurs fiches pour la même clé : ambigu, jamais un choix", () => {
    const byEmail = matchConnection({ urlKey: key("inconnu"), email: "double@exemple.fr" }, index);
    expect(byEmail.kind).toBe("ambiguous");
    if (byEmail.kind === "ambiguous") expect([...byEmail.contactIds].sort()).toEqual(["c3", "c4"]);
    expect(matchConnection({ urlKey: key("jumeau"), email: "" }, index).kind).toBe("ambiguous");
  });

  it("personne : aucune correspondance, et la fiche créée entre dans l'index", () => {
    const row = { urlKey: key("nouvelle"), email: "nouvelle@exemple.fr" };
    expect(matchConnection(row, index)).toEqual({ kind: "none" });
    addToIndex(index, { id: "c9", linkedin: "https://www.linkedin.com/in/nouvelle", email: "nouvelle@exemple.fr" });
    expect(matchConnection(row, index)).toEqual({ kind: "matched_url", contactId: "c9" });
  });
});
