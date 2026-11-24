# Deployment & Operator Tooling (`deploy/`)

This directory contains container build definitions, runtime sidecars, host provisioning scripts, live verification probes, and historical beta helpers.

For full setup, architecture, and security details, see:
- [`docs/DETAILS.md`](../docs/DETAILS.md) — Setup, storage, sandboxes, desktop viewing, and runtime details
- [`deploy/SANDBOX-BOUNDARIES.md`](SANDBOX-BOUNDARIES.md) — Portable owner root, egress isolation, fail-closed lifecycle, and storage limits

---

## Active Tooling

### Container Images & Egress Guard
- [`sandbox.Dockerfile`](sandbox.Dockerfile) — Multi-distro (`ubuntu`, `debian`, `fedora`) owner sandbox image with Xvfb, XFCE, noVNC/websockify, `cua-driver`, `cloudflared`, and Playwright Chromium. Built with `docker compose --profile build build sandbox-image`.
- [`egress-guard.Dockerfile`](egress-guard.Dockerfile) — Trusted, mount-free `NET_ADMIN` sidecar image running `egress-guard.py`. Built with `docker compose --profile build build egress-image`.
- [`egress-guard.py`](egress-guard.py) — Installs `nftables` (`table inet kamakura_egress`) egress/ingress rules inside each owner container's shared network namespace.
- [`test-egress-guard.py`](test-egress-guard.py) — Standalone Python `unittest` suite for `egress-guard.py` policy generation.

### Core Updates & Optional Services
- [`update.py`](update.py) — Linux Docker Compose core-only updater invoked by [`../update.sh`](../update.sh) (immutable image ID swap, readiness/storage-contract checks, `.update-state/` rollback journal). See [`docs/UPDATES.md`](../docs/UPDATES.md).
- [`searxng/settings.yml`](searxng/settings.yml) — Private SearXNG configuration mounted by the `search` Compose profile (`docker compose --profile search up -d`). See [`docs/web-search.md`](../docs/web-search.md).

### Linux Hard Workspace Storage
- [`provision-sandbox-volumes.py`](provision-sandbox-volumes.py) — Root-only Linux host script to create, format (new images only), and mount fixed-size `ext4` loopback images at `SANDBOX_ROOT/<owner_id>` before starting core (re-run after reboot). Not used on Docker Desktop/OrbStack or when `SANDBOX_ALLOW_SOFT_QUOTA=true`.

### Operator Guides & Examples
- [`SANDBOX-BOUNDARIES.md`](SANDBOX-BOUNDARIES.md) — Portable owner root and egress boundary specification.
- [`WHATSAPP-INTEGRATION.md`](WHATSAPP-INTEGRATION.md) — Private named-volume provisioning, interactive pairing, and group/security rules for optional WhatsApp support.
- [`nginx-novnc.example.conf`](nginx-novnc.example.conf) — Example token-safe TLS/WebSocket nginx reverse proxy configuration for the noVNC desktop gateway (`47831`).

### Verification & Live Probes
- [`live-portable-egress.mjs`](live-portable-egress.mjs) — Disposable Linux Docker Engine probe verifying owner UID 0, `egress-guard.py` nftables isolation, and lifecycle recovery (not a Docker Desktop proof).
- [`live-cua-recovery.mjs`](live-cua-recovery.mjs) — Live owner-box probe validating 5-minute Cua Driver idle session expiry and transparent recovery.
- [`test-root-desktop.mjs`](test-root-desktop.mjs) — Disposable offline Linux GUI fixture verifying XFCE-autostarted `xterm` runs as bounded UID 0 with `NoNewPrivs=1`.
- [`PORTABLE-EGRESS-FOLLOWUP.md`](PORTABLE-EGRESS-FOLLOWUP.md) & [`portable-egress-live-evidence.json`](portable-egress-live-evidence.json) — Follow-up report and structured Linux Engine live-probe evidence.

---

## Legacy / Beta Remapped-Daemon Helpers

> [!WARNING]
> The files below are historical, installation-specific operator tools for the earlier two-daemon (`userns-remap`) beta setup. `SANDBOX_NETWORK` and `SANDBOX_USERNS_ROOT` have been removed from active Compose/config. **Do not invoke these scripts for standard portable deployments.**

- [`start-remapped-daemon.sh`](start-remapped-daemon.sh) — Starts the dedicated `userns-remap` `dockerd` (`kroot0` bridge, `/var/run/kamakura-root-docker.sock`).
- [`load-remapped-image.sh`](load-remapped-image.sh) — Saves `sandbox-image` from the primary daemon and loads it into the remapped daemon.
- [`remapped-network.sh`](remapped-network.sh) / [`remapped-network.py`](remapped-network.py) — Root-only `iptables`/`ip6tables` bridge policy and startup barrier for the remapped daemon.
- [`test-network.py`](test-network.py) — Standalone Python `unittest` suite for `remapped-network.py` rules and firewall state handling.
- [`remapped-storage.py`](remapped-storage.py) — Operator-only XFS loopback provisioning and boot-time validation for the remapped daemon's `data-root`.
- [`reattach-remapped-work.sh`](reattach-remapped-work.sh) — Beta wrapper invoking `provision-sandbox-volumes.py` for `/var/lib/kamakura-work` with `201000:201000` ownership.
- [`migrate-remapped-work.py`](migrate-remapped-work.py) — Offline one-time copy helper migrating `/home/kit/kamakura/sandboxes` to `/var/lib/kamakura-work` with a `+200000` UID/GID offset.
- [`resume-local-test.sh`](resume-local-test.sh) — Installation-specific beta boot hook chaining `remapped-network.sh`, `remapped-storage.py`, `reattach-remapped-work.sh`, `start-remapped-daemon.sh`, and `docker compose up -d --no-build core`.
- [`clone-core-config.py`](clone-core-config.py) — Helper stripping Docker-generated `Hostname`/`Domainname` when cloning a core container config.
- [`REMAPPED-STORAGE-OPERATIONS.md`](REMAPPED-STORAGE-OPERATIONS.md) — Approval-only operator runbook for migrating the beta remapped daemon's root storage to XFS with project quotas.
