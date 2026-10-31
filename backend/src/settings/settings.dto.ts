import { Type } from "class-transformer";
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

export class UpdateProfileDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  locale?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^\+[1-9]\d{6,14}$/)
  phoneNumber?: string | null;
}

export class UpdateNotificationPreferencesDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional() @IsBoolean() emailOnSuspiciousLogin?: boolean;
  @IsOptional() @IsBoolean() emailOnNewDevice?: boolean;
  @IsOptional() @IsBoolean() emailOnPasswordChange?: boolean;
  @IsOptional() @IsBoolean() emailOnApiKeyCreated?: boolean;
  @IsOptional() @IsBoolean() emailOnInvoicePaid?: boolean;
  @IsOptional() @IsBoolean() emailOnPaymentFailed?: boolean;
  @IsOptional() @IsBoolean() emailOnSubscriptionChange?: boolean;
  @IsOptional() @IsBoolean() emailOnMemberJoined?: boolean;
  @IsOptional() @IsBoolean() emailOnMemberRemoved?: boolean;
  @IsOptional() @IsBoolean() emailOnRoleChanged?: boolean;
  @IsOptional() @IsBoolean() emailOnToolPublished?: boolean;
  @IsOptional() @IsBoolean() emailOnToolExecutionFail?: boolean;
  @IsOptional() @IsBoolean() emailOnWebhookDisabled?: boolean;
  @IsOptional() @IsBoolean() emailProductUpdates?: boolean;
  @IsOptional() @IsBoolean() emailMaintenanceAlerts?: boolean;
}

export class UpdateOrganizationSettingsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/)
  slug?: string;

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/)
  primaryColor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  displayName?: string;
}

export class OrganizationPasswordPolicyDto {
  @IsOptional() @IsInt() @Min(8) @Max(128) minLength?: number;
  @IsOptional() @IsBoolean() requireUppercase?: boolean;
  @IsOptional() @IsBoolean() requireNumber?: boolean;
  @IsOptional() @IsBoolean() requireSpecialChar?: boolean;
}

export class UpdateOrganizationSecuritySettingsDto {
  @Type(() => Number) @IsInt() @Min(1) expectedVersion!: number;
  @IsOptional() @IsBoolean() mfaRequired?: boolean;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(43200)
  sessionTimeoutMinutes?: number;
  @IsOptional()
  @ValidateNested()
  @Type(() => OrganizationPasswordPolicyDto)
  passwordPolicy?: OrganizationPasswordPolicyDto;
  @IsOptional() @IsBoolean() ipAllowlistEnabled?: boolean;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  apiKeyMaxAgeDays?: number | null;
}
