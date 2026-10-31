import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
} from "class-validator";

const ALLOWED_EVENTS = [
  "tool.created",
  "tool.published",
  "tool.disabled",
  "tool.version.created",
  "tool.access_policy.updated",
  "tool.invoked",
  "tool.invocation.failed",
  "backend.created",
  "backend.enabled",
  "backend.disabled",
  "organization.settings.updated",
  "organization.deactivated",
  "organization.reactivated",
  "organization.suspended",
  "tenant.provisioned",
  "tenant.deactivated",
  "tenant.suspended",
  "tenant.reactivated",
  "billing.subscription.active",
  "billing.subscription.past_due",
  "billing.subscription.canceled",
];

export class CreateWebhookEndpointDto {
  @IsString()
  @MaxLength(2048)
  url!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(32)
  @IsString({ each: true })
  events!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;
}

export class UpdateWebhookEndpointDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(32)
  @IsString({ each: true })
  events?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;
}

export function validateEventSubscriptions(events: string[]): void {
  const allowed = new Set(ALLOWED_EVENTS);
  if (
    new Set(events).size !== events.length ||
    events.some(
      (event) => !allowed.has(event) && !/^[a-z][a-z0-9_-]*\.\*$/.test(event),
    )
  ) {
    throw new TypeError(
      "One or more webhook event subscriptions are not supported",
    );
  }
}

export class WebhookIdDto {
  @Matches(/^[0-9a-f-]{36}$/i)
  id!: string;
}
