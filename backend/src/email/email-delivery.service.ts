import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma, OutboxEvent } from "@prisma/client";
import nodemailer, { type Transporter } from "nodemailer";
import { loadEnvironment } from "../config/environment";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { OutboxService } from "../jobs/outbox.service";

export type EmailTemplate =
  "verification" | "password_reset" | "magic_link" | "invitation";

type EmailPayload = {
  to: string;
  template: EmailTemplate;
  data: Record<string, string>;
};

type EncryptedEmail = {
  version: 1;
  keyId: string;
  iv: string;
  tag: string;
  ciphertext: string;
};

function keyId(keyHex: string): string {
  return createHash("sha256")
    .update(Buffer.from(keyHex, "hex"))
    .digest("hex")
    .slice(0, 16);
}

function encrypt(payload: EmailPayload, keyHex: string): EncryptedEmail {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  return {
    version: 1,
    keyId: keyId(keyHex),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

function decrypt(
  value: unknown,
  keyHex: string,
  previousKeyHex?: string,
): EmailPayload {
  if (!value || typeof value !== "object")
    throw new Error("invalid_email_payload");
  const encrypted = value as EncryptedEmail;
  if (encrypted.version !== 1)
    throw new Error("unsupported_email_payload_version");
  const selectedKey =
    keyId(keyHex) === encrypted.keyId
      ? keyHex
      : previousKeyHex && keyId(previousKeyHex) === encrypted.keyId
        ? previousKeyHex
        : undefined;
  if (!selectedKey) throw new Error("email_payload_key_unavailable");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(selectedKey, "hex"),
    Buffer.from(encrypted.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
  const clear = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  const result = JSON.parse(clear) as EmailPayload;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.to) ||
    !["verification", "password_reset", "magic_link", "invitation"].includes(
      result.template,
    ) ||
    !result.data ||
    typeof result.data !== "object" ||
    Object.values(result.data).some(
      (item) => typeof item !== "string" || item.length > 8_192,
    )
  ) {
    throw new Error("invalid_email_recipient");
  }
  return result;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );
}

function render(template: EmailTemplate, data: Record<string, string>) {
  const token = escapeHtml(data.token ?? "");
  const organizationName = (data.organizationName ?? "organization")
    .replace(/[\r\n\x00-\x1f\x7f]/g, " ")
    .slice(0, 120);
  const organization = escapeHtml(organizationName);
  const organizationSsoUrl = data.organizationSsoUrl
    ? escapeHtml(data.organizationSsoUrl)
    : "";
  const copy: Record<EmailTemplate, { subject: string; intro: string }> = {
    verification: {
      subject: "Verify your email",
      intro:
        "Use this one-time verification token to confirm your email address:",
    },
    password_reset: {
      subject: "Reset your password",
      intro: "Use this one-time password reset token:",
    },
    magic_link: {
      subject: "Your sign-in token",
      intro: "Use this one-time sign-in token to access your account:",
    },
    invitation: {
      subject: `Invitation to ${organizationName}`,
      intro: `You were invited to join ${organization}. Create your account with this one-time invitation token. If you already have an account, use company sign-in:`,
    },
  };
  const selected = copy[template];
  const ssoText = template === "invitation" && data.organizationSsoUrl
    ? `\n\nCompany SSO: ${data.organizationSsoUrl}`
    : "";
  const ssoHtml = template === "invitation" && organizationSsoUrl
    ? `<p><a href="${organizationSsoUrl}">Continue with company SSO</a></p>`
    : "";
  const text = `${selected.intro}\n\n${data.token ?? ""}${ssoText}\n\nThis token expires soon. If you did not request this message, ignore it.`;
  const html = `<p>${escapeHtml(selected.intro)}</p><p><code>${token}</code></p>${ssoHtml}<p>This token expires soon. If you did not request this message, ignore it.</p>`;
  return { subject: selected.subject, text, html };
}

@Injectable()
export class EmailDeliveryService {
  private transporter?: Transporter;
  constructor(private readonly outbox: OutboxService) {}

  async enqueue(
    tx: Prisma.TransactionClient,
    to: string,
    template: EmailTemplate,
    data: Record<string, string>,
    scope: {
      organizationId?: string;
      actorUserId?: string;
      verifiedOrganizationScope?: boolean;
    } = {},
  ): Promise<void> {
    const environment = loadEnvironment();
    const normalizedTo = to.toLowerCase().trim();
    const serialized = JSON.stringify({ to: normalizedTo, template, data });
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedTo) ||
      Buffer.byteLength(serialized, "utf8") > 16_384 ||
      Object.values(data).some(
        (item) => typeof item !== "string" || item.length > 8_192,
      )
    ) {
      throw new TypeError("Invalid or oversized email delivery payload");
    }
    const encrypted = encrypt(
      { to: normalizedTo, template, data },
      environment.EMAIL_PAYLOAD_ENCRYPTION_KEY,
    );
    const envelope = {
      eventType: "email.delivery.requested",
      schemaVersion: 1,
      payload: encrypted as unknown as Prisma.InputJsonValue,
      organizationId: scope.organizationId,
      actorUserId: scope.actorUserId,
    };
    if (scope.verifiedOrganizationScope) {
      await this.outbox.recordForVerifiedOrganizationInTransaction(tx, envelope);
    } else {
      await this.outbox.recordInTransaction(tx, envelope);
    }
  }

  async deliver(event: OutboxEvent): Promise<void> {
    const environment = loadEnvironment();
    if (!environment.EMAIL_ENABLED || !environment.EMAIL_SMTP_URL) {
      throw new ServiceUnavailableException("Email provider is not configured");
    }
    const payload = decrypt(
      event.payload,
      environment.EMAIL_PAYLOAD_ENCRYPTION_KEY,
      environment.EMAIL_PAYLOAD_ENCRYPTION_KEY_PREVIOUS,
    );
    this.transporter ??= nodemailer.createTransport({
      url: environment.EMAIL_SMTP_URL,
      requireTLS: new URL(environment.EMAIL_SMTP_URL).protocol === "smtp:",
    });
    const message = render(payload.template, payload.data);
    await this.transporter.sendMail({
      from: environment.EMAIL_FROM,
      to: payload.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      messageId: `<${event.id}@company-mcp>`,
    });
  }
}

@Injectable()
export class EmailJobRegistration {
  constructor(
    private readonly handlers: JobHandlerRegistry,
    private readonly delivery: EmailDeliveryService,
  ) {
    if (loadEnvironment().EMAIL_ENABLED) {
      this.handlers.register("email.delivery.requested", (event) =>
        this.delivery.deliver(event),
      );
    }
  }
}
