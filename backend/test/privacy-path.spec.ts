import {
  applyPrivacyPolicy,
  parsePrivacyPath,
} from "../src/privacy/privacy-path";

describe("privacy policy projection", () => {
  it("projects allowlisted nested fields and array entries without mutating input", () => {
    const payload = {
      account: { name: "Ada", email: "ada@example.invalid", secret: "hidden" },
      contacts: [{ email: "one@example.invalid", phone: "111" }],
    };
    const filtered = applyPrivacyPolicy(
      payload,
      "OUTPUT",
      ["account.name", "contacts.*.email"],
      [],
    );
    expect(filtered).toEqual({
      account: { name: "Ada" },
      contacts: [{ email: "one@example.invalid" }],
    });
    expect(payload.account.secret).toBe("hidden");
  });

  it("redacts and masks only the requested path", () => {
    expect(
      applyPrivacyPolicy(
        { email: "ada@example.invalid", id: "abcd1234" },
        "OUTPUT",
        ["email", "id"],
        [
          {
            direction: "OUTPUT",
            dataPath: "email",
            action: "REDACT",
            classification: "personal",
          },
          {
            direction: "OUTPUT",
            dataPath: "id",
            action: "MASK",
            classification: "internal",
          },
        ],
      ),
    ).toEqual({ id: "****1234" });
  });

  it("blocks sensitive matches and rejects prototype paths", () => {
    expect(() =>
      applyPrivacyPolicy(
        { email: "ada@example.invalid" },
        "INPUT",
        ["email"],
        [
          {
            direction: "INPUT",
            dataPath: "email",
            action: "BLOCK",
            classification: "personal",
          },
        ],
      ),
    ).toThrow("Payload blocked by privacy policy");
    expect(() => parsePrivacyPath("__proto__.polluted")).toThrow(
      "Privacy data path is invalid",
    );
  });

  it("fails closed when a direction has no allowed fields", () => {
    expect(applyPrivacyPolicy({ secret: "x" }, "OUTPUT", [], [])).toEqual({});
  });
});
