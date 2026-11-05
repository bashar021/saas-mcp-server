# Internal MCP workspace setup

## Goal

Guide company operators through preparing the internal workspace for MCP use: confirm workspace identity, add approved team members, register a backend, and publish a tool.

## Current backend flow

The onboarding state is workspace-scoped, versioned, and ordered. The available steps are:

1. `organization` — set the workspace name and slug.
2. `team` — add at least one teammate or skip this step.
3. `tool` — create an MCP tool.
4. `backend` — connect an active upstream service.

The API verifies each step against persisted membership, tool, and backend records. A step cannot grant permissions or bypass tool and backend validation.

## Internal-use boundaries

- Workspace setup is an administrator task for the company's installation.
- Team access is governed by membership roles and MFA.
- Tool publication remains an explicit authorized operation.
- Completion state is informational; it does not change runtime permissions.
