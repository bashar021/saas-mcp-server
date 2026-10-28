import { Type } from "class-transformer";
import { IsObject, IsOptional, IsString, Length } from "class-validator";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";

export class VerifyWebauthnRegistrationDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @Type(() => Object)
  @IsObject()
  response!: RegistrationResponseJSON;
}
