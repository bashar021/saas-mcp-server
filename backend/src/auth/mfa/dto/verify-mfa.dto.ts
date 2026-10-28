import { Type } from "class-transformer";
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  ValidateIf,
} from "class-validator";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";

export class VerifyMfaDto {
  @IsString()
  mfaToken!: string;

  @IsIn(["totp", "webauthn", "recovery"])
  method!: "totp" | "webauthn" | "recovery";

  @ValidateIf(
    (dto: VerifyMfaDto) => dto.method === "totp" || dto.method === "recovery",
  )
  @IsString()
  code?: string;

  @ValidateIf((dto: VerifyMfaDto) => dto.method === "webauthn")
  @IsOptional()
  @Type(() => Object)
  @IsObject()
  assertionResponse?: AuthenticationResponseJSON;
}
