# Network access policy

## Purpose

Apply network restrictions to company authentication and internal service access where the deployment requires them.

## Controls

- Configure trusted proxy hops explicitly before using forwarded client IP headers.
- Support workspace allowlists for protected login or tool operations where appropriate.
- Normalize and validate IPv4, IPv6, and CIDR input; reject malformed or ambiguous entries.
- Keep emergency deny rules narrow, time-bounded, and auditable.
- Do not treat IP allowlisting as a replacement for identity, MFA, role permissions, or TLS.
- Keep provider and company office ranges in configuration, not source code.

## Operations

Audit policy changes, expose clear denial reasons without disclosing network inventories, monitor rejected requests, and provide a documented recovery path for accidental lockout.
