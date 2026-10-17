"""Decides when a Discord session that stopped delivering should be restarted. No I/O, no Discord import."""

DOWN_AFTER = 150  # seconds without any gateway frame; heartbeat ACKs alone arrive about every 41 s
EXIT_AFTER = 180  # seconds unhealthy before the sidecar exits so core restarts it cleanly


class Watchdog:
    def __init__(self):
        self.ever_healthy = False
        self.down_since = None

    def step(self, healthy, now):
        """Return ('up', outage_s), ('down', 0), ('exit', outage_s) or (None, 0)."""
        if healthy:
            self.ever_healthy = True
            if self.down_since is not None:
                outage = now - self.down_since
                self.down_since = None
                return ("up", int(outage))
            return (None, 0)
        # Never connected in this process: a bad token or no network, not a stuck session. No restart loop.
        if not self.ever_healthy:
            return (None, 0)
        if self.down_since is None:
            self.down_since = now
            return ("down", 0)
        if now - self.down_since >= EXIT_AFTER:
            return ("exit", int(now - self.down_since))
        return (None, 0)
