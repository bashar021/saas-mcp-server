import { createHmac, timingSafeEqual } from "node:crypto";
import { ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import type { OutboxEvent, Prisma, SubscriptionStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { withOrganizationTransaction } from "../database/with-tenant-transaction";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { loadEnvironment } from "../config/environment";
import { StripeApiClient, type StripeRecord } from "./stripe-api.client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUS: Record<string, SubscriptionStatus> = { trialing: "TRIALING", active: "ACTIVE", past_due: "PAST_DUE", unpaid: "UNPAID", canceled: "CANCELED", paused: "PAUSED" };

@Injectable()
export class StripeWebhookService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StripeWebhookService.name);
  private reconcileTimer?: NodeJS.Timeout;
  private reconciling = false;
  constructor(private readonly prisma: PrismaService, private readonly stripe: StripeApiClient) {}

  onModuleInit() {
    if (!loadEnvironment().BILLING_ENABLED) return;
    this.reconcileTimer = setInterval(() => void this.reconcileProviderSubscriptions(), 60 * 60 * 1000);
    this.reconcileTimer.unref();
  }

  onModuleDestroy() { if (this.reconcileTimer) clearInterval(this.reconcileTimer); }

  register(registry: JobHandlerRegistry) { registry.register("billing.stripe.event", (event) => this.process(event)); }

  async replayFailed(organizationId: string, providerEventId: string, actorId: string, reasonCode: string) {
    if (!/^evt_[A-Za-z0-9]{1,250}$/.test(providerEventId)) throw new NotFoundException("Stripe event not found");
    return withOrganizationTransaction(this.prisma, organizationId, async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`stripe-replay:${organizationId}:${providerEventId}`}, 0))::text`;
      const event = await tx.stripeEvent.findFirst({ where: { providerEventId, organizationId } });
      if (!event) throw new NotFoundException("Stripe event not found");
      if (event.status !== "FAILED" && event.status !== "DEAD") throw new ConflictException("Only failed Stripe events can be replayed");
      await tx.$executeRaw`SELECT set_config('app.platform_admin_id', ${actorId}, true)`;
      const updated = await tx.stripeEvent.update({ where: { id: event.id }, data: { status: "RECEIVED", lastErrorCode: null, processedAt: null } });
      await tx.outboxEvent.create({ data: { organizationId: null, actorUserId: actorId, eventType: "billing.stripe.event", schemaVersion: 1, payload: { stripeEventId: event.id } } });
      await tx.auditEvent.create({ data: { organizationId, actorId, actorType: "platform_admin", eventType: "billing.stripe.event.replayed", category: "SYSTEM", severity: "HIGH", resourceType: "StripeEvent", resourceId: event.id, metadata: { reasonCode } } });
      await tx.platformAdminAuditEvent.create({ data: { actorUserId: actorId, action: "platform.billing_event.replayed", targetType: "StripeEvent", targetId: event.id, metadata: { reasonCode, eventType: event.eventType } } });
      return { id: updated.id, providerEventId: updated.providerEventId, status: updated.status, queued: true };
    });
  }

  async receive(rawBody: Buffer | undefined, signature: string | undefined) {
    const env = loadEnvironment();
    if (!env.BILLING_ENABLED || !env.STRIPE_WEBHOOK_SECRET) throw new ServiceUnavailableException("Billing webhooks are disabled");
    if (!rawBody?.length || rawBody.length > 1_000_000) throw new ConflictException("Invalid webhook body");
    this.verify(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
    let event: StripeRecord;
    try { event = JSON.parse(rawBody.toString("utf8")) as StripeRecord; } catch { throw new ConflictException("Invalid webhook event"); }
    if (typeof event.id !== "string" || !/^evt_[A-Za-z0-9]+$/.test(event.id) || typeof event.type !== "string" || !Number.isInteger(event.created) || typeof event.data?.object !== "object") throw new ConflictException("Invalid webhook event");
    const organizationId = await this.resolveOrganization(event.data.object as StripeRecord);
    try {
      await this.prisma.$transaction(async (tx) => {
        const record = await tx.stripeEvent.create({ data: { providerEventId: event.id, eventType: event.type, apiVersion: typeof event.api_version === "string" ? event.api_version : null, payload: event as Prisma.InputJsonValue, organizationId, providerCreatedAt: new Date(Number(event.created) * 1000) } });
        await tx.outboxEvent.create({ data: { eventType: "billing.stripe.event", schemaVersion: 1, organizationId: null, payload: { stripeEventId: record.id } } });
      });
    } catch (error) {
      if (isUnique(error)) return { received: true, duplicate: true };
      throw error;
    }
    return { received: true, duplicate: false };
  }

  async process(outbox: OutboxEvent): Promise<void> {
    const ref = outbox.payload as { stripeEventId?: unknown };
    if (typeof ref?.stripeEventId !== "string") throw new Error("invalid_billing_event_reference");
    const record = await this.prisma.stripeEvent.findUnique({ where: { id: ref.stripeEventId } });
    if (!record || record.status === "PROCESSED" || record.status === "SKIPPED") return;
    const event = record.payload as unknown as StripeRecord;
    const object = event.data?.object as StripeRecord;
    const organizationId = record.organizationId ?? await this.resolveOrganization(object);
    if (!organizationId) {
      await this.prisma.stripeEvent.update({ where: { id: record.id }, data: { status: "SKIPPED", lastErrorCode: "tenant_unresolved", processedAt: new Date() } });
      return;
    }
    try {
      await withOrganizationTransaction(this.prisma, organizationId, (tx) => this.apply(tx, record.eventType, object, organizationId, record.providerCreatedAt));
      await this.prisma.stripeEvent.update({ where: { id: record.id }, data: { organizationId, status: "PROCESSED", processedAt: new Date(), lastErrorCode: null } });
    } catch (error) {
      await this.prisma.stripeEvent.update({ where: { id: record.id }, data: { status: "FAILED", retryCount: { increment: 1 }, lastErrorCode: error instanceof Error ? error.name.toLowerCase().slice(0, 64) : "processing_error" } }).catch(() => undefined);
      this.logger.warn(`Stripe event processing failed (${record.eventType}; ${record.providerEventId})`);
      throw error;
    }
  }

  private verify(body: Buffer, header: string | undefined, secret: string) {
    if (!header || header.length > 4096) throw new UnauthorizedException("Invalid webhook signature");
    const fields = header.split(",").map((field) => field.split("=", 2));
    const timestamp = Number(fields.find(([key]) => key === "t")?.[1]);
    const signatures = fields.filter(([key]) => key === "v1").map(([, value]) => value ?? "");
    if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !signatures.length) throw new UnauthorizedException("Invalid webhook signature");
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();
    if (!signatures.some((candidate) => { if (!/^[0-9a-f]{64}$/i.test(candidate)) return false; const value = Buffer.from(candidate, "hex"); return value.length === expected.length && timingSafeEqual(value, expected); })) throw new UnauthorizedException("Invalid webhook signature");
  }

  private async resolveOrganization(object: StripeRecord): Promise<string | null> {
    for (const value of [object.metadata?.organization_id, object.client_reference_id, object.subscription_details?.metadata?.organization_id]) if (typeof value === "string" && UUID.test(value)) return value;
    const customer = typeof object.customer === "string" ? object.customer : object.customer?.id ?? (object.object === "customer" ? object.id : undefined);
    if (typeof customer !== "string") return null;
    return (await this.prisma.billingCustomerIndex.findUnique({ where: { providerCustomerId: customer }, select: { organizationId: true } }))?.organizationId ?? null;
  }

  private async apply(tx: Prisma.TransactionClient, type: string, obj: StripeRecord, orgId: string, eventAt: Date) {
    if (type.startsWith("customer.subscription.")) return this.subscription(tx, obj, orgId, eventAt);
    if (type.startsWith("invoice.")) return this.invoice(tx, obj, orgId, type, eventAt);
    if (["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(type)) {
      await tx.checkoutSession.updateMany({ where: { providerCheckoutSessionId: obj.id, organizationId: orgId, status: "OPEN" }, data: { status: "COMPLETE", completedAt: new Date() } });
      if (typeof obj.customer === "string") await this.customer(tx, orgId, obj.customer);
      return;
    }
    if (["checkout.session.expired", "checkout.session.async_payment_failed"].includes(type)) {
      await tx.checkoutSession.updateMany({ where: { providerCheckoutSessionId: obj.id, organizationId: orgId, status: "OPEN" }, data: { status: "EXPIRED" } }); return;
    }
    if (type === "payment_method.attached" || type === "payment_method.detached") return this.paymentMethod(tx, obj, orgId, type.endsWith("detached"));
    if (type === "setup_intent.succeeded" && typeof obj.payment_method === "string") return this.paymentMethod(tx, await this.stripe.request("GET", `payment_methods/${encodeURIComponent(obj.payment_method)}`), orgId, false);
    if (type === "customer.deleted" && typeof obj.id === "string") {
      await tx.billingCustomer.deleteMany({ where: { organizationId: orgId, providerCustomerId: obj.id } });
      await tx.billingCustomerIndex.deleteMany({ where: { organizationId: orgId, providerCustomerId: obj.id } });
    }
    if (type === "customer.updated" && typeof obj.id === "string") {
      const defaultPaymentMethod = obj.invoice_settings?.default_payment_method;
      const defaultId = typeof defaultPaymentMethod === "string" ? defaultPaymentMethod : defaultPaymentMethod?.id;
      await tx.paymentMethod.updateMany({ where: { organizationId: orgId }, data: { isDefault: false } });
      if (typeof defaultId === "string") await tx.paymentMethod.updateMany({ where: { organizationId: orgId, providerPaymentMethodId: defaultId }, data: { isDefault: true } });
      return;
    }
    // Unknown signed event types are retained, then safely acknowledged without granting access.
  }

  private async subscription(tx: Prisma.TransactionClient, obj: StripeRecord, orgId: string, eventAt: Date) {
    const item = obj.items?.data?.[0]; const providerPriceId = item?.price?.id ?? item?.plan?.id;
    if (typeof obj.id !== "string" || typeof obj.customer !== "string" || typeof providerPriceId !== "string") throw new Error("subscription_payload_incomplete");
    const status = STATUS[String(obj.status)]; if (!status) return;
    const price = await tx.billingPrice.findUnique({ where: { providerPriceId } });
    if (!price) throw new Error("subscription_price_unmapped");
    const previous = await tx.subscription.findUnique({ where: { providerSubscriptionId: obj.id } });
    if (previous && previous.organizationId !== orgId) throw new Error("billing_subscription_tenant_conflict");
    const subscriptionMapping = await tx.billingSubscriptionIndex.findUnique({ where: { providerSubscriptionId: obj.id }, select: { organizationId: true } });
    if (subscriptionMapping && subscriptionMapping.organizationId !== orgId) throw new Error("billing_subscription_index_tenant_conflict");
    if (previous?.providerEventCreatedAt && previous.providerEventCreatedAt >= eventAt) return;
    const date = (v: unknown) => typeof v === "number" && v > 0 ? new Date(v * 1000) : null;
    const start = date(item?.current_period_start ?? obj.current_period_start) ?? eventAt;
    const end = date(item?.current_period_end ?? obj.current_period_end) ?? start;
    const data = { organizationId: orgId, providerSubscriptionId: obj.id, providerCustomerId: obj.customer, status, priceId: price.id, productId: price.productId, currentPeriodStart: start, currentPeriodEnd: end, trialStart: date(obj.trial_start), trialEnd: date(obj.trial_end), cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end), canceledAt: date(obj.canceled_at), endedAt: date(obj.ended_at), providerEventCreatedAt: eventAt, metadata: metadata(obj.metadata) };
    const sub = await tx.subscription.upsert({ where: { providerSubscriptionId: obj.id }, create: data, update: data });
    await tx.billingSubscriptionIndex.upsert({ where: { providerSubscriptionId: obj.id }, create: { providerSubscriptionId: obj.id, organizationId: orgId, active: status !== "CANCELED" }, update: { organizationId: orgId, active: status !== "CANCELED" } });
    await tx.invoice.updateMany({ where: { organizationId: orgId, providerSubscriptionId: obj.id, subscriptionId: null }, data: { subscriptionId: sub.id } });
    await this.reconcileOrganizationPlan(tx, orgId);
    await tx.auditEvent.create({ data: { organizationId: orgId, actorType: "webhook", eventType: `billing.subscription.${status.toLowerCase()}`, category: "ORGANIZATION", resourceType: "subscription", resourceId: obj.id } });
    await this.customer(tx, orgId, obj.customer);
  }

  private async invoice(tx: Prisma.TransactionClient, obj: StripeRecord, orgId: string, type: string, eventAt: Date) {
    if (typeof obj.id !== "string") throw new Error("invoice_id_missing");
    const providerSub = typeof obj.subscription === "string" ? obj.subscription : obj.parent?.subscription_details?.subscription;
    const sub = typeof providerSub === "string" ? await tx.subscription.findUnique({ where: { providerSubscriptionId: providerSub } }) : null;
    const priorInvoice = await tx.invoice.findUnique({ where: { providerInvoiceId: obj.id } });
    if (priorInvoice && priorInvoice.organizationId !== orgId) throw new Error("billing_invoice_tenant_conflict");
    const epoch = (v: unknown) => typeof v === "number" && v > 0 ? new Date(v * 1000) : null;
    const line = obj.lines?.data?.[0];
    const taxes = obj.total_taxes ?? obj.total_tax_amounts ?? [];
    const status = type === "invoice.paid" ? "PAID" : type === "invoice.voided" ? "VOID" : type === "invoice.marked_uncollectible" ? "UNCOLLECTIBLE" : "OPEN";
    const val = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : 0;
    await tx.invoice.upsert({ where: { providerInvoiceId: obj.id }, create: {
      organizationId: orgId, subscriptionId: sub?.id ?? null, providerSubscriptionId: typeof providerSub === "string" ? providerSub : null,
      providerInvoiceId: obj.id, number: typeof obj.number === "string" ? obj.number : null, status,
      currency: typeof obj.currency === "string" ? obj.currency.toLowerCase() : "usd", subtotal: val(obj.subtotal), tax: Array.isArray(taxes) ? taxes.reduce((sum: number, t: StripeRecord) => sum + val(t.amount), 0) : 0, total: val(obj.total), amountPaid: val(obj.amount_paid), amountDue: val(obj.amount_due),
      periodStart: epoch(line?.period?.start ?? obj.period_start) ?? eventAt, periodEnd: epoch(line?.period?.end ?? obj.period_end) ?? eventAt, dueDate: epoch(obj.due_date), paidAt: type === "invoice.paid" ? epoch(obj.status_transitions?.paid_at) ?? eventAt : null,
      hostedInvoiceUrl: safeStripeUrl(obj.hosted_invoice_url), invoicePdf: safeStripeUrl(obj.invoice_pdf),
    }, update: { subscriptionId: sub?.id ?? undefined, status, amountPaid: val(obj.amount_paid), amountDue: val(obj.amount_due), paidAt: type === "invoice.paid" ? epoch(obj.status_transitions?.paid_at) ?? eventAt : undefined } });
    if (sub && (type === "invoice.payment_failed" || type === "invoice.paid") && (!sub.providerEventCreatedAt || sub.providerEventCreatedAt < eventAt)) {
      const nextStatus = type === "invoice.payment_failed" ? "PAST_DUE" : sub.status === "PAST_DUE" ? "ACTIVE" : sub.status;
      if (nextStatus !== sub.status) await tx.subscription.update({ where: { id: sub.id }, data: { status: nextStatus, providerEventCreatedAt: eventAt } });
      if (type === "invoice.paid") await this.reconcileOrganizationPlan(tx, orgId);
    }
  }

  private async paymentMethod(tx: Prisma.TransactionClient, obj: StripeRecord, orgId: string, detached: boolean) {
    if (typeof obj.id !== "string") return;
    const prior = await tx.paymentMethod.findUnique({ where: { providerPaymentMethodId: obj.id }, select: { organizationId: true } });
    if (prior && prior.organizationId !== orgId) throw new Error("billing_payment_method_tenant_conflict");
    if (detached) { await tx.paymentMethod.deleteMany({ where: { organizationId: orgId, providerPaymentMethodId: obj.id } }); return; }
    const card = obj.card ?? {};
    await tx.paymentMethod.upsert({ where: { providerPaymentMethodId: obj.id }, create: { organizationId: orgId, providerPaymentMethodId: obj.id, type: typeof obj.type === "string" ? obj.type : "unknown", cardBrand: card.brand ?? null, cardLast4: card.last4 ?? null, cardExpMonth: Number.isInteger(card.exp_month) ? card.exp_month : null, cardExpYear: Number.isInteger(card.exp_year) ? card.exp_year : null }, update: { type: typeof obj.type === "string" ? obj.type : "unknown", cardBrand: card.brand ?? null, cardLast4: card.last4 ?? null, cardExpMonth: Number.isInteger(card.exp_month) ? card.exp_month : null, cardExpYear: Number.isInteger(card.exp_year) ? card.exp_year : null } });
  }

  private async customer(tx: Prisma.TransactionClient, orgId: string, providerCustomerId: string) {
    const prior = await tx.billingCustomerIndex.findUnique({ where: { providerCustomerId }, select: { organizationId: true } });
    if (prior && prior.organizationId !== orgId) throw new Error("billing_customer_tenant_conflict");
    await tx.billingCustomer.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, providerCustomerId }, update: { providerCustomerId } });
    if (!prior) await tx.billingCustomerIndex.create({ data: { providerCustomerId, organizationId: orgId } });
  }

  private async reconcileOrganizationPlan(tx: Prisma.TransactionClient, organizationId: string) {
    const active = await tx.subscription.findFirst({ where: { organizationId, status: { in: ["TRIALING", "ACTIVE", "PAST_DUE", "PAUSED"] } }, orderBy: [{ providerEventCreatedAt: "desc" }, { updatedAt: "desc" }], include: { product: { select: { orgPlan: true } } } });
    await tx.organization.update({ where: { id: organizationId }, data: { plan: active?.product.orgPlan ?? "FREE" } });
  }

  private async reconcileProviderSubscriptions() {
    if (this.reconciling || !this.stripe.enabled()) return;
    this.reconciling = true;
    try {
      const rows = await this.prisma.billingSubscriptionIndex.findMany({ where: { active: true }, orderBy: [{ updatedAt: "asc" }, { providerSubscriptionId: "asc" }], take: 50 });
      for (const row of rows) {
        try {
          const providerSubscription = await this.stripe.request("GET", `subscriptions/${encodeURIComponent(row.providerSubscriptionId)}`);
          await withOrganizationTransaction(this.prisma, row.organizationId, (tx) => this.subscription(tx, providerSubscription, row.organizationId, new Date()));
        } catch {
          this.logger.warn("Subscription reconciliation item failed; it will be retried on the next pass");
        }
      }
    } finally { this.reconciling = false; }
  }
}

function isUnique(error: unknown) { return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002"; }
function metadata(value: unknown): Prisma.InputJsonObject { if (!value || typeof value !== "object" || Array.isArray(value)) return {}; const result: Record<string, string> = {}; for (const [key, val] of Object.entries(value)) if (/^[a-z0-9_.-]{1,40}$/i.test(key) && typeof val === "string") result[key] = val.slice(0, 200); return result; }
function safeStripeUrl(value: unknown): string | null { if (typeof value !== "string") return null; try { const url = new URL(value); return url.protocol === "https:" && (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com")) ? url.toString() : null; } catch { return null; } }
