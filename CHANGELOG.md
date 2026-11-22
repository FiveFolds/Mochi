# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (pre-1.0).

## [Unreleased]

## [0.1.0] - 2026-11-22

### Added

- First public open-source packaging, CI workflow, contributor/security documentation, and issue/PR templates.
- Three-panel web UI with workspace browser and session management.
- First-run onboarding setup wizard.
- Token and session-cookie authentication for the web dashboard.
- Provider model listing endpoint (`/api/providers/models`) and configuration schema reporting.
- Sandbox and portable egress-guard deployment documentation (`deploy/SANDBOX-BOUNDARIES.md`, `docs/DETAILS.md`).

### Changed

- Configuration and provider views report the effective value with its source (`override`, `env` or
  `default`) instead of the schema template. A model is no longer shown as configured when only the
  default happens to exist.
- The raw config editor edits the override file only; saving it no longer pins environment-provided
  values into `config.json`.
- Dashboard motion uses the Web Animations API. Lenis (MIT) remains for smooth scrolling.

### Removed

- GSAP and its vendored bundle. Its license is not open source and cannot be redistributed as part of an
  AGPL-3.0 work.

### Fixed

- Discord and WhatsApp group addressing, owner computer-tool routing, and the owner-profile reflection
  test no longer assume the retired `Nino` bot name or fixed October 2026 dates.
- The web e2e suite no longer asserts a developer machine's branch, free port or cherry-pick log.
