import unittest
from gateway_watchdog import Watchdog, EXIT_AFTER


class WatchdogTests(unittest.TestCase):
    def test_never_healthy_never_exits(self):
        w = Watchdog()
        for t in range(0, 3600, 30):
            self.assertEqual(w.step(False, t), (None, 0))

    def test_brief_drop_recovers_with_outage(self):
        w = Watchdog()
        self.assertEqual(w.step(True, 0), (None, 0))
        self.assertEqual(w.step(False, 30), ("down", 0))
        self.assertEqual(w.step(False, 60), (None, 0))
        self.assertEqual(w.step(True, 120), ("up", 90))
        self.assertEqual(w.step(True, 150), (None, 0))

    def test_stuck_session_exits_after_limit_once_unhealthy(self):
        w = Watchdog()
        w.step(True, 0)
        self.assertEqual(w.step(False, 30), ("down", 0))
        self.assertEqual(w.step(False, 30 + EXIT_AFTER - 1), (None, 0))
        self.assertEqual(w.step(False, 30 + EXIT_AFTER), ("exit", EXIT_AFTER))


if __name__ == "__main__":
    unittest.main()
