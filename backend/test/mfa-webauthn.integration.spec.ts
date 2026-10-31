import {
  createHash,
  generateKeyPairSync,
  sign as cryptoSign,
} from "node:crypto";
import * as cbor from "cbor";
import { PrismaService } from "../src/database/prisma.service";
import { MfaWebauthnService } from "../src/auth/mfa/mfa-webauthn.service";
import { runWithTenant } from "../src/database/tenant-context.store";
import type { TenantContext } from "../src/database/tenant-context.store";

const RP_ID = "localhost";
const ORIGIN = "http://localhost:4100";
const AAGUID = Buffer.alloc(16); // all-zero is valid ("no attestation GUID")

/**
 * authentication-methods-plan.md section 9 WebAuthn flow: there is no real
 * browser/authenticator in this environment, so this constructs a REAL
 * "none"-format attestation (registration) and a REAL ECDSA assertion
 * (authentication) by hand — a real P-256 keypair signs real bytes, a real
 * COSE public key is CBOR-encoded, and `@simplewebauthn/server`'s actual
 * `verifyRegistrationResponse`/`verifyAuthenticationResponse` functions do
 * the real cryptographic verification. This is a synthetic authenticator,
 * not a mocked verification function — the signature check itself is
 * genuinely exercised, including a tampered-signature rejection case.
 */
describe("WebAuthn MFA against a synthetic authenticator", () => {
  let prisma: PrismaService;
  let service: MfaWebauthnService;
  let userId: string;
  let organizationId: string;
  let tenantContext: TenantContext;

  beforeAll(async () => {
    process.env.JWT_ISSUER = "http://localhost:4100/";
    prisma = new PrismaService();
    service = new MfaWebauthnService(prisma);

    const organization = await prisma.organization.create({
      data: {
        name: "WebAuthn Test Org",
        slug: `webauthn-test-${Date.now()}`,
        status: "ACTIVE",
      },
    });
    organizationId = organization.id;
    const user = await prisma.user.create({
      data: {
        email: `webauthn-${Date.now()}@example.com`,
        normalizedEmail: `webauthn-${Date.now()}@example.com`,
        name: "WebAuthn Test User",
        status: "ACTIVE",
        emailVerified: true,
      },
    });
    userId = user.id;
    await prisma.membership.create({
      data: {
        userId,
        organizationId,
        role: "OWNER",
        status: "ACTIVE",
        joinedAt: new Date(),
      },
    });
    tenantContext = {
      organizationId,
      orgSlug: organization.slug,
      orgPlan: organization.plan,
      orgStatus: organization.status,
      userId,
      role: "OWNER",
      resolvedVia: "jwt",
      resolvedAt: Date.now(),
    };
  });

  afterAll(async () => {
    await prisma.mfaDevice.deleteMany({ where: { userId } });
    await prisma.webauthnChallenge.deleteMany({ where: { userId } });
    await prisma.membership.deleteMany({ where: { organizationId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  function buildCosePublicKey(x: Buffer, y: Buffer): Buffer {
    const coseKey = new Map<number, unknown>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, x],
      [-3, y],
    ]);
    return cbor.encode(coseKey);
  }

  function buildAuthData(opts: {
    includeAttestedCredentialData: boolean;
    credentialId?: Buffer;
    cosePublicKey?: Buffer;
    signCount: number;
    userVerified: boolean;
  }): Buffer {
    const rpIdHash = createHash("sha256").update(RP_ID).digest();
    // UP (0x01) always set; UV (0x04) when requested; AT (0x40) only when
    // this authData carries attestedCredentialData (registration).
    let flags = 0x01;
    if (opts.userVerified) flags |= 0x04;
    if (opts.includeAttestedCredentialData) flags |= 0x40;

    const signCountBuf = Buffer.alloc(4);
    signCountBuf.writeUInt32BE(opts.signCount, 0);

    const parts = [rpIdHash, Buffer.from([flags]), signCountBuf];
    if (opts.includeAttestedCredentialData) {
      const credId = opts.credentialId!;
      const credIdLen = Buffer.alloc(2);
      credIdLen.writeUInt16BE(credId.length, 0);
      parts.push(AAGUID, credIdLen, credId, opts.cosePublicKey!);
    }
    return Buffer.concat(parts);
  }

  function clientDataJSON(type: string, challenge: string): Buffer {
    return Buffer.from(
      JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false }),
    );
  }

  it("registers a synthetic authenticator and authenticates with it", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const x = Buffer.from(jwk.x, "base64url");
    const y = Buffer.from(jwk.y, "base64url");
    const credentialId = Buffer.from("synthetic-credential-1");

    // --- Registration ceremony ---
    const regOptions = await service.generateRegistrationOptions(
      userId,
      "webauthn-test@example.com",
      "WebAuthn Test User",
    );

    const regClientData = clientDataJSON(
      "webauthn.create",
      regOptions.challenge,
    );
    const regAuthData = buildAuthData({
      includeAttestedCredentialData: true,
      credentialId,
      cosePublicKey: buildCosePublicKey(x, y),
      signCount: 0,
      userVerified: true,
    });
    const attestationObject = cbor.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", {}],
        ["authData", regAuthData],
      ]),
    );

    const { deviceId } = await runWithTenant(tenantContext, () =>
      service.verifyRegistration(userId, "Synthetic Key", {
        id: credentialId.toString("base64url"),
        rawId: credentialId.toString("base64url"),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: regClientData.toString("base64url"),
          attestationObject: attestationObject.toString("base64url"),
          transports: ["usb"],
        },
      } as never),
    );
    expect(deviceId).toEqual(expect.any(String));

    const storedDevice = await prisma.mfaDevice.findUniqueOrThrow({
      where: { id: deviceId },
    });
    expect(storedDevice.verified).toBe(true);
    expect(storedDevice.counter).toBe(0);

    // --- Authentication ceremony ---
    const authOptions = await service.generateAuthenticationOptions(userId);
    const authClientData = clientDataJSON(
      "webauthn.get",
      authOptions.challenge,
    );
    const authAuthData = buildAuthData({
      includeAttestedCredentialData: false,
      signCount: 1,
      userVerified: true,
    });
    const clientDataHash = createHash("sha256").update(authClientData).digest();
    const signedData = Buffer.concat([authAuthData, clientDataHash]);
    const signature = cryptoSign(null, signedData, {
      key: privateKey,
      dsaEncoding: "der",
    });

    const verified = await service.verifyAuthentication(userId, {
      id: credentialId.toString("base64url"),
      rawId: credentialId.toString("base64url"),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: authClientData.toString("base64url"),
        authenticatorData: authAuthData.toString("base64url"),
        signature: signature.toString("base64url"),
      },
    } as never);
    expect(verified).toBe(true);

    const updatedDevice = await prisma.mfaDevice.findUniqueOrThrow({
      where: { id: deviceId },
    });
    expect(updatedDevice.counter).toBe(1);
  });

  it("rejects an authentication assertion with a tampered signature", async () => {
    const { publicKey } = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const x = Buffer.from(jwk.x, "base64url");
    const y = Buffer.from(jwk.y, "base64url");
    const credentialId = Buffer.from("synthetic-credential-tamper-test");

    const regOptions = await service.generateRegistrationOptions(
      userId,
      "webauthn-tamper@example.com",
      "WebAuthn Tamper Test",
    );
    const regClientData = clientDataJSON(
      "webauthn.create",
      regOptions.challenge,
    );
    const regAuthData = buildAuthData({
      includeAttestedCredentialData: true,
      credentialId,
      cosePublicKey: buildCosePublicKey(x, y),
      signCount: 0,
      userVerified: true,
    });
    const attestationObject = cbor.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", {}],
        ["authData", regAuthData],
      ]),
    );
    await runWithTenant(tenantContext, () =>
      service.verifyRegistration(userId, "Tamper Test Key", {
        id: credentialId.toString("base64url"),
        rawId: credentialId.toString("base64url"),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: regClientData.toString("base64url"),
          attestationObject: attestationObject.toString("base64url"),
          transports: ["usb"],
        },
      } as never),
    );

    const authOptions = await service.generateAuthenticationOptions(userId);
    const authClientData = clientDataJSON(
      "webauthn.get",
      authOptions.challenge,
    );
    const authAuthData = buildAuthData({
      includeAttestedCredentialData: false,
      signCount: 1,
      userVerified: true,
    });
    const clientDataHash = createHash("sha256").update(authClientData).digest();
    const signedData = Buffer.concat([authAuthData, clientDataHash]);
    // Sign with a DIFFERENT, unrelated key — simulates a forged assertion.
    const attacker = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const forgedSignature = cryptoSign(null, signedData, {
      key: attacker.privateKey,
      dsaEncoding: "der",
    });

    const verified = await service.verifyAuthentication(userId, {
      id: credentialId.toString("base64url"),
      rawId: credentialId.toString("base64url"),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: authClientData.toString("base64url"),
        authenticatorData: authAuthData.toString("base64url"),
        signature: forgedSignature.toString("base64url"),
      },
    } as never);
    expect(verified).toBe(false);
  });
});
