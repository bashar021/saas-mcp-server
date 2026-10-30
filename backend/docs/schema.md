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
- has many `RefreshToken` via `refreshTokens`
- has many `PasswordHistory` via `passwordHistory`
- has many `OAuthAccount` via `oauthAccounts`
- has many `ApiKey` via `apiKeysCreated`
- has many `Invitation` via `invitationsSent`
- has many `MfaDevice` via `mfaDevices`
- has many `RecoveryCode` via `recoveryCodes`
- has many `MfaChallenge` via `mfaChallenges`
- has many `WebauthnChallenge` via `webauthnChallenges`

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
- belongs to `SsoConfiguration` via `ssoConfiguration`
- has many `ApiKey` via `apiKeys`
- has many `Session` via `sessions`
- has many `RefreshToken` via `refreshTokens`
- has many `MfaChallenge` via `mfaChallenges`
- has many `Invitation` via `invitations`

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

## Invitation

| Field | Type |
|---|---|
| `id` | String (id) |
| `email` | String |
| `normalizedEmail` | String |
| `organizationId` | String |
| `role` | MembershipRole |
| `invitedByUserId` | String |
| `tokenHash` | String (unique) |
| `expiresAt` | DateTime |
| `acceptedAt` | DateTime (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `Organization` via `organization`
- belongs to `User` via `invitedBy`

## Session

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `organizationId` | String |
| `refreshTokenHash` | String (unique) |
| `previousRefreshTokenHash` | String (nullable) |
| `deviceFingerprint` | String (nullable) |
| `authMethod` | String |
| `mfaVerified` | Boolean |
| `mfaMethod` | String (nullable) |
| `role` | MembershipRole |
| `orgSlug` | String |
| `familyId` | String |
| `tokenGeneration` | Int |
| `ipAddress` | String (nullable) |
| `lastIp` | String (nullable) |
| `userAgent` | String (nullable) |
| `lastActiveAt` | DateTime |
| `expiresAt` | DateTime |
| `idleExpiresAt` | DateTime |
| `refreshLifetimeMs` | BigInt |
| `idleTimeoutMs` | BigInt |
| `rememberMe` | Boolean |
| `revokedAt` | DateTime (nullable) |
| `revokedReason` | String (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`
- belongs to `Organization` via `organization`
- has many `RefreshToken` via `refreshTokens`

## RefreshToken

| Field | Type |
|---|---|
| `id` | String (id) |
| `tokenHash` | String (unique) |
| `userId` | String |
| `organizationId` | String |
| `sessionId` | String |
| `familyId` | String |
| `generation` | Int |
| `expiresAt` | DateTime |
| `consumedAt` | DateTime (nullable) |
| `revokedAt` | DateTime (nullable) |
| `revokeReason` | String (nullable) |
| `ipAddress` | String (nullable) |
| `userAgent` | String (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`
- belongs to `Organization` via `organization`
- belongs to `Session` via `session`

**Composite unique constraints**

- (familyId, generation)

## PasswordHistory

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `passwordHash` | String |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`

## OAuthAccount

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `provider` | OAuthProvider |
| `providerUserId` | String |
| `profile` | Json |
| `createdAt` | DateTime |
| `updatedAt` | DateTime |

**Relations**

- belongs to `User` via `user`

**Composite unique constraints**

- (provider, providerUserId)

## SsoConfiguration

| Field | Type |
|---|---|
| `id` | String (id) |
| `organizationId` | String (unique) |
| `entityId` | String |
| `ssoUrl` | String |
| `x509Certificate` | String |
| `attributeMapping` | Json |
| `groupRoleMapping` | Json |
| `enabled` | Boolean |
| `createdAt` | DateTime |
| `updatedAt` | DateTime |

**Relations**

- belongs to `Organization` via `organization`

## ApiKey

| Field | Type |
|---|---|
| `id` | String (id) |
| `organizationId` | String |
| `createdByUserId` | String |
| `name` | String |
| `keyHash` | String (unique) |
| `keyPrefix` | String |
| `permissions` | String[] (list) |
| `expiresAt` | DateTime (nullable) |
| `revokedAt` | DateTime (nullable) |
| `lastUsedAt` | DateTime (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `Organization` via `organization`
- belongs to `User` via `createdBy`

## MagicLinkToken

| Field | Type |
|---|---|
| `id` | String (id) |
| `email` | String |
| `tokenHash` | String (unique) |
| `expiresAt` | DateTime |
| `usedAt` | DateTime (nullable) |
| `ipAddress` | String (nullable) |
| `createdAt` | DateTime |

## MfaDevice

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `type` | MfaDeviceType |
| `name` | String |
| `verified` | Boolean |
| `totpSecretEnc` | String (nullable) |
| `credentialId` | String (unique, nullable) |
| `publicKey` | String (nullable) |
| `counter` | Int (nullable) |
| `transports` | String[] (list) |
| `lastUsedAt` | DateTime (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`

## RecoveryCode

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `codeHash` | String |
| `usedAt` | DateTime (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`

## MfaChallenge

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `organizationId` | String (nullable) |
| `tokenHash` | String (unique) |
| `rememberMe` | Boolean |
| `expiresAt` | DateTime |
| `consumedAt` | DateTime (nullable) |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`
- belongs to `Organization` via `organization`

## WebauthnChallenge

| Field | Type |
|---|---|
| `id` | String (id) |
| `userId` | String |
| `challenge` | String |
| `expiresAt` | DateTime |
| `createdAt` | DateTime |

**Relations**

- belongs to `User` via `user`

## Entity Relationship Diagram

```mermaid
erDiagram
User ||--o{ Membership : "MembershipToUser"
Organization ||--o{ Membership : "MembershipToOrganization"
Organization ||--o{ Invitation : "InvitationToOrganization"
User ||--o{ Invitation : "InvitationSender"
User ||--o{ Session : "SessionToUser"
Organization ||--o{ Session : "OrganizationToSession"
User ||--o{ RefreshToken : "RefreshTokenToUser"
Organization ||--o{ RefreshToken : "OrganizationToRefreshToken"
Session ||--o{ RefreshToken : "RefreshTokenToSession"
User ||--o{ PasswordHistory : "PasswordHistoryToUser"
User ||--o{ OAuthAccount : "OAuthAccountToUser"
Organization ||--o| SsoConfiguration : "OrganizationToSsoConfiguration"
Organization ||--o{ ApiKey : "ApiKeyToOrganization"
User ||--o{ ApiKey : "ApiKeyToUser"
User ||--o{ MfaDevice : "MfaDeviceToUser"
User ||--o{ RecoveryCode : "RecoveryCodeToUser"
User ||--o{ MfaChallenge : "MfaChallengeToUser"
Organization o|--o{ MfaChallenge : "MfaChallengeToOrganization"
User ||--o{ WebauthnChallenge : "UserToWebauthnChallenge"
```
