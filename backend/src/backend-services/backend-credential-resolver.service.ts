import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";

const ENV_REFERENCE = /^secret:\/\/env\/([A-Z][A-Z0-9_]{0,127})$/;

/** Resolves deployment-injected secrets without persisting or returning values. */
@Injectable()
export class BackendCredentialResolverService {
  resolve(reference: string): string {
    const match = ENV_REFERENCE.exec(reference);
    if (!reference) {
      throw new ServiceUnavailableException("Backend credential is unavailable");
    }
    if (!match) {
      throw new BadRequestException("Backend credential reference is unsupported");
    }
    const value = process.env[match[1]];
    if (
      !value ||
      value.length > 8192 ||
      /[\r\n\u0000]/.test(value)
    ) {
      throw new ServiceUnavailableException(
        "Backend credential is unavailable",
      );
    }
    return value;
  }
}
