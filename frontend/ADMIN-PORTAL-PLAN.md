# Platform Administrator Console — product brief and delivery map

## Product purpose

This repository is building a multi-tenant SaaS platform for organizations to register remote backend services, publish/manage MCP tools, manage organization members and API credentials, and consume the product under plan entitlements, quotas, and billing. The administrator console is the internal control plane for the service operator. It is separate from the later customer/client portal.

## Administrator jobs to be done

1. Understand service health, tenant growth, adoption, billing exposure, and active risks at a glance.
2. Find an organization quickly and understand its plan, lifecycle status, members, tools, backends, and open privacy work.
3. Resolve account and service incidents using auditable, tenant-scoped controls.
4. Operate the product catalogue, plans, quotas, billing state, integrations, and platform services without reaching into the database.
5. Investigate administrator actions and security/compliance events with actor, target, time, reason, and outcome.
6. Protect high-impact controls with least privilege, MFA, explicit confirmation, a reason/ticket, and audit evidence.

## Product-manager recommendation

| Priority | Admin area / tab | Visibility administrators need | Controls administrators need | Current implementation evidence |
|---|---|---|---|---|
| P0 | Overview | Tenant/user lifecycle counts, active plans, service readiness, warning states, recent privileged activity | Refresh, open the affected record/queue | Live: platform overview and public readiness endpoints. Revenue, trends, alerts, and recent-event aggregation need platform APIs. |
| P0 | Organizations | Searchable tenant directory; plan/status/created date; memberships, tools, active backends; privacy work | Suspend/reactivate, plan override, annotate support case, export, view tenant history | Live: bounded cross-tenant search and read-only detail. Lifecycle controls exist only on tenant-authorized routes and are not safe cross-tenant admin controls. |
| P0 | Privacy queue | Requests by due date/status/type/tenant, identity verification and resolution history | Assign, transition, extend with reason, fulfill/reject with resolution notes | Live: requests and guarded status updates within one selected organization. No global platform queue/assignment API. |
| P0 | Audit & activity | Search/filter by actor, action, target, time, outcome; export and retention state | Export immutable audit evidence | Live: current administrator's latest 100 platform actions. Filtering, date ranges, global actor scope and export need APIs. |
| P1 | Product catalogue | Plans, prices, currencies, intervals, trials, features/entitlements and effective dates | Version/activate/deprecate plans and prices, promotions | Live: public active catalogue is read-only. Admin write API is not exposed by the current backend. |
| P1 | Usage & quotas | Per-tenant usage vs limit, trends, throttles, heavy users, quota failures | Temporary audited limit override, reset/reconcile usage | Current quota endpoint is tenant-scoped; no cross-tenant admin usage/override endpoint. |
| P1 | Billing & revenue | MRR/ARR, active/trial/past-due/cancelled subscriptions, invoices, failed payments, refunds, disputes | Apply credit, correct plan, retry/cancel/refund with reason | Billing operations are customer-tenant scoped; no platform admin billing API. Stripe credentials are optional and billing may be disabled. |
| P1 | MCP services | Backend registration/health, tool counts, versions, publish/disable state, execution failures/latency | Disable unsafe service/tool, inspect versions/policies, replay or diagnose execution | Backend/tool APIs are tenant-scoped. There is no safe platform operator route or aggregate health view. |
| P1 | Integrations & jobs | Webhook delivery success/retries, queue depth/age, failed jobs, mail delivery | Pause/replay endpoint or job; rotate integration credentials | Webhooks are tenant-scoped; queue/email operational admin APIs and global delivery overview are missing. |
| P1 | Security center | Admin MFA/session posture, IP policy, suspicious auth, API-key age/use, incident status, privacy and audit alerts | Revoke sessions/keys, block IP, quarantine asset, start/resolve incident | Session/IP/storage controls are tenant-scoped; no platform-wide security operations API. Keep high-risk access step-up protected. |
| P2 | Support & customer success | Tenant lifecycle/onboarding blockers, ticket links, internal notes, account owner, communications | Add internal notes, assign owner, initiate audited support workflow | No ticketing/support-note or platform onboarding administration API. |
| P2 | Platform settings | Service configuration, feature flags, email/Redis/provider status, maintenance mode, retention | Change guarded settings, feature rollout, maintenance toggles | No platform settings/feature-flag admin API. Secrets must stay in a secret manager and never be rendered in the UI. |
| P2 | Admin access | Named platform operators, role/permission scope, MFA/session review, approvals | Invite/revoke operators, temporary elevation, approval workflow | Current platform authorization is a single boolean flag; no operator directory, role tiers, or JIT workflow API. |

## Navigation and implementation order

1. **Overview** — real platform counts and system readiness; expose gaps in usage/revenue rather than inventing metrics.
2. **Organizations** — complete searchable directory, pagination, details, privacy context.
3. **Privacy queue** — usable per-organization workbench using current endpoints; disclose the lack of a global queue.
4. **Product catalogue** — real read-only catalogue and entitlements.
5. **Audit & activity** — real actor-scoped audit feed with honest scope and filters available from current fields.
6. **Operations** — database/Redis readiness and connection pool visibility from `/health/ready`.
7. Add clearly labeled capability areas for **Usage**, **Billing**, **MCP services**, **Integrations**, **Security**, **Support**, **Platform settings**, and **Admin access** until platform-scoped API contracts exist.

## Safety and UX standards

- A platform admin may have broad business authority, but UI visibility is not authorization. The backend must enforce every cross-tenant action, record actor/target/reason/outcome, and require step-up confirmation for destructive or sensitive operations.
- Prefer specific capabilities and time-bounded elevation for high-risk tasks; keep routine investigation read-only.
- Every list needs search, sort, pagination, useful empty/loading/error states, and a direct path to details.
- Every action reports its result and provides an audit trail. Never imply a disabled or missing endpoint performed an action.
- Never display passwords, refresh tokens, webhook secrets, payment credentials, or raw MFA secrets outside their one-time setup flow.

## Industry references consulted (31 October 2026)

- Stripe customer profiles group subscriptions, payment methods, invoices, payment history, and recent activity in one customer view: https://support.stripe.com/questions/manage-a-customer-s-information-and-payments?locale=en-GB
- Stripe Dashboard search spans key business records such as customers, invoices, payouts, products, and connected accounts: https://docs.stripe.com/dashboard/search
- AWS Billing dashboards prioritize cost summary, trends, breakdowns, forecast/monitoring, and recommended actions: https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/view-billing-dashboard.html
- GitHub enterprise audit search supports event categories such as membership, team, billing, hooks, and security, and recommends SIEM streaming for richer analysis: https://docs.github.com/en/enterprise-cloud%40latest/admin/monitoring-activity-in-your-enterprise/reviewing-audit-logs-for-your-enterprise/searching-the-audit-log-for-your-enterprise
- NCSC secure service administration recommends least privilege, time-bounded elevation, detailed audited admin activity, and approval for high-impact access: https://www.ncsc.gov.uk/collection/cloud/the-cloud-security-principles/principle-12-secure-service-administration and https://www.ncsc.gov.uk/collection/secure-system-administration/use-privileged-access-management

## Delivery status

The first frontend delivery now includes Overview, Organizations, a per-organization Privacy queue, read-only Product catalogue, Audit & activity, and System health. All other areas appear in the administrator navigation with their intended visibility and controls, clearly marked as requiring a platform API. The implementation uses only existing, correctly scoped APIs; it does not expose tenant-scoped endpoints as cross-tenant controls. Further slices can wire controls after dedicated platform-admin contracts and audit coverage are added.
