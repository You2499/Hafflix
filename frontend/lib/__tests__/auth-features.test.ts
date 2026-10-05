import { describe, it, expect } from "vitest";
import { evaluatePasswordEntropy } from "../password-entropy";

describe("evaluatePasswordEntropy", () => {
  it("returns score 0 for empty password", () => {
    const result = evaluatePasswordEntropy("");
    expect(result.score).toBe(0);
    expect(result.label).toBe("Very Weak");
  });

  it("rates common passwords as weak", () => {
    const result = evaluatePasswordEntropy("password123");
    expect(result.score).toBeLessThanOrEqual(1);
    expect(result.warning).toBeDefined();
  });

  it("rates high-entropy passwords as strong", () => {
    const result = evaluatePasswordEntropy("HafflixCinema2026!#UltraSecure");
    expect(result.score).toBeGreaterThanOrEqual(3);
    expect(result.label).toMatch(/Good|Strong/);
  });
});

describe("Username validation rules", () => {
  const isValidUsername = (u: string) => {
    const clean = u.trim().toLowerCase();
    return clean.length >= 3 && clean.length <= 20 && /^[a-zA-Z0-9_]+$/.test(clean);
  };

  it("validates valid usernames correctly", () => {
    expect(isValidUsername("udit")).toBe(true);
    expect(isValidUsername("sourav_99")).toBe(true);
    expect(isValidUsername("gagan")).toBe(true);
  });

  it("rejects too short or too long usernames", () => {
    expect(isValidUsername("ab")).toBe(false);
    expect(isValidUsername("a".repeat(21))).toBe(false);
  });

  it("rejects usernames with spaces or special characters", () => {
    expect(isValidUsername("user name")).toBe(false);
    expect(isValidUsername("user@name")).toBe(false);
    expect(isValidUsername("user-name")).toBe(false);
  });
});

