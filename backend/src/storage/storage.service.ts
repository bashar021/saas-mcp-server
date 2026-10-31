import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
type UploadedAsset = {
  buffer: Buffer;
  size: number;
  mimetype: string;
  originalname: string;
};
const MIME_SIGNATURES: Array<{ mime: string; prefix: number[] }> = [
  {
    mime: "image/png",
    prefix: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  },
  { mime: "image/jpeg", prefix: [0xff, 0xd8, 0xff] },
  { mime: "image/gif", prefix: [0x47, 0x49, 0x46, 0x38] },
  { mime: "application/pdf", prefix: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { mime: "image/webp", prefix: [0x52, 0x49, 0x46, 0x46] },
];

function detectMime(buffer: Buffer): string | null {
  for (const item of MIME_SIGNATURES) {
    if (!item.prefix.every((byte, index) => buffer[index] === byte)) continue;
    if (
      item.mime === "image/webp" &&
      buffer.toString("ascii", 8, 12) !== "WEBP"
    )
      continue;
    return item.mime;
  }
  return null;
}

@Injectable()
export class StorageService {
  private readonly root = resolve(
    process.env.ASSET_STORAGE_PATH || "/var/lib/mcp/assets",
  );
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async upload(
    ownerUserId: string,
    file: UploadedAsset | undefined,
    purpose: string,
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException("A file is required");
    if (file.size > MAX_FILE_BYTES)
      throw new BadRequestException("File exceeds 10 MiB limit");
    if (!/^(avatar|logo|attachment|export)$/.test(purpose))
      throw new BadRequestException("Unsupported asset purpose");
    const mimeType = detectMime(file.buffer);
    if (!mimeType || mimeType !== file.mimetype)
      throw new BadRequestException(
        "File content does not match an allowed image or PDF type",
      );
    if (
      (purpose === "avatar" || purpose === "logo") &&
      !mimeType.startsWith("image/")
    )
      throw new BadRequestException("Avatars and logos must be images");
    const { organizationId } = requireTenantContext();
    const objectKey = `${organizationId}/${randomUUID()}`;
    const path = resolve(this.root, objectKey);
    if (!path.startsWith(`${this.root}/`))
      throw new BadRequestException("Invalid storage key");
    await mkdir(resolve(path, ".."), { recursive: true, mode: 0o700 });
    await writeFile(path, file.buffer, { flag: "wx", mode: 0o600 });
    try {
      // Without a configured malware scanner, keep the object quarantined and
      // refuse downloads; never silently treat an unscanned upload as clean.
      const status = process.env.CLAMAV_HOST
        ? await this.scan(file.buffer)
        : "PENDING_SCAN";
      const metadata = await withTenantTransaction(this.prisma, (tx) =>
        tx.fileMetadata.create({
          data: {
            organizationId,
            ownerUserId,
            objectKey,
            originalName:
              basename(file.originalname)
                .replace(/[\r\n\0]/g, "")
                .slice(0, 255) || "upload",
            mimeType,
            sizeBytes: BigInt(file.size),
            sha256: createHash("sha256").update(file.buffer).digest("hex"),
            purpose,
            status,
          },
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true,
            status: true,
            createdAt: true,
          },
        }),
      );
      return {
        ...metadata,
        sizeBytes: metadata.sizeBytes.toString(),
        downloadPath:
          metadata.status === "CLEAN" ? `/api/v1/assets/${metadata.id}` : null,
      };
    } catch (error) {
      await unlink(path).catch(() => undefined);
      throw error;
    }
  }

  async uploadAvatar(userId: string, file: UploadedAsset | undefined) {
    const asset = await this.upload(userId, file, "avatar");
    if (asset.status !== "CLEAN") return asset;
    const avatarUrl = `/api/v1/assets/${asset.id}`;
    await withTenantTransaction(this.prisma, async (tx) => {
      const changed = await tx.user.updateMany({
        where: { id: userId, deletedAt: null },
        data: { avatarUrl, profileVersion: { increment: 1 } },
      });
      if (changed.count !== 1)
        throw new NotFoundException("User profile not found");
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "user.avatar.updated",
        category: "AUTH",
        resourceType: "User",
        resourceId: userId,
      });
    });
    return { ...asset, avatarUrl };
  }

  async uploadOrganizationLogo(
    actorId: string,
    file: UploadedAsset | undefined,
  ) {
    const asset = await this.upload(actorId, file, "logo");
    if (asset.status !== "CLEAN") return asset;
    const { organizationId } = requireTenantContext();
    const logoUrl = `/api/v1/assets/${asset.id}`;
    await withTenantTransaction(this.prisma, async (tx) => {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { settingsVersion: true },
      });
      if (!org) throw new NotFoundException("Organization not found");
      await tx.organization.update({
        where: { id: organizationId },
        data: { logoUrl, settingsVersion: { increment: 1 } },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "organization.settings.updated",
        category: "ORGANIZATION",
        resourceType: "Organization",
        resourceId: organizationId,
        metadata: { version: org.settingsVersion + 1 },
      });
    });
    return { ...asset, logoUrl };
  }

  async download(id: string) {
    const { organizationId } = requireTenantContext();
    const row = await withTenantTransaction(this.prisma, (tx) =>
      tx.fileMetadata.findFirst({
        where: { id, organizationId, status: "CLEAN" },
        select: { objectKey: true, originalName: true, mimeType: true },
      }),
    );
    if (!row) throw new NotFoundException("Clean asset not found");
    const path = resolve(this.root, row.objectKey);
    if (!path.startsWith(`${this.root}/`))
      throw new NotFoundException("Asset not found");
    try {
      return { ...row, buffer: await readFile(path) };
    } catch {
      throw new NotFoundException("Asset content not found");
    }
  }

  async scanPending(id: string) {
    const { organizationId } = requireTenantContext();
    const row = await withTenantTransaction(this.prisma, (tx) =>
      tx.fileMetadata.findFirst({
        where: { id, organizationId, status: "PENDING_SCAN" },
        select: { id: true, objectKey: true },
      }),
    );
    if (!row) throw new NotFoundException("Pending asset not found");
    const buffer = await readFile(resolve(this.root, row.objectKey)).catch(
      () => {
        throw new NotFoundException("Asset content not found");
      },
    );
    const status = await this.scan(buffer);
    await withTenantTransaction(this.prisma, (tx) =>
      tx.fileMetadata.updateMany({
        where: { id, organizationId, status: "PENDING_SCAN" },
        data: { status },
      }),
    );
    return {
      id,
      status,
      downloadPath: status === "CLEAN" ? `/api/v1/assets/${id}` : null,
    };
  }

  async remove(actorId: string, id: string) {
    const { organizationId } = requireTenantContext();
    const result = await withTenantTransaction(this.prisma, async (tx) => {
      const row = await tx.fileMetadata.findFirst({
        where: { id, organizationId },
        select: { id: true, objectKey: true },
      });
      if (!row) throw new NotFoundException("Asset not found");
      await tx.fileMetadata.update({
        where: { id },
        data: { status: "DELETED" },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "asset.deleted",
        category: "ORGANIZATION",
        resourceType: "FileMetadata",
        resourceId: id,
      });
      return { id, status: "DELETED" as const, objectKey: row.objectKey };
    });
    await unlink(resolve(this.root, result.objectKey)).catch(() => undefined);
    return { id, status: result.status };
  }

  private async scan(buffer: Buffer): Promise<"CLEAN" | "QUARANTINED"> {
    const net = await import("node:net");
    const host = process.env.CLAMAV_HOST;
    const port = Number(process.env.CLAMAV_PORT || 3310);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535)
      throw new ServiceUnavailableException(
        "Malware scanner configuration is invalid",
      );
    return new Promise((resolveScan, reject) => {
      const socket = net.createConnection({ host, port });
      let output = "";
      let settled = false;
      const finish = (error?: Error, infected = false) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (error)
          reject(
            new ServiceUnavailableException(
              "Malware scan could not be completed",
            ),
          );
        else resolveScan(infected ? "QUARANTINED" : "CLEAN");
      };
      socket.setTimeout(15_000, () => finish(new Error("timeout")));
      socket.on("error", (error) => finish(error));
      socket.on("data", (chunk) => {
        output += chunk.toString("utf8");
        if (output.includes("OK")) finish();
        else if (output.includes("FOUND")) finish(undefined, true);
        else if (output.includes("ERROR")) finish(new Error("scanner-error"));
      });
      socket.on("connect", () => {
        const size = Buffer.alloc(4);
        size.writeUInt32BE(buffer.length);
        socket.write(
          Buffer.concat([
            Buffer.from("zINSTREAM\0"),
            size,
            buffer,
            Buffer.alloc(4),
          ]),
        );
      });
    });
  }
}
