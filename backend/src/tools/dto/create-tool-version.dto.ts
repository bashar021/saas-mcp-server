import { IsObject, IsOptional, IsString, Length } from "class-validator";

export class CreateToolVersionDto {
  @IsObject()
  inputSchema!: Record<string, unknown>;

  @IsObject()
  outputSchema!: Record<string, unknown>;

  @IsObject()
  requestMapping!: Record<string, unknown>;

  @IsObject()
  responseMapping!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @Length(1, 80)
  privacyPolicyKey?: string;
}
