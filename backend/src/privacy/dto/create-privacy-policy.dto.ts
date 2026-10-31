import { PrivacyAction, PrivacyDirection } from "@prisma/client";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from "class-validator";

export class PrivacyRuleDto {
  @IsEnum(PrivacyDirection)
  direction!: PrivacyDirection;

  @IsString()
  @Length(1, 256)
  dataPath!: string;

  @IsString()
  @Length(1, 80)
  classification!: string;

  @IsEnum(PrivacyAction)
  action!: PrivacyAction;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  priority?: number;
}

export class PrivacyAllowedFieldDto {
  @IsEnum(PrivacyDirection)
  direction!: PrivacyDirection;

  @IsString()
  @Length(1, 256)
  dataPath!: string;
}

export class CreatePrivacyPolicyDto {
  @IsString()
  @Length(1, 80)
  policyKey!: string;

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PrivacyRuleDto)
  rules!: PrivacyRuleDto[];

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PrivacyAllowedFieldDto)
  allowedFields!: PrivacyAllowedFieldDto[];
}
