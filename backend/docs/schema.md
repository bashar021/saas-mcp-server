# Schema Reference

Generated from `prisma/schema.prisma` by `npm run db:docs`. Do not edit by hand.

## User

| Field | Type |
|---|---|
| `id` | String (id) |
| `email` | String (unique) |
| `normalizedEmail` | String (unique) |
| `name` | String |
| `avatarUrl` | String (nullable) |
| `passwordHash` | String (nullable) |
| `emailVerified` | Boolean |
| `emailVerifiedAt` | DateTime (nullable) |
| `verificationToken` | String (unique, nullable) |
| `verificationExpiry` | DateTime (nullable) |
| `passwordResetToken` | String (unique, nullable) |
| `passwordResetExpiry` | DateTime (nullable) |
| `lastLoginAt` | DateTime (nullable) |
| `failedLoginAttempts` | Int |
| `lockedUntil` | DateTime (nullable) |
| `status` | UserStatus |
| `deletedAt` | DateTime (nullable) |
| `createdAt` | DateTime |
| `updatedAt` | DateTime |

**Relations**

- has many `Membership` via `memberships`
- has many `Session` via `sessions`
- has many `PasswordHistory` via `passwordHistory`

## Organization

| Field | Type |
|---|---|
| `id` | String (id) |
| `name` | String |
| `slug` | String (unique) |
| `logoUrl` | String (nullable) |
| `plan` | OrganizationPlan |
| `status` | OrganizationStatus |
| `metadata` | Json (nullable) |
| `deletedAt` | DateTime (nullable) |
| `createdAt` | DateTime |
| `updatedAt` | DateTime |

**Relations**

- has many `Membership` via `memberships`

## Membership

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `organizationId` | String |
| `role` | MembershipRole |
| `status` | MembershipStatus |
| `invitedBy` | String (nullable) |
| `invitedAt` | DateTime (nullable) |
| `joinedAt` | DateTime (nullable) |
| `createdAt` | DateTime |
| `updatedAt` | DateTime |

**Relations**

- belongs to `User` via `user`
- belongs to `Organization` via `organization`

**Composite unique constraints**

- (userId, organizationId)

## Session

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `refreshTokenHash` | String (unique) |
| `deviceFingerprint` | String (nullable) |
| `ipAddress` | String (nullable) |
| `userAgent` | String (nullable) |
| `lastActiveAt` | DateTime |
| `expiresAt` | DateTime |
| `revokedAt` | DateTime (nullable) |
| `revokedReason` | String (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`

## PasswordHistory

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `passwordHash` | String |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`
