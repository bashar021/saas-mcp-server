# Backend security incident runbook

This runbook covers initial response for a suspected compromise or security defect in the backend. It is operational guidance, not a legal notification decision. The incident commander and counsel determine external reporting duties and timelines.

## 1. Open and contain

1. Open an incident record with a unique incident ID, UTC start time, reporter, affected environment, known symptoms, and an incident commander. Restrict the record to responders.
2. Preserve relevant application, database/pgAudit, CI, registry, cloud, and identity-provider logs before rotation. Record each evidence source, export time, and custodian. Do not copy secrets or unnecessary personal data into tickets.
3. Contain the affected path using the narrowest reversible control: disable the compromised credential, revoke sessions/API keys, block a verified malicious source, disable the affected integration, or remove the affected instance from service. Avoid broad tenant lockouts unless necessary to stop active harm.
4. If production DB credentials or database roles may be compromised, follow [production DB role provisioning](production-db-role-provisioning-runbook.md) and the break-glass procedure in `README.md`. Record approver and incident ID; deactivate temporary access immediately after use.

## 2. Scope and eradicate

1. Identify affected services, tenants, identities, data classes, time window, and likely initial access. Separate confirmed facts from hypotheses.
2. Rotate affected credentials and signing/encryption keys using the owning secret-store process. Revoke old credentials only after verifying replacement health where safe. Keep a timestamped rotation record; never place secret values in the incident record.
3. Patch or disable the vulnerable code/configuration, review related access and audit records, and search for persistence or repeated access. Preserve the vulnerable image/artifact digest for evidence.
4. Do not run a cross-tenant export or deletion during containment without an approved scope, legal-hold review, and a recorded operator/approver.

## 3. Recover and communicate

1. Deploy a reviewed immutable artifact and verify `/health/live`, `/health/ready`, database role posture, authentication, tenant isolation, and the affected operation. Use the deployment rollback procedure if the health gate fails; do not roll back the database independently.
2. Monitor errors, denied requests, credential use, and relevant audit events through the recovery window. Document the monitoring owner and end time.
3. Counsel and the designated privacy owner decide whether customers, regulators, law enforcement, or other parties must be notified, which facts can be shared, and by when. Do not infer a statutory deadline from this runbook.
4. Close only after containment, recovery, evidence custody, customer-impact assessment, follow-up owners, and due dates are documented. Schedule a blameless review and update controls/runbooks.

## Required incident record

- Incident ID, commander, approver, severity, UTC timeline, affected environment and tenant scope.
- Confirmed impact and uncertainties, data categories, access path, and containment actions.
- Evidence sources, exports/hashes where available, timestamps, and custodians.
- Credentials/keys rotated by identifier (never value), revoked sessions, and changed artifact/configuration references.
- Privacy/legal decision owner, notification decision and rationale, without recording privileged legal advice in a general ticket.
- Recovery checks, monitoring period, follow-up actions, owners, and closure approval.

## Known control gaps

The application does not yet provide automated incident orchestration, global IP block administration, centralized immutable evidence storage, automated signing-key rotation, or a legal notification workflow. Track these with Stage 8 and its dependency chunks in [implementation status](implementation-status.html); do not treat this document as proof those controls are operational.
