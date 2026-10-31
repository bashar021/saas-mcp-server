import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Request } from "express";
import { isApiKeySessionId } from "../auth/api-key/api-key.service";
import { PrismaService } from "../database/prisma.service";
import { withOrganizationTransaction } from "../database/with-tenant-transaction";

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const user = request.user;
    if (!user || isApiKeySessionId(user.sessionId))
      throw new NotFoundException();
    const principal = await this.prisma.user.findFirst({
      where: {
        id: user.userId,
        status: "ACTIVE",
        deletedAt: null,
        isPlatformAdmin: true,
      },
      select: { id: true },
    });
    const session = await withOrganizationTransaction(
      this.prisma,
      user.organizationId,
      (tx) =>
        tx.session.findFirst({
          where: {
            id: user.sessionId,
            userId: user.userId,
            organizationId: user.organizationId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          select: { mfaVerified: true },
        }),
    );
    if (!principal || !session?.mfaVerified) throw new NotFoundException();
    return true;
  }
}
