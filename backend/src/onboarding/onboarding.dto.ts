import { IsIn, IsInt, Min } from "class-validator";

export const ONBOARDING_STEPS = [
  "organization",
  "team",
  "tool",
  "backend",
  "plan",
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export class CompleteOnboardingStepDto {
  @IsInt() @Min(1) expectedVersion!: number;
  @IsIn(ONBOARDING_STEPS) step!: OnboardingStep;
}

export class OnboardingVersionDto {
  @IsInt() @Min(1) expectedVersion!: number;
}
