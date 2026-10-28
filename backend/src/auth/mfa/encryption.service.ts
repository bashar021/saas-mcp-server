import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { loadEnvironment } from "../../config/environment";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

/**
 * AM plan section 9: AES-256-GCM for the one MFA field that is a genuine
 * ongoing secret (a TOTP seed, re-used on every login) rather than a
 * single-use or hashable value. Output is `base64(iv || authTag || ciphertext)`
 * — self-contained, no separate IV storage needed.
 */
@Injectable()
export class EncryptionService {
  private readonly key: Buffer;

  constructor() {
    this.key = Buffer.from(loadEnvironment().MFA_ENCRYPTION_KEY, "hex");
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
  }

  decrypt(payload: string): string {
    const buffer = Buffer.from(payload, "base64");
    const iv = buffer.subarray(0, IV_LENGTH);
    const authTag = buffer.subarray(IV_LENGTH, IV_LENGTH + 16);
    const ciphertext = buffer.subarray(IV_LENGTH + 16);
    const decipher = createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  }
}
