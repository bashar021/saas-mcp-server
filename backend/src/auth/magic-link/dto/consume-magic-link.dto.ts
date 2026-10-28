import { IsString, MinLength } from "class-validator";

export class ConsumeMagicLinkDto {
  @IsString()
  @MinLength(32)
  token!: string;
}
