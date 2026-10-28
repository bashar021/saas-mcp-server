import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { Request } from "express";

/**
 * AUTH plan section 20: advisory anomaly-detection signal, NOT a security
 * boundary — a sophisticated attacker can spoof every component. Used only
 * to populate Session.deviceFingerprint for session-list display and future
 * "new device" detection.
 */
@Injectable()
export class DeviceFingerprintService {
  generate(request: Request): string {
    const userAgent = this.normalizeUserAgent(
      request.header("user-agent") ?? "",
    );
    const ipPrefix = this.extractIpPrefix(
      request.ip ?? request.socket.remoteAddress ?? "",
    );
    const language = this.extractPrimaryLanguage(
      request.header("accept-language") ?? "",
    );
    return createHash("sha256")
      .update(`${userAgent}|${ipPrefix}|${language}`)
      .digest("hex")
      .slice(0, 32);
  }

  private normalizeUserAgent(userAgent: string): string {
    const browser =
      /(Chrome|Firefox|Safari|Edge|Opera)/.exec(userAgent)?.[1] ?? "Unknown";
    const os =
      /(Windows|Mac OS|Linux|Android|iOS)/.exec(userAgent)?.[1] ?? "Unknown";
    return `${browser}/${os}`;
  }

  private extractIpPrefix(ip: string): string {
    const cleaned = ip.replace(/^::ffff:/, "");
    if (cleaned.includes(".")) {
      return `${cleaned.split(".").slice(0, 3).join(".")}.0`;
    }
    return cleaned.split(":").slice(0, 3).join(":");
  }

  private extractPrimaryLanguage(acceptLanguage: string): string {
    return acceptLanguage.split(",")[0]?.split(";")[0]?.trim() || "en";
  }
}
