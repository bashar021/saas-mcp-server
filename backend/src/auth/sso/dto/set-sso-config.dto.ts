import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MinLength,
} from "class-validator";

export class SetSsoConfigDto {
  @IsString()
  @MinLength(1)
  entityId!: string;

  @IsString()
  @MinLength(1)
  ssoUrl!: string;

  @IsString()
  @MinLength(1)
  x509Certificate!: string;

  @IsOptional()
  @IsObject()
  attributeMapping?: Record<string, string>;

  @IsOptional()
  @IsObject()
  groupRoleMapping?: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
