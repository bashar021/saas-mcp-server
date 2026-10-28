import { createHmac, timingSafeEqual } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { loadEnvironment } from "../../config/environment";
import type { OAuthProviderKey } from "./oauth-provider.interface";

const STATE_TTL_MS = 10 * 60 * 1000;

export interface OAuthStatePayload {
  provider: OAuthProviderKey;
  codeVerifier: string;
  nonce: string;
  state: string;
  returnUrl?: string;
  issuedAt: number;
}

/**
 * AM plan section 5 "Security: State Parameter & CSRF Protection": the state
 * is HMAC-signed (not encrypted — it carries no secret an attacker couldn't
 * already see by inspecting the authorization URL) and carried in an
 * httpOnly cookie, verified on callback. This is the SAME double-submit
 * principle as CsrfMiddleware, applied to the one cross-site redirect flow
 * in this project where SameSite=Strict cannot apply (see
 * OAUTH_STATE_COOKIE_OPTIONS — SameSite=Lax is required so the cookie
 * survives the IdP's top-level GET redirect back to our callback).
 */
@Injectable()
export class OAuthStateService {
  private readonly secret: string;

  constructor() {
    this.secret = loadEnvironment().OAUTH_STATE_SECRET;
  }

  sign(payload: OAuthStatePayload): string {
    const json = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const mac = this.hmac(json);
    return `${json}.${mac}`;
  }

  verify(cookieValue: string, expectedStateParam: string): OAuthStatePayload {
    const [json, mac] = cookieValue.split(".");
    if (!json || !mac) {
      throw new UnauthorizedException("Malformed OAuth state cookie");
    }
    const expectedMac = this.hmac(json);
    const macBuffer = Buffer.from(mac);
    const expectedMacBuffer = Buffer.from(expectedMac);
    if (
      macBuffer.length !== expectedMacBuffer.length ||
      !timingSafeEqual(macBuffer, expectedMacBuffer)
    ) {
      throw new UnauthorizedException("OAuth state signature invalid");
    }

    let payload: OAuthStatePayload;
    try {
      payload = JSON.parse(
        Buffer.from(json, "base64url").toString("utf8"),
      ) as OAuthStatePayload;
    } catch {
      throw new UnauthorizedException("Malformed OAuth state payload");
    }

    if (Date.now() - payload.issuedAt > STATE_TTL_MS) {
      throw new UnauthorizedException("OAuth state expired");
    }
    if (payload.state !== expectedStateParam) {
      throw new UnauthorizedException("OAuth state mismatch");
    }
    return payload;
  }

  private hmac(json: string): string {
    return createHmac("sha256", this.secret).update(json).digest("base64url");
  }
}
