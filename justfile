fmt:
    nix fmt
    nix develop -c bun x vp fmt

check:
    nix flake check --all-systems
    nix develop -c bun run check

# Secrets in the working tree.
scan:
    nix develop -c gitleaks detect --source . --no-git --redact
