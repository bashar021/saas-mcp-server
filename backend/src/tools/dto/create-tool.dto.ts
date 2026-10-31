import {
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from "class-validator";

export class CreateToolDto {
  @IsUUID()
  backendServiceId!: string;

  @IsString()
  @Length(1, 120)
  name!: string;

  @IsString()
  @Length(1, 1000)
  description!: string;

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
