import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsBoolean,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export class PlatformOrganizationQueryDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 25;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) offset = 0;
}

export const DSAR_ADMIN_STATUSES = [
  "ACKNOWLEDGED",
  "VERIFYING",
  "PROCESSING",
  "EXTENDED",
  "FULFILLED",
  "REJECTED",
  "CLOSED",
] as const;
export class UpdateDsarAdminDto {
  @IsIn(DSAR_ADMIN_STATUSES) status!: (typeof DSAR_ADMIN_STATUSES)[number];
  @IsOptional() @IsBoolean() identityVerified?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
  @IsOptional() @IsString() @MaxLength(4000) resolutionNotes?: string;
}

export class ReactivateOrganizationDto {
  @IsIn(["support_recovery", "billing_recovery", "security_review"])
  reasonCode!: string;
}
