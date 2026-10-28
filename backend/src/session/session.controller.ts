import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { isApiKeySessionId } from "../auth/api-key/api-key.service";
import { SessionService } from "./session.service";

@ApiTags("sessions")
@Controller("auth/sessions")
export class SessionController {
  constructor(
    private readonly sessions: SessionService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    this.requireInteractiveSession(user);
    const sessions = await this.sessions.getActiveSessionsForUser(
      user.userId,
      user.organizationId,
    );
    return sessions.map((session) => ({
      id: session.id,
      current: session.id === user.sessionId,
      authMethod: session.authMethod,
      mfaVerified: session.mfaVerified,
      mfaMethod: session.mfaMethod,
      ipAddress: session.ipAddress,
      lastIp: session.lastIp,
      userAgent: session.userAgent,
      deviceFingerprint: session.deviceFingerprint,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      expiresAt: session.expiresAt,
      idleExpiresAt: session.idleExpiresAt,
    }));
  }

  @Get(":id")
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
  ) {
    this.requireInteractiveSession(user);
    const sessions = await this.sessions.getActiveSessionsForUser(
      user.userId,
      user.organizationId,
    );
    const session = sessions.find((candidate) => candidate.id === id);
    if (!session) throw new NotFoundException("Session not found");
    // Never serialize the ORM object: it contains refresh-token hashes and
    // rotation metadata that are server-side secrets, not session details.
    return {
      id: session.id,
      current: session.id === user.sessionId,
      authMethod: session.authMethod,
      mfaVerified: session.mfaVerified,
      mfaMethod: session.mfaMethod,
      ipAddress: session.ipAddress,
      lastIp: session.lastIp,
      userAgent: session.userAgent,
      deviceFingerprint: session.deviceFingerprint,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      expiresAt: session.expiresAt,
      idleExpiresAt: session.idleExpiresAt,
    };
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
  ): Promise<void> {
    this.requireInteractiveSession(user);
    await this.sessions.revokeOwned(
      user.userId,
      user.organizationId,
      id,
      "user_revoked",
    );
  }

  @Delete()
  async revokeOthers(@CurrentUser() user: AuthenticatedUser) {
    this.requireInteractiveSession(user);
    const sessionsRevoked = await this.sessions.revokeAllForUser(
      user.userId,
      "user_revoked_others",
      user.sessionId,
    );
    return { sessionsRevoked };
  }

  private requireInteractiveSession(user: AuthenticatedUser): void {
    if (isApiKeySessionId(user.sessionId)) {
      throw new UnauthorizedException(
        "Session management requires an interactive user session",
      );
    }
  }
}
