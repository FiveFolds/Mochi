# Security Policy

## Supported versions

This repository is pre-1.0. Only the `main` branch is supported; there are no backports to older commits or branches.

## Reporting a vulnerability

Report security issues **privately** using the "Report a security issue" / private security advisory feature on the forge at <https://git.operator.dev/operator/Mochi>.

- Do **not** open a public issue or pull request for a security bug.
- Do **not** paste real API keys, bot tokens, owner IDs, chat IDs, phone numbers, or `DATA_DIR` contents in your report.

Please include:

- The affected commit SHA.
- Your relevant configuration shape with all secrets and personal IDs redacted.
- A minimal reproduction.
- The security impact.

## Response expectations

Reports are handled on a best-effort basis with no bug bounty program:

- **Acknowledgement target:** 72 hours.
- **Triage target:** 7 days.

## Scope

### In scope

- Web UI authentication, token, or pairing bypasses.
- Cross-thread or cross-profile data access.
- Sandbox escape or egress-guard bypasses.
- Path traversal in the workspace browser or file tools.
- SSRF via provider base URLs or web fetch tooling.
- Secret leakage in logs, API responses, or error pages.
- Prompt injection that crosses the owner authorization gate.

### Out of scope

- Model output quality or hallucinations.
- Prompt jailbreaks that remain confined inside the model's own turn without crossing an authorization or tool boundary.
- Issues that require an already-root host or a tampered `DATA_DIR`.
- Missing rate limits on a loopback-only debug port.

## Operator hardening guidance

- Bind local HTTP/web surfaces to loopback (`127.0.0.1`) and terminate TLS in a reverse proxy in front of them if accessed remotely.
- Keep `DEBUG_WEBCHAT_TUNNEL=0` unless you intentionally want a public tunnel and understand the exposure.
- Rotate provider keys and bot tokens periodically and immediately if ever exposed.
- Keep `data/` (`DATA_DIR`) private at mode `0700` and database/env files restricted.
- Run owner sandboxes with the trusted egress guard enabled (`egress-image` / `SANDBOX_EGRESS_IMAGE`) and set `SANDBOX_DENIED_IPS` for any host/LAN public addresses.
