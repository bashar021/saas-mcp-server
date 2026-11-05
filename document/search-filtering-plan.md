# Workspace search

## Current scope

`GET /api/v1/search` searches tools, backend connections, and permitted audit events in the authenticated workspace. The caller's role and API-key grants determine which result types are visible.

Query inputs are validated and bounded. The API supports type filters, sort order, direction, and offset pagination. Results are returned with type facets and a stable ordering.

## Safety and performance

- Apply the authenticated workspace ID to every query.
- Never expose records the caller cannot manage or execute.
- Bound page size and database reads; add indexes only for measured query patterns.
- Keep response fields minimal and avoid returning connection secrets.
