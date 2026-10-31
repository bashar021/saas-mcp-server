import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import { StorageService } from "./storage.service";

type UploadedAsset = {
  buffer: Buffer;
  size: number;
  mimetype: string;
  originalname: string;
};

@ApiTags("assets")
@ApiBearerAuth()
@Controller("assets")
@UseGuards(PermissionsGuard)
export class StorageController {
  constructor(private readonly storage: StorageService) {}

  @Post()
  @RequirePermissions("organization:update")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    }),
  )
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: UploadedAsset,
    @Req() request: Request,
  ) {
    return this.storage.upload(
      user.userId,
      file,
      String(request.query.purpose ?? "attachment"),
    );
  }

  @Post("me/avatar")
  @RequirePermissions("organization:read")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    }),
  )
  avatar(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: UploadedAsset,
  ) {
    return this.storage.uploadAvatar(user.userId, file);
  }

  @Post("organization/logo")
  @RequirePermissions("organization:update")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    }),
  )
  logo(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: UploadedAsset,
  ) {
    return this.storage.uploadOrganizationLogo(user.userId, file);
  }

  @Get(":id")
  @RequirePermissions("organization:read")
  async download(
    @Param("id", ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    const file = await this.storage.download(id);
    response.setHeader("Content-Type", file.mimeType);
    response.setHeader("Content-Length", file.buffer.length);
    response.setHeader(
      "Content-Disposition",
      file.mimeType.startsWith("image/")
        ? "inline"
        : `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
    );
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "private, no-store");
    response.end(file.buffer);
  }

  @Post(":id/scan")
  @RequirePermissions("organization:update")
  scan(@Param("id", ParseUUIDPipe) id: string) {
    return this.storage.scanPending(id);
  }

  @Delete(":id")
  @RequirePermissions("organization:update")
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.storage.remove(user.userId, id);
  }
}
