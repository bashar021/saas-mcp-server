import { BadRequestException, Injectable } from "@nestjs/common";
import * as argon2 from "argon2";

const DUMMY_PASSWORD_FOR_TIMING = "dummy-password-for-constant-time-comparison";

/**
 * AUTH plan section 19: Argon2id per OWASP's current baseline — memory-hard
 * (GPU/ASIC-resistant) and side-channel resistant, unlike bcrypt's
 * cost-factor-only design. Named `PasswordService` rather than living under a
 * separate `UsersModule` (the plan's sketch) — this project has no profile
 * management yet (that's the SETTINGS module), so a standalone users module
 * would own nothing but this.
 */
@Injectable()
export class PasswordService {
  private readonly hashOptions: argon2.Options = {
    type: argon2.argon2id,
    memoryCost: 65_536, // 64 MB
    timeCost: 3,
    parallelism: 4,
    hashLength: 32,
  };

  async hash(password: string): Promise<string> {
    return argon2.hash(password, this.hashOptions);
  }

  async verify(storedHash: string, candidate: string): Promise<boolean> {
    try {
      return await argon2.verify(storedHash, candidate);
    } catch {
      return false;
    }
  }

  /** Hashes a dummy password so a "user not found" path takes the same time
   * as a real verification, preventing timing-based email enumeration. */
  async dummyVerify(): Promise<void> {
    await argon2.hash(DUMMY_PASSWORD_FOR_TIMING, this.hashOptions);
  }

  validateStrength(
    password: string,
    policy: { minLength?: number; requireUppercase?: boolean; requireNumber?: boolean; requireSpecialChar?: boolean } = {},
  ): void {
    const errors: string[] = [];
    const minLength = policy.minLength ?? 8;
    if (password.length < minLength)
      errors.push(`Password must be at least ${minLength} characters`);
    if (password.length > 128)
      errors.push("Password must be at most 128 characters");
    if (!/[a-z]/.test(password))
      errors.push("Password must contain a lowercase letter");
    if ((policy.requireUppercase ?? true) && !/[A-Z]/.test(password))
      errors.push("Password must contain an uppercase letter");
    if ((policy.requireNumber ?? true) && !/[0-9]/.test(password)) errors.push("Password must contain a digit");
    if (policy.requireSpecialChar && !/[^A-Za-z0-9]/.test(password)) errors.push("Password must contain a special character");
    if (errors.length > 0) throw new BadRequestException(errors);
  }
}
