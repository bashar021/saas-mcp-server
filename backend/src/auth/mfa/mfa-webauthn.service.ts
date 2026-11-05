import {
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import type { Prisma } from "@prisma/client";
import { loadEnvironment } from "../../config/environment";
import { PrismaService } from "../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { withTenantTransaction } from "../../database/with-tenant-transaction";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * AM plan section 9 WebAuthn flow. `rpID`/`origin` are derived from
 * JWT_ISSUER (this project's own base origin, already reused by OAuth/SAML
 * for the same purpose) rather than a fourth separate env var.
 */
@Injectable()
export class MfaWebauthnService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  private rpId(): string {
    return new URL(loadEnvironment().JWT_ISSUER).hostname;
  }

  private origin(): string {
    return new URL(loadEnvironment().JWT_ISSUER).origin;
  }

  async generateRegistrationOptions(
    userId: string,
    email: string,
    name: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const existingCredentials = await this.prisma.mfaDevice.findMany({
      where: { userId, type: "WEBAUTHN", verified: true },
      select: { credentialId: true, transports: true },
    });

    const options = await generateRegistrationOptions({
      rpName: "Company MCP",
      rpID: this.rpId(),
      userName: email,
      userDisplayName: name,
      attestationType: "none",
      excludeCredentials: existingCredentials
        .filter((c): c is { credentialId: string; transports: string[] } =>
          Boolean(c.credentialId),
        )
        .map((c) => ({ id: c.credentialId, transports: c.transports })),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "preferred",
      },
    });

    await this.storeChallenge(userId, options.challenge);
    return options;
  }

  async verifyRegistration(
    userId: string,
    name: string,
    response: RegistrationResponseJSON,
  ): Promise<{ deviceId: string }> {
    const challenge = await this.consumeChallenge(userId);
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: this.origin(),
      expectedRPID: this.rpId(),
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new UnauthorizedException(
        "WebAuthn registration could not be verified",
      );
    }

    const { credential } = verification.registrationInfo;
    return withTenantTransaction(this.prisma, async (tx) => {
      const device = await tx.mfaDevice.create({
        data: {
          userId,
          type: "WEBAUTHN",
          name,
          verified: true,
          credentialId: credential.id,
          publicKey: Buffer.from(credential.publicKey).toString("base64url"),
          counter: credential.counter,
          transports: credential.transports ?? [],
        },
      });
      await this.audit?.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "auth.mfa.device.enrolled",
        category: "AUTH",
        severity: "HIGH",
        resourceType: "MfaDevice",
        resourceId: device.id,
        metadata: { reasonCode: "webauthn" },
      });
      return { deviceId: device.id };
    });
  }

  async generateAuthenticationOptions(
    userId: string,
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const devices = await this.prisma.mfaDevice.findMany({
      where: { userId, type: "WEBAUTHN", verified: true },
      select: { credentialId: true, transports: true },
    });
    const options = await generateAuthenticationOptions({
      rpID: this.rpId(),
      userVerification: "preferred",
      allowCredentials: devices
        .filter((d): d is { credentialId: string; transports: string[] } =>
          Boolean(d.credentialId),
        )
        .map((d) => ({ id: d.credentialId, transports: d.transports })),
    });
    await this.storeChallenge(userId, options.challenge);
    return options;
  }

  async verifyAuthentication(
    userId: string,
    response: AuthenticationResponseJSON,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const db = tx ?? this.prisma;
    const challenge = await this.consumeChallenge(userId, tx);
    const device = await db.mfaDevice.findFirst({
      where: {
        userId,
        type: "WEBAUTHN",
        verified: true,
        credentialId: response.id,
      },
    });
    if (!device || !device.publicKey || device.counter === null) {
      return false;
    }

    const credential: WebAuthnCredential = {
      id: device.credentialId!,
      publicKey: new Uint8Array(Buffer.from(device.publicKey, "base64url")),
      counter: device.counter,
      transports: device.transports as WebAuthnCredential["transports"],
    };

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origin(),
        expectedRPID: this.rpId(),
        credential,
      });
    } catch {
      return false;
    }

    if (!verification.verified) return false;

    const changed = await db.mfaDevice.updateMany({
      where: { id: device.id, counter: device.counter },
      data: {
        counter: verification.authenticationInfo.newCounter,
        lastUsedAt: new Date(),
      },
    });
    return changed.count === 1;
  }

  async disable(userId: string, deviceId: string): Promise<void> {
    const device = await this.prisma.mfaDevice.findFirst({
      where: { id: deviceId, userId, type: "WEBAUTHN" },
    });
    if (!device) throw new NotFoundException("Security key not found");
    await withTenantTransaction(this.prisma, async (tx) => {
      await tx.mfaDevice.delete({ where: { id: deviceId } });
      await this.audit?.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "auth.mfa.device.removed",
        category: "AUTH",
        severity: "HIGH",
        resourceType: "MfaDevice",
        resourceId: deviceId,
        metadata: { reasonCode: "webauthn" },
      });
    });
  }

  private async storeChallenge(
    userId: string,
    challenge: string,
  ): Promise<void> {
    // One live ceremony per user at a time is enough for this project's
    // scope — a new ceremony simply supersedes any unfinished one.
    await this.prisma.webauthnChallenge.deleteMany({ where: { userId } });
    await this.prisma.webauthnChallenge.create({
      data: {
        userId,
        challenge,
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      },
    });
  }

  private async consumeChallenge(
    userId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const db = tx ?? this.prisma;
    const record = await db.webauthnChallenge.findFirst({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    });
    if (!record) {
      throw new UnauthorizedException("No pending WebAuthn ceremony");
    }
    const consumed = await db.webauthnChallenge.deleteMany({
      where: { id: record.id, userId, expiresAt: { gt: new Date() } },
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException("No pending WebAuthn ceremony");
    }
    return record.challenge;
  }
}
