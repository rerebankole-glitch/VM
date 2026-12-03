# Helium compatibility probe

This is an isolated test, **not** the Render image and not an antiX guest. It
checks the official pinned amd64 Debian package on Debian Bookworm under a
Docker container with 512 MiB, 0.1 CPU and `no-new-privileges`. It renders a
local page without disabling Chromium's sandbox. It does not access user data.
The sandbox, networking, display server and startup conditions can differ from
Render, so success here is necessary evidence, not proof of live compatibility
or improved performance. The package is pinned for reproducibility and must be
updated to receive browser security fixes; the release checksum prevents an
unexpected binary from being silently substituted.

Run on a Docker-capable amd64 host:

```
docker build -f tests/helium-probe/Dockerfile -t helium-probe tests/helium-probe
docker run --rm --security-opt no-new-privileges --memory=512m --cpus=0.1 helium-probe
```
