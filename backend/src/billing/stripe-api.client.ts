import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { loadEnvironment } from "../config/environment";

export type StripeRecord = Record<string, any>;

@Injectable()
export class StripeApiClient {
  enabled(): boolean {
    const env = loadEnvironment();
    return env.BILLING_ENABLED && Boolean(env.STRIPE_SECRET_KEY);
  }

  async request<T extends StripeRecord>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    parameters: Record<string, string | number | boolean | undefined> = {},
    idempotencyKey?: string,
  ): Promise<T> {
    const env = loadEnvironment();
    if (!env.BILLING_ENABLED || !env.STRIPE_SECRET_KEY) {
      throw new ServiceUnavailableException("Billing provider is not enabled");
    }
    const url = new URL(`https://api.stripe.com/v1/${path.replace(/^\/+/, "")}`);
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(parameters)) {
      if (value !== undefined) body.set(key, String(value));
    }
    if (method === "GET") for (const [key, value] of body) url.searchParams.set(key, value);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
          "Stripe-Version": env.STRIPE_API_VERSION,
          ...(method !== "GET" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        ...(method !== "GET" ? { body } : {}),
        signal: controller.signal,
      });
      const result = await response.json().catch(() => ({})) as StripeRecord;
      if (!response.ok || typeof result.id !== "string") {
        // Never propagate provider response bodies; they can contain customer data.
        throw new ServiceUnavailableException("Billing provider request failed");
      }
      return result as T;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException("Billing provider is temporarily unavailable");
    } finally {
      clearTimeout(timeout);
    }
  }
}
