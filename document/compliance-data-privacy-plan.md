# Company data protection and privacy

## Purpose

Protect company and user data processed by MCP tools, upstream backends, logs, and stored records. Apply the company's applicable retention, access, incident, and privacy policies to the service.

## Data handling

- Classify data before exposing it through a tool and use the privacy rules to redact or block sensitive fields.
- Minimize data sent to upstream services and avoid logging credentials, tokens, or full sensitive payloads.
- Scope privacy settings and requests to the authenticated workspace and audit changes.
- Retain only operational data needed for the documented company purpose; define deletion and backup expiry behavior.
- Restrict production data access to authorized staff and use MFA for administrative actions.

## Operational controls

1. Maintain an inventory of data categories, purpose, storage, access, and retention owner.
2. Review tool schemas and transformations before publication and after upstream changes.
3. Route privacy requests to the responsible company team and record completion evidence.
4. Investigate suspected exposure promptly; preserve relevant audit and security records.
5. Review access, dependencies, and retention settings on a regular schedule.

Applicable legal and regulatory obligations depend on company policy and deployment context; confirm them with the responsible internal team.
