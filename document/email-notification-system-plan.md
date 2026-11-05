# Transactional email delivery

## Current scope

Email is used for company account verification, password resets, magic links, and workspace invitations. Messages are queued through the durable job/outbox infrastructure and the sensitive payload is encrypted at rest.

## Configuration

Set `EMAIL_ENABLED=true`, `EMAIL_SMTP_URL`, and `EMAIL_PAYLOAD_ENCRYPTION_KEY` in the deployment secret store. SMTP delivery in production must use TLS. A previous encryption key may be configured during rotation so queued messages remain readable.

## Safeguards

- Keep templates limited to the supported account workflows.
- Validate recipient, payload shape, and field lengths before delivery.
- Do not log one-time tokens or decrypted message payloads.
- Retain retry and failure state in the durable job system; do not let a mail outage block unrelated API requests.
