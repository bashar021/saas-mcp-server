import { Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  listPublic() {
    const now = new Date();
    return this.prisma.billingProduct.findMany({
      where: { active: true },
      select: {
        slug: true,
        name: true,
        description: true,
        orgPlan: true,
        displayOrder: true,
        trialDays: true,
        prices: {
          where: { status: "ACTIVE" },
          select: {
            nickname: true,
            unitAmount: true,
            currency: true,
            interval: true,
            intervalCount: true,
            type: true,
            lookupKey: true,
            version: true,
          },
          orderBy: [{ currency: "asc" }, { interval: "asc" }, { version: "desc" }],
        },
        entitlements: {
          where: {
            entitlementType: "feature",
            effectiveFrom: { lte: now },
            OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
          },
          select: { entitlementKey: true, value: true },
          orderBy: [{ entitlementKey: "asc" }, { version: "desc" }],
        },
      },
      orderBy: [{ displayOrder: "asc" }, { slug: "asc" }],
    });
  }
}
