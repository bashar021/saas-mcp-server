import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export const SEARCH_TYPES = ["all", "tools", "backends", "audit"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export class SearchQueryDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  q!: string;

  @IsOptional() @IsIn(SEARCH_TYPES) type: SearchType = "all";

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 25;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  offset = 0;

  @IsOptional()
  @IsIn(["relevance", "createdAt", "updatedAt", "name"])
  sort: "relevance" | "createdAt" | "updatedAt" | "name" = "relevance";

  @IsOptional()
  @IsIn(["asc", "desc"])
  direction: "asc" | "desc" = "desc";
}
