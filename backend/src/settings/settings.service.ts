import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import type {
  UpdateNotificationPreferencesDto,
  UpdateOrganizationSecuritySettingsDto,
  UpdateOrganizationSettingsDto,
  UpdateProfileDto,
} from "./settings.dto";
import { ipMatchesCidr } from "../ip-security/ip-range";

const PROFILE_LOCALES = new Set([
  "en-US",
  "en-GB",
  "en-AU",
  "en-CA",
  "en-IN",
  "de-DE",
  "fr-FR",
  "es-ES",
  "pt-BR",
  "ja-JP",
  "ko-KR",
  "zh-CN",
  "zh-TW",
  "ar-SA",
  "hi-IN",
  "it-IT",
  "nl-NL",
  "pl-PL",
  "ru-RU",
  "sv-SE",
  "tr-TR",
  "uk-UA",
  "vi-VN",
  "th-TH",
  "id-ID",
]);
const FORCED_ON = ["emailOnSuspiciousLogin", "emailOnPasswordChange"] as const;
const PREFERENCE_FIELDS = [
  ...FORCED_ON,
  "emailOnNewDevice",
  "emailOnApiKeyCreated",
  "emailOnInvoicePaid",
  "emailOnPaymentFailed",
  "emailOnSubscriptionChange",
  "emailOnMemberJoined",
  "emailOnMemberRemoved",
  "emailOnRoleChanged",
  "emailOnToolPublished",
  "emailOnToolExecutionFail",
  "emailOnWebhookDisabled",
  "emailProductUpdates",
  "emailMaintenanceAlerts",
] as const;
const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "app",
  "auth",
  "billing",
  "dashboard",
  "docs",
  "health",
  "login",
  "platform",
  "settings",
  "status",
  "support",
  "webhook",
  "webhooks",
]);
const DEFAULT_SECURITY_SETTINGS = {
  mfaRequired: false,
  sessionTimeoutMinutes: 1440,
  passwordPolicy: {
    minLength: 8,
    requireUppercase: true,
    requireNumber: true,
    requireSpecialChar: false,
  },
  ipAllowlistEnabled: false,
  apiKeyMaxAgeDays: null as number | null,
};

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  getProfile(userId: string) {
    if (requireTenantContext().userId !== userId) throw new NotFoundException("Profile not found");
    return withTenantTransaction(this.prisma, async (tx) => {
      const profile = await tx.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: {
          id: true,
          email: true,
          name: true,
          avatarUrl: true,
          timezone: true,
          locale: true,
          bio: true,
          phoneNumber: true,
          profileVersion: true,
          createdAt: true,
        },
      });
      if (!profile) throw new NotFoundException("Profile not found");
      return profile;
    });
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    if (dto.timezone && !this.isTimezone(dto.timezone)) {
      throw new BadRequestException(
        "timezone must be a supported IANA timezone",
      );
    }
    if (dto.locale && !PROFILE_LOCALES.has(dto.locale)) {
      throw new BadRequestException("locale is not supported");
    }
    const data: Prisma.UserUpdateManyMutationInput = {
      profileVersion: { increment: 1 },
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.timezone !== undefined ? { timezone: dto.timezone } : {}),
      ...(dto.locale !== undefined ? { locale: dto.locale } : {}),
      ...(dto.bio !== undefined ? { bio: dto.bio?.trim() || null } : {}),
      ...(dto.phoneNumber !== undefined
        ? { phoneNumber: dto.phoneNumber || null }
        : {}),
    };
    return withTenantTransaction(this.prisma, async (tx) => {
      const changed = await tx.user.updateMany({
        where: {
          id: userId,
          profileVersion: dto.expectedVersion,
          deletedAt: null,
        },
        data,
      });
      if (changed.count !== 1) {
        const user = await tx.user.findFirst({
          where: { id: userId, deletedAt: null },
          select: { id: true },
        });
        if (!user) throw new NotFoundException("Profile not found");
        throw new ConflictException("Profile changed; reload and retry");
      }
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "user.profile.updated",
        category: "AUTH",
        resourceType: "User",
        resourceId: userId,
      });
      return tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          name: true,
          avatarUrl: true,
          timezone: true,
          locale: true,
          bio: true,
          phoneNumber: true,
          profileVersion: true,
        },
      });
    });
  }

  async getNotificationPreferences(userId: string) {
    if (requireTenantContext().userId !== userId) throw new NotFoundException("Preferences not found");
    return withTenantTransaction(this.prisma, async (tx) => {
      const row = await tx.userNotificationPreference.upsert({
        where: { userId },
        create: { userId },
        update: {},
      });
      const { id: _id, userId: _userId, ...preferences } = row;
      void _id;
      void _userId;
      return { preferences, version: row.version, forcedOn: FORCED_ON };
    });
  }

  async updateNotificationPreferences(
    userId: string,
    dto: UpdateNotificationPreferencesDto,
  ) {
    const values = Object.fromEntries(
      PREFERENCE_FIELDS.filter((field) => dto[field] !== undefined).map(
        (field) => [
          field,
          FORCED_ON.includes(field as (typeof FORCED_ON)[number])
            ? true
            : dto[field],
        ],
      ),
    );
    return withTenantTransaction(this.prisma, async (tx) => {
      let current = await tx.userNotificationPreference.findUnique({
        where: { userId },
      });
      if (!current) {
        current = await tx.userNotificationPreference.create({
          data: { userId },
        });
      }
      if (current.version !== dto.expectedVersion) {
        throw new ConflictException(
          "Notification preferences changed; reload and retry",
        );
      }
      const changed = await tx.userNotificationPreference.updateMany({
        where: { userId, version: dto.expectedVersion },
        data: { ...values, version: { increment: 1 } },
      });
      if (changed.count !== 1)
        throw new ConflictException(
          "Notification preferences changed; reload and retry",
        );
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "user.notification_preferences.updated",
        category: "AUTH",
        resourceType: "UserNotificationPreference",
        resourceId: userId,
      });
      const row = await tx.userNotificationPreference.findUniqueOrThrow({
        where: { userId },
      });
      const { id: _id, userId: _userId, ...preferences } = row;
      void _id;
      void _userId;
      return { preferences, version: row.version, forcedOn: FORCED_ON };
    });
  }

  getOrganizationSettings() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: {
          id: true,
          name: true,
          slug: true,
          plan: true,
          logoUrl: true,
          settings: true,
          settingsVersion: true,
          createdAt: true,
        },
      });
      if (!org) throw new NotFoundException("Organization not found");
      return org;
    });
  }

  getOrganizationSecuritySettings() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { settings: true, settingsVersion: true },
      });
      if (!org) throw new NotFoundException("Organization not found");
      const settings = org.settings as Record<string, unknown>;
      const current =
        settings.security && typeof settings.security === "object"
          ? (settings.security as Record<string, unknown>)
          : {};
      const policy =
        current.passwordPolicy && typeof current.passwordPolicy === "object"
          ? (current.passwordPolicy as Record<string, unknown>)
          : {};
      return {
        settings: {
          ...DEFAULT_SECURITY_SETTINGS,
          ...current,
          passwordPolicy: {
            ...DEFAULT_SECURITY_SETTINGS.passwordPolicy,
            ...policy,
          },
        },
        version: org.settingsVersion,
      };
    });
  }

  async updateOrganizationSecuritySettings(
    actorId: string,
    dto: UpdateOrganizationSecuritySettingsDto,
    currentIp: string,
  ) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { settings: true, settingsVersion: true },
      });
      if (!org) throw new NotFoundException("Organization not found");
      if (org.settingsVersion !== dto.expectedVersion)
        throw new ConflictException(
          "Organization settings changed; reload and retry",
        );
      if (dto.ipAllowlistEnabled === true) {
        const activeAllowlistEntries = await tx.ipAllowlistEntry.findMany({
          where: {
            organizationId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          select: { cidr: true },
        });
        if (activeAllowlistEntries.length === 0) {
          throw new BadRequestException(
            "Add at least one active IP allowlist entry before enabling enforcement",
          );
        }
        if (
          !activeAllowlistEntries.some((entry) =>
            ipMatchesCidr(currentIp, entry.cidr),
          )
        ) {
          throw new BadRequestException(
            "Add the IP address used by this request before enabling enforcement",
          );
        }
      }
      const settings = org.settings as Record<string, unknown>;
      const current =
        settings.security && typeof settings.security === "object"
          ? (settings.security as Record<string, unknown>)
          : {};
      const policy =
        current.passwordPolicy && typeof current.passwordPolicy === "object"
          ? (current.passwordPolicy as Record<string, unknown>)
          : {};
      const security = {
        ...DEFAULT_SECURITY_SETTINGS,
        ...current,
        ...(dto.mfaRequired !== undefined
          ? { mfaRequired: dto.mfaRequired }
          : {}),
        ...(dto.sessionTimeoutMinutes !== undefined
          ? { sessionTimeoutMinutes: dto.sessionTimeoutMinutes }
          : {}),
        ...(dto.ipAllowlistEnabled !== undefined
          ? { ipAllowlistEnabled: dto.ipAllowlistEnabled }
          : {}),
        ...(dto.apiKeyMaxAgeDays !== undefined
          ? { apiKeyMaxAgeDays: dto.apiKeyMaxAgeDays }
          : {}),
        ...(dto.passwordPolicy
          ? {
              passwordPolicy: {
                ...DEFAULT_SECURITY_SETTINGS.passwordPolicy,
                ...policy,
                ...dto.passwordPolicy,
              },
            }
          : {}),
      };
      const changed = await tx.organization.updateMany({
        where: { id: organizationId, settingsVersion: dto.expectedVersion },
        data: {
          settings: { ...settings, security } as Prisma.InputJsonValue,
          settingsVersion: { increment: 1 },
        },
      });
      if (changed.count !== 1)
        throw new ConflictException(
          "Organization settings changed; reload and retry",
        );
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "organization.security_settings.updated",
        category: "ORGANIZATION",
        resourceType: "Organization",
        resourceId: organizationId,
        metadata: { version: dto.expectedVersion + 1 },
      });
      return { settings: security, version: dto.expectedVersion + 1 };
    });
  }

  async updateOrganizationSettings(
    actorId: string,
    dto: UpdateOrganizationSettingsDto,
  ) {
    const { organizationId } = requireTenantContext();
    const nextSlug = dto.slug?.toLowerCase();
    if (nextSlug && RESERVED_SLUGS.has(nextSlug))
      throw new BadRequestException("Organization slug is reserved");
    try {
      return await withTenantTransaction(this.prisma, async (tx) => {
        const current = await tx.organization.findUnique({
          where: { id: organizationId },
          select: { id: true, settings: true, settingsVersion: true },
        });
        if (!current) throw new NotFoundException("Organization not found");
        if (current.settingsVersion !== dto.expectedVersion)
          throw new ConflictException(
            "Organization settings changed; reload and retry",
          );
        const settings = current.settings as Record<string, unknown>;
        const branding = {
          ...(settings.branding && typeof settings.branding === "object"
            ? (settings.branding as Record<string, unknown>)
            : {}),
          ...(dto.primaryColor !== undefined
            ? { primaryColor: dto.primaryColor }
            : {}),
          ...(dto.displayName !== undefined
            ? { displayName: dto.displayName.trim() }
            : {}),
        };
        const changed = await tx.organization.updateMany({
          where: { id: organizationId, settingsVersion: dto.expectedVersion },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(nextSlug !== undefined ? { slug: nextSlug } : {}),
            settings: {
              ...settings,
              ...(Object.keys(branding).length ? { branding } : {}),
            } as Prisma.InputJsonValue,
            settingsVersion: { increment: 1 },
          },
        });
        if (changed.count !== 1)
          throw new ConflictException(
            "Organization settings changed; reload and retry",
          );
        await this.audit.recordInTransaction(tx, {
          actorId,
          actorType: "user",
          eventType: "organization.settings.updated",
          category: "ORGANIZATION",
          resourceType: "Organization",
          resourceId: organizationId,
        });
        return tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
          select: {
            id: true,
            name: true,
            slug: true,
            plan: true,
            logoUrl: true,
            settings: true,
            settingsVersion: true,
            createdAt: true,
          },
        });
      });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P2002"
      ) {
        throw new ConflictException("Organization slug is already in use");
      }
      throw error;
    }
  }

  private isTimezone(value: string): boolean {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }
}
