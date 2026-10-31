import { randomBytes, createHash } from "node:crypto";
import { Injectable, Optional, UnauthorizedException } from "@nestjs/common";
import { PrismaService } from "../../database/prisma.service";
import { AccountLinkingService } from "../account-linking.service";
import { AuthService, type LoginOutcome } from "../auth.service";
import { AuthMetricsService } from "../auth-metrics.service";
import { EmailDeliveryService } from "../../email/email-delivery.service";

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;

@Injectable()
export class MagicLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accountLinking: AccountLinkingService,
    private readonly authService: AuthService,
    private readonly metrics: AuthMetricsService,
    @Optional() private readonly email?: EmailDeliveryService,
  ) {}

  async request(email: string, ipAddress: string): Promise<void> {
    const normalizedEmail = email.toLowerCase().trim();
    const rawToken = randomBytes(32).toString("hex");
    await this.prisma.$transaction(async (tx) => {
      await tx.magicLinkToken.create({
        data: {
          email: normalizedEmail,
          tokenHash: this.hash(rawToken),
          expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS),
          ipAddress,
        },
      });
      await this.email?.enqueue(tx, normalizedEmail, "magic_link", {
        token: rawToken,
      });
    });
    this.metrics.magicLinkTotal.inc({ status: "requested" });
  }

  async consume(
    rawToken: string,
    meta: { ipAddress: string; userAgent: string },
  ): Promise<LoginOutcome> {
    const tokenHash = this.hash(rawToken);
    const token = await this.prisma.magicLinkToken.findUnique({
      where: { tokenHash },
    });

    if (!token || token.usedAt || token.expiresAt < new Date()) {
      this.metrics.magicLinkTotal.inc({ status: "invalid" });
      throw new UnauthorizedException("Invalid or expired magic link");
    }

    // Single-use: removed outright (schema.prisma comment on MagicLinkToken)
    // rather than merely flagged, since there is no reuse-detection/audit
    // value in keeping a consumed login link around the way a revoked
    // Session is kept.
    await this.prisma.magicLinkToken.delete({ where: { id: token.id } });

    const derivedName = token.email.split("@")[0] ?? token.email;
    const { user, membership } =
      await this.accountLinking.findOrCreateUserByEmail(
        token.email,
        derivedName,
      );

    const outcome = await this.authService.establishSession(
      { id: user.id, name: user.name, email: user.email },
      membership,
      { ...meta, authMethod: "MAGIC_LINK" },
    );
    this.metrics.magicLinkTotal.inc({
      status: outcome.kind === "mfa_required" ? "mfa_required" : "success",
    });
    return outcome;
  }

  private hash(raw: string): string {
    return createHash("sha256").update(raw).digest("hex");
  }
}
