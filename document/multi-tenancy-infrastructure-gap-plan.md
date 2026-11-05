# Workspace isolation implementation status

Workspace isolation protects company data and configuration across authenticated work contexts. The organization ID is carried by the signed principal, membership, and transaction-local PostgreSQL row-level security context.

Current implementation details and security requirements are maintained in [workspace-isolation-plan.md](workspace-isolation-plan.md), [data-isolation-architecture-plan.md](data-isolation-architecture-plan.md), [tenant-context-resolution-plan.md](tenant-context-resolution-plan.md), and [rls-automated-query-scoping-plan.md](rls-automated-query-scoping-plan.md).

Before production, review every workspace-owned query and background job context, verify missing-context paths fail closed, and run cross-workspace isolation checks against PostgreSQL.
