import { Injectable } from "@nestjs/common";
import type { OutboxEvent } from "@prisma/client";

export type JobHandler = (event: OutboxEvent) => Promise<void>;

@Injectable()
export class JobHandlerRegistry {
  private readonly handlers = new Map<string, JobHandler>();

  register(eventType: string, handler: JobHandler): void {
    if (this.handlers.has(eventType)) {
      throw new Error(`Duplicate job handler: ${eventType}`);
    }
    this.handlers.set(eventType, handler);
  }

  get(eventType: string): JobHandler | undefined {
    return this.handlers.get(eventType);
  }
}
