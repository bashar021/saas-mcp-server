import { IsIn, IsString, MaxLength, MinLength } from "class-validator";

export const DSAR_TYPES = [
  "ACCESS",
  "ERASURE",
  "RECTIFICATION",
  "PORTABILITY",
  "OBJECTION",
  "RESTRICTION",
] as const;
export type DsarTypeInput = (typeof DSAR_TYPES)[number];

export class CreateDsarRequestDto {
  @IsIn(DSAR_TYPES) type!: DsarTypeInput;
  @IsString() @MinLength(5) @MaxLength(2000) description!: string;
}
