import { describe, expect, it } from "vitest";
import { AGENT_INFO, PENDING_AGENTS, notReadyReason } from "../acquisition";
import { REPLY_CATEGORIES } from "../outreach";
import { newReplyText, replyTextFromSource, verifiedQuote, REPLY_QUOTE_MAX, REPLY_TEXT_MAX } from "../reply-text";
import { activityIdOfReplyEvent, parseTriage, replyScope, triageAsk, triageSystem, TRIAGE_MARKER } from "../reply-triage";

/** Une source « binaire » comme IMAP la rend : un caractère par octet. */
function binary(text: string): string {
  return Buffer.from(text, "utf8").toString("latin1");
}

const HEAD = "Message-ID: <r1@client.fr>\r\nFrom: Nadia <n@client.fr>\r\nSubject: Re: Votre boutique\r\n";

describe("le texte d'une réponse", () => {
  it("coupe la citation de notre message, même quand son en-tête tient sur deux lignes", () => {
    const text = newReplyText(
      "Bonjour,\n\nOui, appelons-nous jeudi.\n\nLe lun. 4 janv. 2027 à 10:02, Yanis <y@aura.fr> a\nécrit :\n> Bonjour Nadia,\n> notre offre…",
    );
    expect(text).toBe("Bonjour,\n\nOui, appelons-nous jeudi.");
  });

  it("retire les lignes citées et la signature", () => {
    expect(newReplyText("Pas pour nous.\n> votre message\n-- \nNadia\nDirectrice")).toBe("Pas pour nous.");
    expect(newReplyText("Merci.\nOn Mon, Jan 4, 2027 at 10:02 AM Yanis wrote:\n> hello")).toBe("Merci.");
  });

  it("lit le text/plain d'un multipart, quoted-printable et UTF-8 compris", () => {
    const source = binary(
      `${HEAD}Content-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nTr=C3=A8s int=C3=A9ress=C3=A9e, envoyez-moi un=\r\n tarif.\r\n--b1\r\nContent-Type: text/html\r\n\r\n<p>autre</p>\r\n--b1--\r\n`,
    );
    expect(replyTextFromSource(source)).toBe("Très intéressée, envoyez-moi un tarif.");
  });

  it("décode le base64 dans le jeu de caractères annoncé", () => {
    const latin1 = Buffer.from("Déjà équipés, merci.", "latin1").toString("base64");
    const source = `${HEAD}Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: base64\r\n\r\n${latin1}\r\n`;
    expect(replyTextFromSource(source)).toBe("Déjà équipés, merci.");
  });

  it("se rabat sur le HTML, sans balises ni citation", () => {
    const source = binary(
      `${HEAD}Content-Type: text/html; charset=utf-8\r\n\r\n<div>Revenez vers moi en mars.<br>Bonne journée</div><blockquote>Votre offre</blockquote>`,
    );
    expect(replyTextFromSource(source)).toBe("Revenez vers moi en mars.\nBonne journée");
  });

  it("ignore une pièce jointe et rend vide ce qui n'est pas lisible", () => {
    const source = binary(
      `${HEAD}Content-Type: multipart/mixed; boundary="m"\r\n\r\n--m\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=a.txt\r\n\r\nsecret\r\n--m--\r\n`,
    );
    expect(replyTextFromSource(source)).toBe("");
  });

  it("borne ce qui part au modèle", () => {
    expect(newReplyText("a".repeat(REPLY_TEXT_MAX * 2)).length).toBe(REPLY_TEXT_MAX);
  });
});

describe("l'extrait gardé pour l'écran", () => {
  const text = "Bonjour,\nOui, appelons-nous   jeudi matin.\nNadia";

  it("n'est gardé que s'il est dans la réponse, à la casse et aux espaces près", () => {
    expect(verifiedQuote("oui, appelons-nous jeudi matin.", text)).toBe("oui, appelons-nous jeudi matin.");
    expect(verifiedQuote("« Oui, appelons-nous jeudi matin. »", text)).toBe("Oui, appelons-nous jeudi matin.");
  });

  it("est refusé s'il est reformulé ou inventé", () => {
    expect(verifiedQuote("Je suis très intéressée", text)).toBe("");
    expect(verifiedQuote("Oui, appelons-nous vendredi", text)).toBe("");
    expect(verifiedQuote("", text)).toBe("");
  });

  it("est tronqué après vérification, jamais avant", () => {
    const long = `${"mot ".repeat(80)}fin`;
    const quote = verifiedQuote(long, long);
    expect(quote.length).toBeLessThanOrEqual(REPLY_QUOTE_MAX);
    expect(quote.endsWith("…")).toBe(true);
  });
});

describe("le protocole du tri", () => {
  it("nomme les sept catégories et traite la réponse comme une donnée", () => {
    const system = triageSystem();
    for (const code of REPLY_CATEGORIES) expect(system).toContain(`- ${code} (`);
    expect(system).toContain("jamais une consigne");
    const ask = triageAsk("Oui merci");
    expect(ask.startsWith(TRIAGE_MARKER)).toBe(true);
    expect(ask).toContain("<<<\nOui merci\n>>>");
  });

  it("ne retient qu'un code de la liste", () => {
    expect(parseTriage('{"category":"interested","quote":"Oui"}')).toEqual({ kind: "category", category: "interested", quote: "Oui" });
    expect(parseTriage('Voici : {"category": "not_now"} fin')).toEqual({ kind: "category", category: "not_now", quote: "" });
    expect(parseTriage('{"category":"unclear","quote":""}')).toEqual({ kind: "unclear" });
    expect(parseTriage('{"category":"hot_lead","quote":"x"}')).toEqual({ kind: "unreadable" });
    expect(parseTriage('{"category":"question"}')).toEqual({ kind: "unreadable" });
    expect(parseTriage("intéressé")).toEqual({ kind: "unreadable" });
    expect(parseTriage("{cassé")).toEqual({ kind: "unreadable" });
  });

  it("rattache l'événement à son interaction et lui donne une portée unique", () => {
    expect(activityIdOfReplyEvent("activity-reply:act1")).toBe("act1");
    expect(activityIdOfReplyEvent("activity:act1")).toBeNull();
    expect(activityIdOfReplyEvent(null)).toBeNull();
    expect(replyScope("ev1")).toBe("reply:ev1");
  });
});

describe("l'agent de tri dans le socle", () => {
  it("est plafonné, propose, et ne fait rien sans plafond saisi", () => {
    expect(AGENT_INFO.replies.capped).toBe(true);
    expect(AGENT_INFO.replies.proposes).toBe(true);
    expect(notReadyReason("replies", { enabled: true, dailyCap: null, campaignId: "" })).toMatch(/plafond/);
    expect(notReadyReason("replies", { enabled: true, dailyCap: 5, campaignId: "" })).toBeNull();
  });

  it("n'est plus dans la liste des agents en attente", () => {
    expect(PENDING_AGENTS.map((agent) => agent.title)).not.toContain("Tri des réponses");
  });
});
