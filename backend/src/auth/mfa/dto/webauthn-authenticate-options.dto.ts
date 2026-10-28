import { IsString } from "class-validator";

export class WebauthnAuthenticateOptionsDto {
  @IsString()
  mfaToken!: string;
}
