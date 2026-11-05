import {
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { Secret, TOTP } from "otpauth";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { withTenantTransaction } from "../../database/with-tenant-transaction";
import { EncryptionService } from "./encryption.service";
import { RecoveryCodesService } from "./recovery-codes.service";
import { AuditService } from "../../audit/audit.service";

const TOTP_PERIOD_SECONDS = 30;
const ISSUER = "Company MCP";

export interface TotpSetup {
  deviceId: string;
  secret: string;
  otpauthUri: string;
}

/**
 * AM plan section 9 "TOTP Setup Flow": RFC 6238. Anti-replay dual-purposes
 * `MfaDevice.counter` as "last accepted absolute time-step" for a TOTP
 * device (the same column WebAuthn uses as its signature counter — the two
 * device types never populate both, so there is no real collision, just a
 * reused integer column rather than two single-type-use columns).
 */
@Injectable()
export class MfaTotpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly recoveryCodes: RecoveryCodesService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async setup(userId: string, email: string): Promise<TotpSetup> {
    const secret = new Secret({ size: 20 });
    const totp = new TOTP({
      issuer: ISSUER,
      label: email,
      secret,
      period: TOTP_PERIOD_SECONDS,
    });

    const device = await withTenantTransaction(this.prisma, async (tx) => {
      const pendingDevice = await tx.mfaDevice.create({
        data: {
          userId,
          type: "TOTP",
          name: "Authenticator app",
          verified: false,
          totpSecretEnc: this.encryption.encrypt(secret.base32),
        },
      });
      await this.audit?.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "auth.mfa.totp.setup_started",
        category: "AUTH",
        severity: "MEDIUM",
        resourceType: "MfaDevice",
        resourceId: pendingDevice.id,
      });
      return pendingDevice;
    });

    return {
      deviceId: device.id,
      secret: secret.base32,
      otpauthUri: totp.toString(),
    };
  }

  /** Confirms setup with the user's first live code, then issues recovery
   * codes — matches the plan's "On success: ... Store recovery codes" step. */
  async confirmSetup(
    userId: string,
    deviceId: string,
    code: string,
  ): Promise<{ recoveryCodes: string[] }> {
    return withTenantTransaction(this.prisma, async (tx) => {
      const device = await tx.mfaDevice.findFirst({
        where: { id: deviceId, userId, type: "TOTP", verified: false },
      });
      if (!device) throw new NotFoundException("Pending TOTP setup not found");
      if (!(await this.verifyAgainstDevice(device, code, tx))) {
        throw new UnauthorizedException("Invalid verification code");
      }
      const changed = await tx.mfaDevice.updateMany({
        where: { id: deviceId, userId, type: "TOTP", verified: false },
        data: { verified: true },
      });
      if (changed.count !== 1)
        throw new NotFoundException("Pending TOTP setup not found");
      const recoveryCodes = await this.recoveryCodes.generateInTransaction(
        tx,
        userId,
      );
      await this.audit?.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "auth.mfa.device.enrolled",
        category: "AUTH",
        severity: "HIGH",
        resourceType: "MfaDevice",
        resourceId: deviceId,
        metadata: { reasonCode: "totp" },
      });
      return { recoveryCodes };
    });
  }

  async disable(userId: string, deviceId: string): Promise<void> {
    await withTenantTransaction(this.prisma, async (tx) => {
      const removed = await tx.mfaDevice.deleteMany({
        where: { id: deviceId, userId, type: "TOTP" },
      });
      if (removed.count !== 1)
        throw new NotFoundException("TOTP device not found");
      await this.recoveryCodes.deleteAllIfNoOtherMfaDevices(tx, userId);
      await this.audit?.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "auth.mfa.device.removed",
        category: "AUTH",
        severity: "HIGH",
        resourceType: "MfaDevice",
        resourceId: deviceId,
        metadata: { reasonCode: "totp" },
      });
    });
  }

  /** Used by MfaService at login-completion time. */
  async verify(
    userId: string,
    code: string,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const db = tx ?? this.prisma;
    const device = await db.mfaDevice.findFirst({
      where: { userId, type: "TOTP", verified: true },
    });
    if (!device) return false;
    return this.verifyAgainstDevice(device, code, tx);
  }

  private async verifyAgainstDevice(
    device: {
      id: string;
      totpSecretEnc: string | null;
      counter: number | null;
    },
    code: string,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    if (!device.totpSecretEnc) return false;
    const secretBase32 = this.encryption.decrypt(device.totpSecretEnc);
    const totp = new TOTP({
      issuer: ISSUER,
      secret: Secret.fromBase32(secretBase32),
      period: TOTP_PERIOD_SECONDS,
    });

    const delta = totp.validate({ token: code, window: 1 });
    if (delta === null) return false;

    const currentStep = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS);
    const matchedStep = currentStep + delta;
    if (device.counter !== null && matchedStep <= device.counter) {
      // AM plan section 9 "Code not previously used (anti-replay)": the
      // same or an earlier time-step's code was already accepted.
      return false;
    }

    const db = tx ?? this.prisma;
    const changed = await db.mfaDevice.updateMany({
      where: { id: device.id, counter: device.counter },
      data: { counter: matchedStep, lastUsedAt: new Date() },
    });
    return changed.count === 1;
  }
}
