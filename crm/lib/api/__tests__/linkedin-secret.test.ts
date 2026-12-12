import { describe, expect, it } from "vitest";
import { openToken, sealToken } from "../linkedin-secret";

describe("le jeton scellé", () => {
  const token = "AQX" + "x".repeat(500);

  it("se rouvre avec le même secret, et ne contient pas le jeton en clair", () => {
    const sealed = sealToken(token, "secret-a");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain(token.slice(0, 40));
    expect(openToken(sealed, "secret-a")).toBe(token);
  });

  it("deux scellés du même jeton diffèrent (IV aléatoire)", () => {
    expect(sealToken(token, "s")).not.toBe(sealToken(token, "s"));
  });

  it("un autre secret, une altération, un format inconnu : null", () => {
    const sealed = sealToken(token, "secret-a");
    expect(openToken(sealed, "secret-b")).toBeNull();
    const parts = sealed.split(".");
    const last = parts[3] ?? "";
    const flipped = [parts[0], parts[1], parts[2], (last[0] === "A" ? "B" : "A") + last.slice(1)].join(".");
    expect(openToken(flipped, "secret-a")).toBeNull();
    expect(openToken("v2.a.b.c", "secret-a")).toBeNull();
    expect(openToken(sealed, "")).toBeNull();
  });

  it("refuse de sceller sans secret", () => {
    expect(() => sealToken(token, "")).toThrow(/LINKEDIN_CLIENT_SECRET/);
  });
});
