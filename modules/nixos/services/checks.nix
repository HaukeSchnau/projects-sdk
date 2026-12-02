{
  lib,
  pkgs,
  self,
  system,
  ...
}:
let
  mkFleetSystem = import ../../../checks/mk-fleet-system.nix { inherit lib self system; };
  # The key the controller takes, after sops-nix's options and the controller's own.
  keysOf =
    sops: controller:
    let
      config =
        (mkFleetSystem "keys" [
          {
            options.sops = {
              secrets = lib.mkOption {
                type = lib.types.attrsOf lib.types.anything;
                default = { };
              };
              defaultSopsFile = lib.mkOption { type = lib.types.str; };
              age.keyFile = lib.mkOption {
                type = lib.types.nullOr lib.types.str;
                default = null;
              };
              age.sshKeyFile = lib.mkOption {
                type = lib.types.nullOr lib.types.str;
                default = null;
              };
            };
            config = {
              sops = sops // {
                defaultSopsFile = "/etc/secrets.json";
              };
              fleet.services.serviceController = controller // {
                enable = true;
                grantKeyFile = "/etc/grant-key";
              };
            };
          }
        ]).config;
      cfg = config.fleet.services.serviceController;
    in
    {
      inherit (cfg) sshKeyFile ageKeyFile;
      failed = map (a: a.message) (lib.filter (a: !a.assertion) config.assertions);
    };
  expect =
    name: actual: expected:
    lib.assertMsg (
      actual == expected
    ) "${name}: ${builtins.toJSON actual}, expected ${builtins.toJSON expected}";
  ssh = "/etc/ssh/ssh_host_ed25519_key";
  age = "/var/lib/sops/key.txt";
in
{
  service-controller = import ./test.nix { inherit pkgs self; };

  # Which key the controller decrypts and seals with, while evaluating.
  service-controller-keys =
    assert expect "sops-nix's SSH key over its age key"
      (keysOf {
        age.sshKeyFile = ssh;
        age.keyFile = age;
      } { })
      {
        sshKeyFile = ssh;
        ageKeyFile = null;
        failed = [ ];
      };
    assert expect "sops-nix's age key alone" (keysOf { age.keyFile = age; } { }) {
      sshKeyFile = null;
      ageKeyFile = age;
      failed = [ ];
    };
    assert expect "an age key the host sets" (keysOf { age.sshKeyFile = ssh; } { ageKeyFile = age; }) {
      sshKeyFile = null;
      ageKeyFile = age;
      failed = [ ];
    };
    pkgs.runCommand "service-controller-keys" { } "touch $out";

  service-controller-unit =
    pkgs.runCommand "service-controller-unit"
      {
        nativeBuildInputs = [
          pkgs.age
          pkgs.python3
          pkgs.sops
        ];
      }
      ''
        cp ${./controller.py} controller.py
        cp ${./test_controller.py} test_controller.py
        cp -r ${./test-secrets} test-secrets
        python3 -m unittest -v test_controller
        touch $out
      '';
}
