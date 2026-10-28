import type { Request } from "express";
import { DeviceFingerprintService } from "../src/auth/device-fingerprint.service";

function buildRequest(
  overrides: Partial<Record<string, string>> = {},
): Request {
  const headers: Record<string, string | undefined> = {
    "user-agent":
      overrides["user-agent"] ?? "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0",
    "accept-language": overrides["accept-language"] ?? "en-US,en;q=0.9",
  };
  return {
    header: (name: string) => headers[name.toLowerCase()],
    ip: overrides.ip ?? "203.0.113.42",
    socket: { remoteAddress: "203.0.113.42" },
  } as unknown as Request;
}

describe("DeviceFingerprintService", () => {
  const service = new DeviceFingerprintService();

  it("produces a stable 32-character hex fingerprint", () => {
    const fingerprint = service.generate(buildRequest());
    expect(fingerprint).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is stable across calls for the same request attributes", () => {
    expect(service.generate(buildRequest())).toBe(
      service.generate(buildRequest()),
    );
  });

  it("groups requests from the same /24 IPv4 subnet", () => {
    const a = service.generate(buildRequest({ ip: "203.0.113.1" }));
    const b = service.generate(buildRequest({ ip: "203.0.113.254" }));
    expect(a).toBe(b);
  });

  it("differs across IPv4 /24 subnets", () => {
    const a = service.generate(buildRequest({ ip: "203.0.113.1" }));
    const b = service.generate(buildRequest({ ip: "198.51.100.1" }));
    expect(a).not.toBe(b);
  });

  it("differs across browser families", () => {
    const chrome = service.generate(
      buildRequest({ "user-agent": "Mozilla/5.0 Chrome/120.0" }),
    );
    const firefox = service.generate(
      buildRequest({ "user-agent": "Mozilla/5.0 Firefox/120.0" }),
    );
    expect(chrome).not.toBe(firefox);
  });
});
