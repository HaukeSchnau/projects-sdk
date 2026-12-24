# A release behind a pre-deploy task with `failureMode = "defer"`, promoted through the webhook the
# way CI does: POST /deploy answers at once, then /status reports the outcome. A crash fails the
# update and records failed.json, exit 75 defers it, a timeout fails it, and exit 0 activates it.
# The task runs through the real update unit and systemd-run, so this also proves the task's own
# exit code reaches the update script.
{
  pkgs,
  self,
}:
let
  token = "test-token";
  webhookPort = 18100;
  servicePort = 18080;
  descriptor = self.lib.projectDefinition {
    modules = [
      {
        project = {
          name = "demo";
          release = {
            backend = "service";
            health.paths = [ "/" ];
            preDeployTasks.wait-for-idle = {
              failureMode = "defer";
              timeoutSec = 3;
              deferDeadlineSec = 86400;
            };
          };
        };
      }
    ];
  };
  # Serves its health path, and as the task exits with the code in /run/pre-deploy-outcome, or
  # outlives its timeout for "hang".
  release =
    name:
    pkgs.runCommand name { } ''
      mkdir -p $out/bin $out/share/project $out/www
      cp ${pkgs.writeText "descriptor.json" (builtins.toJSON descriptor)} $out/share/project/descriptor.json
      cat > $out/bin/project-release-runtime <<'SH'
      #!${pkgs.runtimeShell}
      if [ "$#" -eq 0 ]; then
        exec ${pkgs.python3}/bin/python3 -m http.server ${toString servicePort} --bind 127.0.0.1 --directory ${placeholder "out"}/www
      fi
      outcome="$(${pkgs.coreutils}/bin/cat /run/pre-deploy-outcome)"
      echo "wait-for-idle: $outcome"
      ${pkgs.coreutils}/bin/sleep 1
      if [ "$outcome" = hang ]; then
        exec ${pkgs.coreutils}/bin/sleep 600
      fi
      exit "$outcome"
      SH
      chmod +x $out/bin/project-release-runtime
    '';
  artifact = release "demo-release";
  nextArtifact = release "demo-release-next";
in
pkgs.testers.runNixOSTest {
  name = "release-host-pre-deploy";

  nodes.machine = {
    imports = [
      ../../../checks/fleet-host.nix
      self.nixosModules.appDeployments
    ];
    virtualisation.memorySize = 1536;
    virtualisation.additionalPaths = [
      artifact
      nextArtifact
    ];
    environment.systemPackages = [ pkgs.curl ];
    environment.etc."app-deployments-webhook-token".text = token;
    fleet.enable = true;
    fleet.services.appDeployments = {
      enable = true;
      apps.demo =
        self.lib.projectDescriptor.releaseApp {
          inherit descriptor;
          policy = {
            instanceId = "demo:release:test:default";
            source = {
              url = "git+https://git.example.net/example/demo.git";
              branch = "main";
            };
            port = servicePort;
            delivery = {
              mode = "cache";
              cacheStore = "http://127.0.0.1:1/nix";
            };
          };
        }
        # Only the webhook starts updates, so each step sees one run.
        // {
          autoUpdate.enable = false;
        };
    };
    fleet.appDeployments.webhook = {
      host = "127.0.0.1";
      port = webhookPort;
      tokenSecretName = "/etc/app-deployments-webhook-token";
    };
  };

  testScript = ''
    import json, shlex, time

    state = "/var/lib/app-deployments/demo"

    def call(method, path, body=None):
        command = f"curl -sS -X {method} -H 'Authorization: Bearer ${token}' -w '\\n%{{http_code}}'"
        if body is not None:
            command += " -H 'Content-Type: application/json' --data " + shlex.quote(json.dumps(body))
        text, code = machine.succeed(f"{command} http://127.0.0.1:${toString webhookPort}{path}").rsplit("\n", 1)
        return int(code), json.loads(text)

    def deploy(outcome, revision="aaaaaaa", artifact="${artifact}"):
        machine.succeed(f"echo {outcome} > /run/pre-deploy-outcome")
        code, body = call("POST", "/deploy/demo", {"revision": revision, "storePath": artifact, "source": "test"})
        assert (code, body) == (202, {"accepted": True, "app": "demo", "revision": revision, "storePath": artifact}), (code, body)
        assert call("GET", "/status/demo")[1]["updating"], "the update runs after the answer"
        deadline = time.monotonic() + 120
        while True:
            status = call("GET", "/status/demo")[1]
            if not status["updating"]:
                return status
            assert time.monotonic() < deadline, status
            time.sleep(0.5)

    machine.wait_for_unit("app-deployments-webhook.service")
    machine.wait_for_open_port(${toString webhookPort})

    with subtest("a crashing defer task fails the update instead of deferring it"):
        status = deploy(1)
        assert status["deferred"] is None and status["revision"] is None, status
        assert status["pending"] == "aaaaaaa", status
        assert status["lastFailure"]["revision"] == "aaaaaaa" and status["lastFailure"]["exitCode"] == 1, status
        machine.fail(f"test -e {state}/deferred.json")
        failed = json.loads(machine.succeed(f"cat {state}/failed.json"))
        assert failed["schemaVersion"] == 1 and failed["revision"] == "aaaaaaa" and failed["exitCode"] == 1, failed
        machine.succeed(f"test \"$(stat -c %a {state}/failed.json)\" = 644")
        machine.succeed("journalctl -u app-deployment-demo-update.service | grep -F 'pre-deploy task wait-for-idle failed with exit code 1'")

    with subtest("exit 75 defers the release"):
        status = deploy(75)
        assert status["lastFailure"] is None and status["revision"] is None, status
        assert status["deferred"]["task"] == "wait-for-idle" and "wait-for-idle: 75" in status["deferred"]["output"], status
        machine.succeed(f"test -s {state}/deferred.json")
        machine.fail(f"test -e {state}/failed.json")

    with subtest("a defer task that outlives its timeout fails the update"):
        status = deploy("hang")
        assert status["deferred"] is None and status["revision"] is None, status
        assert status["lastFailure"]["exitCode"] == 1, status
        machine.fail(f"test -e {state}/deferred.json")
        # systemd-run reports a unit that hit TimeoutStartSec= as 1, the crash's code.
        failures = machine.succeed("journalctl -u app-deployment-demo-update.service | grep -cF 'pre-deploy task wait-for-idle failed with exit code 1'")
        assert failures.strip() == "2", failures

    with subtest("exit 0 activates the release and clears the failure"):
        status = deploy(0)
        assert status["revision"] == "aaaaaaa" and status["pending"] is None, status
        assert status["lastFailure"] is None and status["deferred"] is None, status
        machine.fail(f"test -e {state}/failed.json")
        machine.succeed("curl -fsS http://127.0.0.1:${toString servicePort}/")

    with subtest("a service that doesn't stop keeps its release current, so the next update activates the new one"):
        refusal = "/run/systemd/system/app-deployment-demo.service.d/refuse.conf"
        machine.succeed(f"mkdir -p $(dirname {refusal}); printf '[Unit]\\nRefuseManualStop=yes\\n' > {refusal}; systemctl daemon-reload")
        status = deploy(0, "bbbbbbb", "${nextArtifact}")
        assert status["lastFailure"]["revision"] == "bbbbbbb", status
        assert (status["revision"], status["pending"]) == ("aaaaaaa", "bbbbbbb"), status
        machine.succeed(f"rm {refusal}; systemctl daemon-reload")
        status = deploy(0, "bbbbbbb", "${nextArtifact}")
        assert status["revision"] == "bbbbbbb" and status["lastFailure"] is None, status
  '';
}
