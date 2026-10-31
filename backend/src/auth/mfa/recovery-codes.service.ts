import { randomBytes } from "node:crypto";
import { Injectable, Optional } from "@nestjs/common";
import * as argon2 from "argon2";
import { PrismaService } from "../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";

const RECOVERY_CODE_COUNT = 10;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

/**
 * AM plan section 9 "Recovery Codes": Argon2id-hashed like a password — a
 * human types these manually from a saved list, the same threat model as a
 * password, unlike an API key or magic-link token that only ever travels
 * machine-to-machine or through a single email click.
 */
@Injectable()
export class RecoveryCodesService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly audit?: AuditService) {}

  /** Regenerating always invalidates all existing codes first (plan's
   * documented "Regeneration" behavior). */
  async generate(userId: string): Promise<string[]> {
    await this.prisma.recoveryCode.deleteMany({ where: { userId } });

    const rawCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
      this.formatCode(this.generateCode()),
    );
    await this.prisma.recoveryCode.createMany({
      data: await Promise.all(
        rawCodes.map(async (code) => ({
          userId,
          codeHash: await argon2.hash(code.replace("-", "")),
        })),
      ),
    });
    await this.audit?.record({ actorId: userId, actorType: "user", eventType: "auth.mfa.recovery_codes.regenerated", category: "AUTH", severity: "HIGH", resourceType: "User", resourceId: userId });
    return rawCodes;
  }

  async verify(userId: string, rawCode: string): Promise<boolean> {
    const normalized = rawCode.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const candidates = await this.prisma.recoveryCode.findMany({
      where: { userId, usedAt: null },
    });
    for (const candidate of candidates) {
      if (
        await argon2.verify(candidate.codeHash, normalized).catch(() => false)
      ) {
        await this.prisma.recoveryCode.update({
          where: { id: candidate.id },
          data: { usedAt: new Date() },
        });
        return true;
      }
    }
    return false;
  }

  async deleteAllIfNoOtherMfaDevices(userId: string): Promise<void> {
    const remaining = await this.prisma.mfaDevice.count({ where: { userId } });
    if (remaining === 0) {
      await this.prisma.recoveryCode.deleteMany({ where: { userId } });
    }
  }

  private generateCode(): string {
    const bytes = randomBytes(8);
    let code = "";
    for (const byte of bytes) {
      code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
    return code;
  }

  /** `ABCD-EFGH` display format (plan's exact example). */
  private formatCode(code: string): string {
    return `${code.slice(0, 4)}-${code.slice(4, 8)}`;
  }
}
