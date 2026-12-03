# Helium compatibility probe

This is an isolated test, **not** the Render image and not an antiX guest. It
checks the official pinned amd64 portable build on Debian Bookworm under a
Docker container with 512 MiB, 0.1 CPU and `no-new-privileges`. It renders a
local page without disabling Chromium's sandbox. It does not access user data.
The sandbox, networking, display server and startup conditions can differ from
Render, so success here is necessary evidence, not proof of live compatibility
or improved performance. The 0.22.5.1 Debian package could not be installed on Bookworm: it requires newer t64 libraries. The portable build is pinned for reproducibility and must be
updated to receive browser security fixes; the release checksum prevents an
unexpected binary from being silently substituted.

Run on a Docker-capable amd64 host:

```
docker build -f tests/helium-probe/Dockerfile -t helium-probe tests/helium-probe
docker run --rm --security-opt no-new-privileges --memory=512m --cpus=0.1 helium-probe
```

## Observed result

The 0.22.5.1 `.deb` could not be installed on the current Debian Bookworm
base because it requires newer t64 packages. The official portable build
reported its version on Bookworm but its headless launch failed with
`No usable sandbox` in a Docker `no-new-privileges` test (GitHub Actions
run 47006488932). This is not a test inside the actual Render instance,
whose kernel/security policies may differ. No `--no-sandbox` workaround is
enabled; the existing Firefox image and saved profiles are unchanged.
The probe job runs only on manual workflow dispatch so this exploratory
compatibility check does not block unrelated pull-request checks.
