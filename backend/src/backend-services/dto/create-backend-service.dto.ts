import { BackendAuthMode } from "@prisma/client";
import { IsEnum, IsOptional, IsString, Length, Matches } from "class-validator";

export class CreateBackendServiceDto {
  @IsString()
  @Length(1, 120)
  name!: string;

  @IsString()
  @Length(1, 2048)
  baseUrl!: string;

  @IsOptional()
  @IsEnum(BackendAuthMode)
  authMode?: BackendAuthMode;

  @IsOptional()
  @IsString()
  @Length(1, 512)
  @Matches(/^secret:\/\/env\/[A-Z][A-Z0-9_]{0,127}$/)
  credentialRef?: string;
}
