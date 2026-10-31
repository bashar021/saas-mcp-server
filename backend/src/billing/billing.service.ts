import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { SubscriptionStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { loadEnvironment } from "../config/environment";
import { StripeApiClient } from "./stripe-api.client";
import { AuditService } from "../audit/audit.service";
import { Optional } from "@nestjs/common";

const ACTIVE_STATUSES: SubscriptionStatus[] = ["TRIALING", "ACTIVE", "PAST_DUE", "UNPAID", "PAUSED"];

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeApiClient,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async createCheckout(priceId: string, idempotencyKey: string) {
    const context = requireTenantContext();
    this.requireOwner();
    this.requireBilling();
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new ConflictException("A valid Idempotency-Key header is required");
    const prior = await withTenantTransaction(this.prisma, (tx) => tx.checkoutSession.findUnique({ where: { organizationId_idempotencyKey: { organizationId: context.organizationId, idempotencyKey } } }));
    if (prior && prior.status === "OPEN" && prior.expiresAt > new Date() && prior.providerUrl) return { id: prior.id, url: prior.providerUrl, expiresAt: prior.expiresAt };
    if (prior) throw new ConflictException("This idempotency key was already used for a completed or expired checkout");

    const { price, marker } = await withTenantTransaction(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`billing-checkout:${context.organizationId}`}, 0))::text`;
      await tx.checkoutSession.updateMany({ where: { organizationId: context.organizationId, status: "OPEN", expiresAt: { lte: new Date() } }, data: { status: "EXPIRED" } });
      const existing = await tx.checkoutSession.findUnique({ where: { organizationId_idempotencyKey: { organizationId: context.organizationId, idempotencyKey } } });
      if (existing && (existing.status !== "OPEN" || existing.expiresAt <= new Date())) throw new ConflictException("This idempotency key was already used for a completed or expired checkout");
      if (existing && existing.priceId !== priceId) throw new ConflictException("This idempotency key was already used for a different price");
      const activeSubscription = await tx.subscription.findFirst({ where: { organizationId: context.organizationId, status: { in: ACTIVE_STATUSES } }, select: { id: true } });
      if (activeSubscription) throw new ConflictException("An active subscription already exists; change the existing plan or cancel it first");
      const open = await tx.checkoutSession.findFirst({ where: { organizationId: context.organizationId, status: "OPEN" } });
      if (open && open.idempotencyKey !== idempotencyKey) throw new ConflictException("Another checkout is already open for this organization");
      const selectedPrice = await tx.billingPrice.findFirst({ where: { id: priceId, status: "ACTIVE", type: "RECURRING" }, include: { product: true } });
      if (!selectedPrice || !selectedPrice.product.active || selectedPrice.product.orgPlan === "FREE" || selectedPrice.product.orgPlan === "ENTERPRISE") throw new NotFoundException("Self-service price not found");
      const baseUrl = loadEnvironment().BILLING_APP_URL.replace(/\/$/, "");
      const record = existing ?? await tx.checkoutSession.create({ data: { organizationId: context.organizationId, userId: context.userId, providerCheckoutSessionId: null, idempotencyKey, type: "NEW_SUBSCRIPTION", priceId: selectedPrice.id, successUrl: `${baseUrl}/billing/success`, cancelUrl: `${baseUrl}/billing/cancelled`, expiresAt: new Date(Date.now() + 24 * 60 * 60_000) } });
      return { price: selectedPrice, marker: record };
    });
    const providerPriceId = await this.ensureProviderPrice(price.id);
    const customerId = await this.ensureCustomer(context.organizationId);
    const base = loadEnvironment().BILLING_APP_URL.replace(/\/$/, "");
    const session = await this.stripe.request("POST", "checkout/sessions", {
      mode: "subscription",
      customer: customerId,
      "line_items[0][price]": providerPriceId,
      "line_items[0][quantity]": 1,
      success_url: `${base}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/billing/cancelled`,
      client_reference_id: context.organizationId,
      "metadata[organization_id]": context.organizationId,
      "metadata[price_id]": price.id,
      "subscription_data[metadata][organization_id]": context.organizationId,
      ...(price.product.trialDays > 0 ? { "subscription_data[trial_period_days]": price.product.trialDays, payment_method_collection: "if_required" } : {}),
    }, `checkout:${context.organizationId}:${idempotencyKey}`);
    if (typeof session.url !== "string" || !Number.isInteger(session.expires_at)) throw new ServiceUnavailableException("Billing provider returned an invalid checkout session");
    const saved = await withTenantTransaction(this.prisma, (tx) => tx.checkoutSession.update({ where: { id: marker.id }, data: { providerCheckoutSessionId: session.id, providerUrl: session.url, expiresAt: new Date(session.expires_at * 1000) }, select: { id: true, providerUrl: true, expiresAt: true } }));
    await this.recordBillingAction("billing.checkout.created", saved.id);
    return { id: saved.id, url: saved.providerUrl, expiresAt: saved.expiresAt };
  }

  async currentSubscription() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => tx.subscription.findFirst({
      where: { organizationId }, orderBy: { createdAt: "desc" },
      select: { id: true, status: true, currentPeriodStart: true, currentPeriodEnd: true, trialStart: true, trialEnd: true, cancelAtPeriodEnd: true, canceledAt: true, product: { select: { name: true, orgPlan: true } }, price: { select: { nickname: true, currency: true, unitAmount: true, interval: true } } },
    }));
  }

  async cancel(atPeriodEnd = true) {
    const context = requireTenantContext(); this.requireOwner(); this.requireBilling();
    const sub = await withTenantTransaction(this.prisma, (tx) => tx.subscription.findFirst({ where: { organizationId: context.organizationId, status: { in: ACTIVE_STATUSES } } }));
    if (!sub) throw new NotFoundException("Active subscription not found");
    const updated = await this.stripe.request("POST", `subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, { cancel_at_period_end: atPeriodEnd }, `cancel:${sub.providerSubscriptionId}:${atPeriodEnd}`);
    await this.recordBillingAction("billing.subscription.cancel_requested", sub.id);
    // Entitlement status is reconciled from the signed subscription webhook, never this request response.
    return { id: sub.id, cancelAtPeriodEnd: Boolean(updated.cancel_at_period_end), status: sub.status };
  }

  async resumeCancellation() {
    const context = requireTenantContext(); this.requireOwner(); this.requireBilling();
    const sub = await withTenantTransaction(this.prisma, (tx) => tx.subscription.findFirst({ where: { organizationId: context.organizationId, status: { in: ACTIVE_STATUSES }, cancelAtPeriodEnd: true } }));
    if (!sub) throw new NotFoundException("Subscription with a pending cancellation was not found");
    const updated = await this.stripe.request("POST", `subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, { cancel_at_period_end: false }, `resume-cancel:${sub.providerSubscriptionId}`);
    await this.recordBillingAction("billing.subscription.resume_requested", sub.id);
    return { id: sub.id, cancelAtPeriodEnd: Boolean(updated.cancel_at_period_end), status: sub.status };
  }

  async changePlan(priceId: string, idempotencyKey: string) {
    const context = requireTenantContext(); this.requireOwner(); this.requireBilling();
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new ConflictException("A valid Idempotency-Key header is required");
    const sub = await withTenantTransaction(this.prisma, (tx) => tx.subscription.findFirst({ where: { organizationId: context.organizationId, status: { in: ACTIVE_STATUSES } }, include: { price: true } }));
    if (!sub) throw new NotFoundException("Active subscription not found");
    const price = await withTenantTransaction(this.prisma, (tx) => tx.billingPrice.findFirst({ where: { id: priceId, status: "ACTIVE", type: "RECURRING" }, include: { product: true } }));
    if (!price || price.product.orgPlan === "FREE" || price.product.orgPlan === "ENTERPRISE" || price.currency !== sub.price.currency) throw new NotFoundException("Eligible recurring price not found");
    const providerPriceId = await this.ensureProviderPrice(price.id);
    const current = await this.stripe.request("GET", `subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`);
    const itemId = current.items?.data?.[0]?.id;
    if (typeof itemId !== "string") throw new ServiceUnavailableException("Billing provider subscription item is unavailable");
    await this.stripe.request("POST", `subscriptions/${encodeURIComponent(sub.providerSubscriptionId)}`, {
      "items[0][id]": itemId,
      "items[0][price]": providerPriceId,
      proration_behavior: "create_prorations",
      payment_behavior: "allow_incomplete",
    }, `plan-change:${sub.providerSubscriptionId}:${idempotencyKey}`);
    await this.recordBillingAction("billing.subscription.plan_change_requested", sub.id);
    // OrgPlan changes only after the signed subscription.updated webhook is reconciled.
    return { id: sub.id, status: sub.status, changePending: true };
  }

  async paymentMethods() {
    const { organizationId } = requireTenantContext(); this.requireOwner();
    return withTenantTransaction(this.prisma, (tx) => tx.paymentMethod.findMany({ where: { organizationId }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }], select: { id: true, type: true, isDefault: true, cardBrand: true, cardLast4: true, cardExpMonth: true, cardExpYear: true, createdAt: true } }));
  }

  async setDefaultPaymentMethod(id: string) {
    const { organizationId } = requireTenantContext(); this.requireOwner(); this.requireBilling();
    const method = await withTenantTransaction(this.prisma, (tx) => tx.paymentMethod.findFirst({ where: { id, organizationId } }));
    if (!method) throw new NotFoundException("Payment method not found");
    const customer = await withTenantTransaction(this.prisma, (tx) => tx.billingCustomer.findUnique({ where: { organizationId } }));
    if (!customer) throw new NotFoundException("Billing customer not found");
    await this.stripe.request("POST", `customers/${encodeURIComponent(customer.providerCustomerId)}`, { "invoice_settings[default_payment_method]": method.providerPaymentMethodId }, `default-payment:${organizationId}:${method.providerPaymentMethodId}`);
    await withTenantTransaction(this.prisma, async (tx) => {
      await tx.paymentMethod.updateMany({ where: { organizationId }, data: { isDefault: false } });
      await tx.paymentMethod.update({ where: { id: method.id }, data: { isDefault: true } });
    });
    await this.recordBillingAction("billing.payment_method.default_changed", method.id);
    return { id: method.id, isDefault: true };
  }

  async removePaymentMethod(id: string) {
    const { organizationId } = requireTenantContext(); this.requireOwner(); this.requireBilling();
    const method = await withTenantTransaction(this.prisma, (tx) => tx.paymentMethod.findFirst({ where: { id, organizationId } }));
    if (!method) throw new NotFoundException("Payment method not found");
    await this.stripe.request("POST", `payment_methods/${encodeURIComponent(method.providerPaymentMethodId)}/detach`, {}, `detach-payment:${method.providerPaymentMethodId}`);
    await withTenantTransaction(this.prisma, (tx) => tx.paymentMethod.deleteMany({ where: { id: method.id, organizationId } }));
    await this.recordBillingAction("billing.payment_method.removed", method.id);
    return { id: method.id, removed: true };
  }

  async createPortal() {
    const context = requireTenantContext(); this.requireOwner(); this.requireBilling();
    const customer = await withTenantTransaction(this.prisma, (tx) => tx.billingCustomer.findUnique({ where: { organizationId: context.organizationId } }));
    if (!customer) throw new NotFoundException("Billing customer not found");
    const base = loadEnvironment().BILLING_APP_URL.replace(/\/$/, "");
    const portal = await this.stripe.request("POST", "billing_portal/sessions", { customer: customer.providerCustomerId, return_url: `${base}/billing` }, `portal:${context.organizationId}:${Date.now()}`);
    if (typeof portal.url !== "string") throw new ServiceUnavailableException("Billing provider returned an invalid portal session");
    await this.recordBillingAction("billing.portal.created", customer.id);
    return { url: portal.url };
  }

  listInvoices(limit: number) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) => tx.invoice.findMany({
      where: { organizationId }, take: limit, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, number: true, status: true, currency: true, subtotal: true, tax: true, total: true, amountPaid: true, amountDue: true, periodStart: true, periodEnd: true, dueDate: true, paidAt: true, hostedInvoiceUrl: true, invoicePdf: true, createdAt: true },
    }));
  }

  async ensureProviderPrice(priceId: string): Promise<string> {
    const price = await this.prisma.billingPrice.findUnique({ where: { id: priceId }, include: { product: true } });
    if (!price || price.status !== "ACTIVE" || !price.interval || price.type !== "RECURRING") throw new NotFoundException("Active recurring price not found");
    if (price.providerPriceId) return price.providerPriceId;
    let providerProductId = price.product.providerProductId;
    if (!providerProductId) {
      const product = await this.stripe.request("POST", "products", {
        name: price.product.name,
        ...(price.product.description ? { description: price.product.description } : {}),
        "metadata[internal_product_id]": price.product.id,
        "metadata[organization_plan]": price.product.orgPlan,
      }, `catalog-product:${price.product.id}`);
      providerProductId = product.id;
      await this.prisma.billingProduct.updateMany({ where: { id: price.productId, providerProductId: null }, data: { providerProductId } });
      providerProductId = (await this.prisma.billingProduct.findUnique({ where: { id: price.productId }, select: { providerProductId: true } }))?.providerProductId ?? providerProductId;
    }
    if (!providerProductId) throw new ServiceUnavailableException("Billing product sync failed");
    const providerPrice = await this.stripe.request("POST", "prices", {
      product: providerProductId,
      currency: price.currency,
      unit_amount: price.unitAmount,
      "recurring[interval]": price.interval.toLowerCase(),
      "recurring[interval_count]": price.intervalCount,
      "metadata[internal_price_id]": price.id,
      "metadata[price_version]": price.version,
    }, `catalog-price:${price.id}:v${price.version}`);
    await this.prisma.billingPrice.updateMany({ where: { id: price.id, providerPriceId: null }, data: { providerPriceId: providerPrice.id } });
    return (await this.prisma.billingPrice.findUnique({ where: { id: price.id }, select: { providerPriceId: true } }))?.providerPriceId ?? providerPrice.id;
  }

  async ensureCustomer(organizationId: string): Promise<string> {
    const prior = await withTenantTransaction(this.prisma, (tx) => tx.billingCustomer.findUnique({ where: { organizationId } }));
    if (prior) return prior.providerCustomerId;
    const organization = await this.prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true, name: true } });
    const owner = await withTenantTransaction(this.prisma, (tx) => tx.membership.findFirst({ where: { organizationId, role: "OWNER", status: "ACTIVE" }, include: { user: { select: { email: true } } }, orderBy: { joinedAt: "asc" } }));
    if (!organization || !owner) throw new NotFoundException("Organization billing contact not found");
    const customer = await this.stripe.request("POST", "customers", {
      name: organization.name,
      email: owner.user.email,
      "metadata[organization_id]": organizationId,
    }, `billing-customer:${organizationId}`);
    return withTenantTransaction(this.prisma, async (tx) => {
      const inserted = await tx.billingCustomer.upsert({ where: { organizationId }, create: { organizationId, providerCustomerId: customer.id }, update: {} });
      const mapping = await tx.billingCustomerIndex.findUnique({ where: { providerCustomerId: inserted.providerCustomerId }, select: { organizationId: true } });
      if (mapping && mapping.organizationId !== organizationId) throw new ConflictException("Billing customer is already linked to another organization");
      if (!mapping) await tx.billingCustomerIndex.create({ data: { providerCustomerId: inserted.providerCustomerId, organizationId } });
      return inserted.providerCustomerId;
    });
  }

  private requireOwner() {
    if (requireTenantContext().role !== "OWNER") throw new ForbiddenException("Only the organization owner can manage billing");
  }

  private recordBillingAction(eventType: string, resourceId: string) {
    const context = requireTenantContext();
    return this.audit?.record({
      actorId: context.userId,
      actorType: context.resolvedVia === "api_key" ? "api_key" : "user",
      eventType,
      category: "ORGANIZATION",
      severity: "MEDIUM",
      resourceType: "Billing",
      resourceId,
    });
  }
  private requireBilling() {
    if (!this.stripe.enabled()) throw new ServiceUnavailableException("Billing is not enabled for this deployment");
  }
}
