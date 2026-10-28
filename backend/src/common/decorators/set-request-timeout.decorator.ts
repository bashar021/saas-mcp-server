import { SetMetadata } from "@nestjs/common";

export const REQUEST_TIMEOUT_METADATA = "gateway:request-timeout-ms";

export const SetRequestTimeout = (
  milliseconds: number,
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUEST_TIMEOUT_METADATA, milliseconds);
