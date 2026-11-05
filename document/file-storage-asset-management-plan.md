# Workspace file and asset handling

## Purpose

Store files used by internal tools and privacy workflows with strict workspace isolation, bounded resource use, and auditable lifecycle controls.

## Handling requirements

- Store file metadata with the owning workspace, creator, content type, size, checksum, and lifecycle status.
- Keep binary content in an approved private object store or protected volume; do not serve it from an untrusted public path.
- Validate file type from content, cap size, scan uploads, and quarantine suspicious content before use.
- Use short-lived signed access where direct file transfer is required; authorize every create, read, and delete.
- Apply retention and deletion rules, including backup expiry, according to company policy.
- Never log file contents, credentials, or sensitive personal data.

## Verification

Test cross-workspace access denial, malformed uploads, oversized files, quarantine, signed URL expiry, deletion, and storage outage handling. Monitor storage growth, scan failures, and access denials.
