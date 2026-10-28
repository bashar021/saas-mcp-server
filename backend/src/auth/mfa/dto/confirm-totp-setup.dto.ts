import { IsString, Length } from "class-validator";

export class ConfirmTotpSetupDto {
  @IsString()
  deviceId!: string;

  @IsString()
  @Length(6, 6)
  code!: string;
}
