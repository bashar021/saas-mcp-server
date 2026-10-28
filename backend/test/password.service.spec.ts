import { BadRequestException } from "@nestjs/common";
import { PasswordService } from "../src/auth/password.service";

describe("PasswordService", () => {
  const service = new PasswordService();

  it("hashes and verifies a password round-trip", async () => {
    const hash = await service.hash("Sup3rSecret!");
    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(service.verify(hash, "Sup3rSecret!")).resolves.toBe(true);
    await expect(service.verify(hash, "wrong-password")).resolves.toBe(false);
  });

  it("never throws on a malformed stored hash (returns false instead)", async () => {
    await expect(service.verify("not-a-real-hash", "anything")).resolves.toBe(
      false,
    );
  });

  it("dummyVerify resolves without throwing (constant-time enumeration guard)", async () => {
    await expect(service.dummyVerify()).resolves.toBeUndefined();
  });

  it.each([
    ["short", "Sh0rt"],
    ["no uppercase", "lowercase123"],
    ["no lowercase", "UPPERCASE123"],
    ["no digit", "NoDigitsHere"],
  ])("rejects a password that is %s", (_label, password) => {
    expect(() => service.validateStrength(password)).toThrow(
      BadRequestException,
    );
  });

  it("accepts a password meeting every requirement", () => {
    expect(() => service.validateStrength("ValidPass1")).not.toThrow();
  });
});
