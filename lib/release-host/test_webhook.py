import http.client
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

STATE = Path(tempfile.mkdtemp())
TOKEN = STATE / "token"
TOKEN.write_text("secret\n")
APPS = {
    "shop": {
        "bindingPolicyFile": "",
        "compatibilityFile": str(STATE / "shop" / "compatibility.json"),
        "deliveryMode": "cache",
        "requestedReleaseFile": str(STATE / "shop" / "requested-release.json"),
        "requestedRevisionFile": str(STATE / "shop" / "requested-revision"),
        "updateUnit": "",
        # The update logs the revision it found to STATE/runs, waits while STATE/gate exists, records
        # the request and fails while STATE/fail exists.
        "updateCommand": [
            sys.executable, "-c",
            "import json, os, shutil, sys, time\n"
            "request, updated, fail, gate, runs = sys.argv[1:]\n"
            "with open(runs, 'a') as log: log.write(json.load(open(request))['revision'] + '\\n')\n"
            "while os.path.exists(gate): time.sleep(0.01)\n"
            "shutil.copy(request, updated)\n"
            "sys.exit(1 if os.path.exists(fail) else 0)\n",
            str(STATE / "shop" / "requested-release.json"), str(STATE / "updated.json"), str(STATE / "fail"),
            str(STATE / "gate"), str(STATE / "runs"),
        ],
        # An update runs while STATE/running exists; each probe counts down one of its lines.
        "updateRunningCommand": [
            sys.executable, "-c",
            "import sys; from pathlib import Path; p = Path(sys.argv[1]); lines = p.read_text().splitlines() if p.exists() else [];"
            " p.write_text(''.join(l + '\\n' for l in lines[1:])) if lines else None; sys.exit(0 if lines else 1)",
            str(STATE / "running"),
        ],
        "placement": None,
    },
}
(STATE / "apps.json").write_text(json.dumps(APPS))
os.environ.update({
    "APP_DEPLOYMENTS_APPS_FILE": str(STATE / "apps.json"),
    "APP_DEPLOYMENTS_TOKEN_FILE": str(TOKEN),
    "APP_DEPLOYMENTS_SYSTEM": "aarch64-darwin",
})

import webhook  # noqa: E402

STORE_PATH = "/nix/store/" + "a" * 32 + "-shop"


class WebhookTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = webhook.ThreadingHTTPServer(("127.0.0.1", 0), webhook.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        for name in ("updated.json", "fail", "gate", "runs", "running", "shop/compatibility.json", "shop/requested-release.json", "shop/fence", "shop/deferred.json", "shop/failed.json"):
            (STATE / name).unlink(missing_ok=True)

    def tearDown(self):
        (STATE / "gate").unlink(missing_ok=True)
        self.wait_until(lambda: not self.status()["updating"])

    def request(self, method, path, body=None, token="secret"):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1])
        headers = {"Authorization": f"Bearer {token}"}
        connection.request(method, path, body=None if body is None else json.dumps(body), headers=headers)
        response = connection.getresponse()
        return response.status, json.loads(response.read())

    def status(self):
        return self.request("GET", "/status/shop")[1]

    def runs(self):
        return (STATE / "runs").read_text().split() if (STATE / "runs").exists() else []

    def wait_until(self, condition, timeout=10):
        deadline = time.monotonic() + timeout
        while not condition():
            self.assertLess(time.monotonic(), deadline, "timed out")
            time.sleep(0.02)

    def deploy(self, **extra):
        return self.request("POST", "/deploy/shop", {"revision": "abcdef1", "storePath": STORE_PATH, "source": "ci", **extra})

    def test_health_names_the_apps_and_the_host_system(self):
        self.assertEqual(self.request("GET", "/health"), (200, {"ok": True, "apps": ["shop"], "system": "aarch64-darwin"}))

    def test_a_deploy_answers_once_the_release_is_queued_and_the_update_runs_in_the_background(self):
        (STATE / "gate").touch()
        status, body = self.deploy(fence=3)
        self.assertEqual(status, 202)
        self.assertEqual(body, {"accepted": True, "app": "shop", "revision": "abcdef1", "storePath": STORE_PATH})
        self.assertTrue(self.status()["updating"])
        self.wait_until(lambda: self.runs() == ["abcdef1"])
        self.assertTrue(self.status()["updating"])
        self.assertFalse((STATE / "updated.json").exists())
        (STATE / "gate").unlink()
        self.wait_until(lambda: not self.status()["updating"])
        self.assertEqual(json.loads((STATE / "updated.json").read_text()), {
            "schemaVersion": 1, "revision": "abcdef1", "storePath": STORE_PATH, "source": "ci",
        })

    def test_requests_during_a_run_get_exactly_one_more_run_with_the_newest(self):
        (STATE / "gate").touch()
        self.deploy()
        self.wait_until(lambda: self.runs() == ["abcdef1"])
        self.assertEqual(self.deploy(revision="1234567")[0], 202)
        self.assertEqual(self.deploy(revision="7654321")[0], 202)
        (STATE / "gate").unlink()
        self.wait_until(lambda: not self.status()["updating"])
        self.assertEqual(self.runs(), ["abcdef1", "7654321"])

    def test_the_update_waits_for_one_that_is_already_running(self):
        (STATE / "running").write_text("1\n2\n")
        self.assertEqual(self.deploy()[0], 202)
        self.wait_until(lambda: not self.status()["updating"])
        self.assertEqual((STATE / "running").read_text(), "")
        self.assertEqual(self.runs(), ["abcdef1"])

    def test_status_reports_an_update_the_host_runs_itself(self):
        (STATE / "running").write_text("1\n")
        self.assertTrue(self.status()["updating"])
        self.assertFalse(self.status()["updating"])

    def test_a_failed_update_is_reported_by_status_and_the_next_request_runs_again(self):
        (STATE / "fail").touch()
        self.assertEqual(self.deploy()[0], 202)
        self.wait_until(lambda: not self.status()["updating"])
        self.assertIsNone(self.status()["lastFailure"])
        # The update script records its failure; the webhook only reports it.
        failure = {"schemaVersion": 1, "revision": "abcdef1", "exitCode": 1, "at": "2026-12-14T10:00:00Z"}
        (STATE / "shop" / "failed.json").write_text(json.dumps(failure))
        self.assertEqual(self.status()["lastFailure"], {"revision": "abcdef1", "exitCode": 1, "at": "2026-12-14T10:00:00Z"})
        self.assertEqual(self.deploy()[0], 202)
        self.assertIsNone(self.status()["lastFailure"])
        self.wait_until(lambda: not self.status()["updating"])
        self.assertEqual(self.runs(), ["abcdef1", "abcdef1"])

    def test_a_stale_fence_is_refused_before_anything_runs(self):
        self.assertEqual(self.deploy(fence=5)[0], 202)
        self.wait_until(lambda: not self.status()["updating"])
        self.assertEqual(self.deploy(fence=4), (409, {"error": "stale fence", "fence": 5}))
        self.assertFalse(self.status()["updating"])
        self.assertEqual(self.runs(), ["abcdef1"])

    def test_requests_need_the_token_and_a_store_path(self):
        self.assertEqual(self.request("POST", "/deploy/shop", {}, token="wrong")[0], 403)
        self.assertEqual(self.deploy(storePath="/tmp/x")[0], 400)
        self.assertEqual(self.request("POST", "/deploy/shop", {"revision": "abcdef1"})[0], 400)

    def test_status_says_why_the_pending_release_waits(self):
        self.deploy()
        deferred = {"schemaVersion": 1, "revision": "abcdef1", "task": "wait-for-idle", "output": "busy with 1 thread", "since": "2026-11-30T14:02:00Z"}
        (STATE / "shop" / "deferred.json").write_text(json.dumps(deferred))
        status, body = self.request("GET", "/status/shop")
        self.assertEqual(status, 200)
        self.assertEqual(body["pending"], "abcdef1")
        self.assertEqual(
            {key: body["deferred"][key] for key in ("task", "output", "since")},
            {"task": "wait-for-idle", "output": "busy with 1 thread", "since": "2026-11-30T14:02:00Z"},
        )
        # Once another release is pending, the record is about one that no longer waits.
        self.deploy(revision="1234567")
        self.assertIsNone(self.request("GET", "/status/shop")[1]["deferred"])


if __name__ == "__main__":
    unittest.main()
