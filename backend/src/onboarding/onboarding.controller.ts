import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import {
  CompleteOnboardingStepDto,
  OnboardingVersionDto,
} from "./onboarding.dto";
import { OnboardingService } from "./onboarding.service";

@ApiTags("onboarding")
@ApiBearerAuth()
@Controller("onboarding")
@UseGuards(PermissionsGuard)
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get()
  @RequirePermissions("organization:read")
  state() {
    return this.onboarding.getState();
  }

  @Post("complete-step")
  @RequirePermissions("organization:update")
  completeStep(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CompleteOnboardingStepDto,
  ) {
    return this.onboarding.completeStep(
      user.userId,
      dto.step,
      dto.expectedVersion,
    );
  }

  @Post("skip")
  @RequirePermissions("organization:update")
  skip(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: OnboardingVersionDto,
  ) {
    return this.onboarding.skip(user.userId, dto.expectedVersion);
  }
}
