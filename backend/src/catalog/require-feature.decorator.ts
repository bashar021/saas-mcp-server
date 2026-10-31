import { SetMetadata } from "@nestjs/common";

export const REQUIRED_FEATURE = "required_feature";
export const RequireFeature = (key: string) => SetMetadata(REQUIRED_FEATURE, key);
