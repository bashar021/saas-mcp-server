import {
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

export class CreateIpAllowlistEntryDto {
  @IsString() @MinLength(1) @MaxLength(64) cidr!: string;
  @IsOptional() @IsString() @MaxLength(100) label?: string;
  @IsOptional() @IsISO8601() expiresAt?: string;
}

export class CreateIpBlocklistEntryDto {
  @IsString() @MinLength(1) @MaxLength(64) cidr!: string;
  @IsOptional() @IsISO8601() expiresAt?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(255) reason?: string;
}
