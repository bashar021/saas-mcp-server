import { Injectable } from "@nestjs/common";
import type { OutboxEvent } from "@prisma/client";

export type JobHandler = (event: OutboxEvent) => Promise<void>;

@Injectable()
export class JobHandlerRegistry {
  private readonly handlers = new Map<string, Set<JobHandler>>();

  register(eventType: string, handler: JobHandler): void {
    const registered = this.handlers.get(eventType) ?? new Set<JobHandler>();
    registered.add(handler);
    this.handlers.set(eventType, registered);
  }

  get(eventType: string): JobHandler | undefined {
    const handlers = [
      ...(this.handlers.get(eventType) ?? []),
      ...(this.handlers.get("*") ?? []),
    ];
    if (!handlers.length) return undefined;
    return async (event) => {
      for (const handler of handlers) await handler(event);
    };
  }
}
