import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { Public } from "../auth/decorators/public.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import { BillingService } from "./billing.service";
import { CreateCheckoutDto } from "./dto/create-checkout.dto";
import { StripeWebhookService } from "./stripe-webhook.service";

@ApiTags("billing")
@Controller()
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly webhooks: StripeWebhookService) {}

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:read")
  @Get("billing/subscription")
  subscription(@CurrentUser() _user: AuthenticatedUser) { return this.billing.currentSubscription(); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:read")
  @Get("billing/invoices")
  invoices(@Query("limit", new ParseIntPipe({ optional: true })) limit = 20) {
    return this.billing.listInvoices(Math.min(Math.max(limit, 1), 100));
  }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/checkout")
  @HttpCode(HttpStatus.CREATED)
  checkout(@CurrentUser() _user: AuthenticatedUser, @Body() dto: CreateCheckoutDto, @Headers("idempotency-key") key?: string) {
    return this.billing.createCheckout(dto.priceId, key ?? "");
  }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/subscription/cancel")
  @HttpCode(HttpStatus.OK)
  cancel(@Query("atPeriodEnd") atPeriodEnd = "true") { return this.billing.cancel(atPeriodEnd !== "false"); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/subscription/resume")
  @HttpCode(HttpStatus.OK)
  resumeCancellation() { return this.billing.resumeCancellation(); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/subscription/change")
  @HttpCode(HttpStatus.OK)
  changePlan(@Body() dto: CreateCheckoutDto, @Headers("idempotency-key") key?: string) { return this.billing.changePlan(dto.priceId, key ?? ""); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:read")
  @Get("billing/payment-methods")
  paymentMethods() { return this.billing.paymentMethods(); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/payment-methods/:id/default")
  @HttpCode(HttpStatus.OK)
  setDefault(@Param("id", ParseUUIDPipe) id: string) { return this.billing.setDefaultPaymentMethod(id); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/payment-methods/:id/remove")
  @HttpCode(HttpStatus.OK)
  removePaymentMethod(@Param("id", ParseUUIDPipe) id: string) { return this.billing.removePaymentMethod(id); }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  @Post("billing/portal")
  @HttpCode(HttpStatus.OK)
  portal() { return this.billing.createPortal(); }

  @Public()
  @Post("billing/webhooks/stripe")
  @HttpCode(HttpStatus.OK)
  webhook(@Req() request: Request, @Headers("stripe-signature") signature?: string) {
    const rawBody = (request as Request & { rawBody?: Buffer }).rawBody;
    return this.webhooks.receive(rawBody, signature);
  }
}
