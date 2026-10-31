import {
  exportJWK,
  importPKCS8,
  importSPKI,
  jwtVerify,
  SignJWT,
  type JWK,
} from "jose";

export interface JwtKeyRingEntry {
  kid: string;
  privateKeyPem?: string;
  publicKeyPem: string;
  verifyUntil?: string;
}

export interface JwtKeyRing {
  activeKid: string;
  keys: JwtKeyRingEntry[];
}

/** Parse and validate a secret-store supplied rotation set. */
export function parseJwtKeyRing(serialized: string): JwtKeyRing {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error("JWT_KEY_RING_JSON must contain valid JSON");
  }
  if (!value || typeof value !== "object") {
    throw new Error("JWT_KEY_RING_JSON must be an object");
  }
  const candidate = value as Partial<JwtKeyRing>;
  if (
    typeof candidate.activeKid !== "string" ||
    !Array.isArray(candidate.keys) ||
    candidate.keys.length === 0
  ) {
    throw new Error("JWT_KEY_RING_JSON requires activeKid and nonempty keys");
  }
  const keys = (candidate.keys as JwtKeyRingEntry[]).map((key) => ({
    ...key,
    publicKeyPem:
      typeof key.publicKeyPem === "string"
        ? key.publicKeyPem.replace(/\\n/g, "\n")
        : key.publicKeyPem,
    privateKeyPem:
      typeof key.privateKeyPem === "string"
        ? key.privateKeyPem.replace(/\\n/g, "\n")
        : key.privateKeyPem,
  }));
  const seen = new Set<string>();
  for (const key of keys) {
    if (
      !key ||
      typeof key.kid !== "string" ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(key.kid) ||
      typeof key.publicKeyPem !== "string" ||
      (key.privateKeyPem !== undefined &&
        typeof key.privateKeyPem !== "string") ||
      (key.verifyUntil !== undefined &&
        (typeof key.verifyUntil !== "string" ||
          !Number.isFinite(Date.parse(key.verifyUntil))))
    ) {
      throw new Error("JWT_KEY_RING_JSON contains an invalid key entry");
    }
    if (seen.has(key.kid)) throw new Error("JWT key IDs must be unique");
    seen.add(key.kid);
  }
  const active = keys.find((key) => key.kid === candidate.activeKid);
  if (!active?.privateKeyPem) {
    throw new Error("The active JWT key must include its privateKeyPem");
  }
  return { activeKid: candidate.activeKid, keys };
}

export async function exportPublicJwks(ring: JwtKeyRing): Promise<JWK[]> {
  const now = Date.now();
  const publicKeys: JWK[] = [];
  for (const entry of ring.keys) {
    if (entry.verifyUntil && Date.parse(entry.verifyUntil) <= now) continue;
    const key = await importSPKI(entry.publicKeyPem, "RS256");
    const exported = await exportJWK(key);
    exported.kid = entry.kid;
    exported.use = "sig";
    exported.alg = "RS256";
    publicKeys.push(exported);
  }
  if (!publicKeys.some((key) => key.kid === ring.activeKid)) {
    throw new Error("Active JWT key is expired from the verification set");
  }
  return publicKeys;
}

export async function validateActiveKeyPair(
  ring: JwtKeyRing,
): Promise<CryptoKey> {
  const active = ring.keys.find((key) => key.kid === ring.activeKid);
  if (!active?.privateKeyPem) {
    throw new Error("The active JWT key must include its privateKeyPem");
  }
  const privateKey = await importPKCS8(active.privateKeyPem, "RS256");
  const publicKey = await importSPKI(active.publicKeyPem, "RS256");
  const probe = await new SignJWT({ purpose: "key-pair-validation" })
    .setProtectedHeader({ alg: "RS256", kid: ring.activeKid })
    .setIssuedAt()
    .setExpirationTime("1m")
    .sign(privateKey);
  await jwtVerify(probe, publicKey, { algorithms: ["RS256"] });
  return privateKey;
}
