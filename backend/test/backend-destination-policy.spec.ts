import {
  isPublicIpv4,
  validatedPath,
} from "../src/backend-services/safe-http-executor.service";

describe("backend destination policy", () => {
  it.each([
    "0.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
  ])("rejects non-public address %s", (address) => {
    expect(isPublicIpv4(address)).toBe(false);
  });

  it("allows ordinary public IPv4 and blocks path traversal and query escapes", () => {
    expect(isPublicIpv4("8.8.8.8")).toBe(true);
    expect(validatedPath("/v1/weather")).toBe("/v1/weather");
    expect(() => validatedPath("/v1/../admin")).toThrow();
    expect(() => validatedPath("/v1/%2e%2e/admin")).toThrow();
    expect(() => validatedPath("//attacker.invalid/path")).toThrow();
  });
});
