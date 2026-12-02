#!/usr/bin/env python3
"""
Unified port-7860 `noVNC` WebSocket RFB (`/websockify`) + Owner Auth Gate
+ Cloud Save/Restore API + Real Linux Shell/FS API (`/api/exec`, `/api/fs` for FusionOS)
+ Cross-Origin GitHub Codespaces Bridge (`?upstream=https://...-7860.app.github.dev`)
+ Static VM Website host for Render Free Docker & GitHub Codespaces (16 GB RAM).
"""

import asyncio
import json
import mimetypes
import os
import pathlib
import re
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from aiohttp import ClientSession, ClientTimeout, WSMsgType, web

PORT = int(os.environ.get("PORT", "7860"))
VNC_HOST = os.environ.get("VNC_HOST", "127.0.0.1")
VNC_PORT = int(os.environ.get("VNC_PORT", "5901"))
HOME_DIR = os.environ.get("VM_HOME", os.environ.get("HOME", "/home/demo"))
WEB_ROOT = pathlib.Path(
    os.environ.get(
        "VM_WEB_ROOT",
        str(pathlib.Path(__file__).resolve().parent.parent),
    )
).resolve()
SAVE_VAULT_URL = os.environ.get(
    "SAVE_VAULT_URL",
    "https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/novnc-save-vault",
).rstrip("/")

CODESPACE_HOST_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,110}-\d{2,5}\.app\.github\.dev$", re.IGNORECASE)

BOOTED_AT = time.time()
RESTORED_KEYS: set[str] = set()
# A failed restore can leave a fresh or partially extracted home. Do not let a
# subsequent ordinary save replace the vault until an owner explicitly agrees.
RESTORE_FAILED_KEYS: set[str] = set()
SAVE_LOCK = asyncio.Lock()
VERIFIED_TOKENS: dict[str, float] = {}  # token -> valid_until_monotonic

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Save-Key, X-Save-Label, X-Owner-Token, X-Allow-Overwrite-After-Restore-Failure, Authorization",
}

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")


def extract_owner_token(request: web.Request) -> str:
    return (request.headers.get("X-Owner-Token") or request.query.get("token") or "").strip()


async def verify_owner_access(request: web.Request) -> bool:
    """Verify Owner Token against Supabase Vault (cached 60s for zero WebSocket latency)."""
    token = extract_owner_token(request)
    now = time.monotonic()
    if not token:
        return False
    if VERIFIED_TOKENS.get(token, 0) > now:
        return True

    headers = {"Accept": "application/json", "User-Agent": "antiX-CloudGate/2.0"}
    if token:
        headers["X-Owner-Token"] = token

    try:
        async with ClientSession(timeout=ClientTimeout(total=6)) as session:
            async with session.get(f"{SAVE_VAULT_URL}/auth-verify", headers=headers) as resp:
                if resp.status >= 500:
                    request["owner_auth_unavailable"] = True
                    return False
                data = await resp.json(content_type=None)
                if (resp.status == 200 and data and data.get("valid") is True
                        and data.get("initialized") is True):
                    VERIFIED_TOKENS[token] = now + 60.0
                    if len(VERIFIED_TOKENS) > 128:
                        VERIFIED_TOKENS.clear()
                    return True
                return False
    except Exception:
        # A token prefix is not proof of authentication. Fail closed during outages.
        request["owner_auth_unavailable"] = True
        return False


def owner_auth_error(request: web.Request) -> web.Response:
    if request.get("owner_auth_unavailable"):
        return web.json_response({"ok": False, "code": "AUTH_SERVICE_UNAVAILABLE", "error": "Owner verification is temporarily unavailable. Try again later."}, status=503)
    return web.json_response({"ok": False, "error": "Owner password required."}, status=401)


def extract_upstream_codespace(request: web.Request) -> str:
    """Validate and normalize an optional `?upstream=` GitHub Codespace port URL (SSRF-safe)."""
    raw = (request.query.get("upstream") or "").strip()
    if not raw:
        return ""
    if "://" not in raw:
        raw = f"https://{raw}"
    try:
        parsed = urllib.parse.urlparse(raw)
    except ValueError:
        return ""
    if parsed.scheme.lower() not in ("https", "wss"):
        return ""
    host = (parsed.hostname or "").lower().replace(".preview.app.github.dev", ".app.github.dev")
    if not CODESPACE_HOST_RE.match(host):
        return ""
    return f"https://{host}"


async def proxy_upstream_http(request: web.Request, upstream_base: str) -> web.Response:
    target_url = f"{upstream_base}{request.path}"
    headers = {
        "Origin": upstream_base,
        "Accept": "application/json",
        "User-Agent": "antiX-Unified-CloudBridge/2.0",
    }
    for hdr in ("X-Save-Key", "X-Save-Label", "X-Owner-Token", "X-Allow-Overwrite-After-Restore-Failure", "Content-Type"):
        val = request.headers.get(hdr)
        if val:
            headers[hdr] = val

    req_body = await request.read() if request.method in ("POST", "PUT") else None
    timeout = ClientTimeout(total=15)
    try:
        async with ClientSession(timeout=timeout) as session:
            async with session.request(
                request.method,
                target_url,
                headers=headers,
                data=req_body,
                allow_redirects=False,
            ) as resp:
                body = await resp.read()
                ctype = resp.headers.get("Content-Type", "application/json")
                if resp.status in (301, 302, 303, 307, 308, 401, 403) and resp.status != 401:
                    return web.json_response(
                        {
                            "ok": False,
                            "codespaceSleeping": True,
                            "upstreamStatus": resp.status,
                            "error": "Codespace is currently stopped or port 7860 is private.",
                        },
                        status=502,
                        headers={"Cache-Control": "no-store"},
                    )
                return web.Response(
                    status=resp.status,
                    body=body,
                    headers={"Content-Type": ctype, "Cache-Control": "no-store"},
                )
    except Exception as exc:
        return web.json_response(
            {
                "ok": False,
                "codespaceSleeping": True,
                "error": f"Codespace unreachable ({exc})",
            },
            status=502,
            headers={"Cache-Control": "no-store"},
        )


def is_vnc_ready() -> bool:
    """Passive RFB readiness: is anything LISTENing on the VNC port?

    Deliberately does NOT open a TCP connection. Xtigervnc counts a
    connect-then-close (no RFB handshake) as a security failure and
    blacklists 127.0.0.1 after only a few — every /api/health ping and
    every wake poll used to do exactly that, so the loopback address was
    permanently banned and each boot's WebSocket died instantly with
    close 1006 ('Too many security failures').
    """
    port_hex = f"{VNC_PORT:04X}"
    for path in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(path, encoding="ascii") as f:
                next(f, None)  # header row
                for line in f:
                    parts = line.split()
                    if len(parts) < 4:
                        continue
                    # st == 0A means TCP_LISTEN; match by local port only.
                    if parts[3] == "0A" and parts[1].upper().endswith(f":{port_hex}"):
                        return True
        except OSError:
            continue
    return False


def read_cgroup_mem() -> dict:
    """Real container memory limits — /proc/meminfo reports the HOST, not us."""
    info: dict = {}
    try:
        with open("/sys/fs/cgroup/memory.max", encoding="utf-8") as f:
            raw = f.read().strip()
        info["containerRamLimitMB"] = None if raw == "max" else int(raw) // (1024 * 1024)
    except (OSError, ValueError):
        try:
            with open("/sys/fs/cgroup/memory/memory.limit_in_bytes", encoding="utf-8") as f:
                val = int(f.read().strip())
            if val < (1 << 62):  # skip the "no limit" sentinel
                info["containerRamLimitMB"] = val // (1024 * 1024)
        except (OSError, ValueError):
            pass
    for cur_path in ("/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory/memory.usage_in_bytes"):
        try:
            with open(cur_path, encoding="utf-8") as f:
                info["containerRamUsedMB"] = int(f.read().strip()) // (1024 * 1024)
            break
        except (OSError, ValueError):
            continue
    try:
        with open("/sys/fs/cgroup/memory.events", encoding="utf-8") as f:
            for line in f:
                if line.startswith("oom_kill "):
                    info["oomKills"] = int(line.split()[1])
                    break
    except (OSError, ValueError, IndexError):
        pass
    return info


def read_cgroup_cpu() -> dict:
    """Report the container CPU quota separately from host-visible cores."""
    try:
        with open("/sys/fs/cgroup/cpu.max", encoding="utf-8") as f:
            quota, period = f.read().split()[:2]
        if quota != "max" and int(quota) > 0 and int(period) > 0:
            return {"containerCpuQuotaCores": round(int(quota) / int(period), 3)}
    except (OSError, ValueError, IndexError):
        try:
            with open("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", encoding="utf-8") as f:
                quota = int(f.read())
            with open("/sys/fs/cgroup/cpu/cpu.cfs_period_us", encoding="utf-8") as f:
                period = int(f.read())
            if quota > 0 and period > 0:
                return {"containerCpuQuotaCores": round(quota / period, 3)}
        except (OSError, ValueError):
            pass
    return {"containerCpuQuotaCores": None}


# Rolling log of WebSocket handshake outcomes (no secrets) so a client-side
# "close 1006" can be matched against what the server actually did.
WS_LOG: list[dict] = []


def ws_log(entry: dict) -> None:
    entry["t"] = round(time.time(), 3)
    WS_LOG.append(entry)
    del WS_LOG[:-24:]


# ---------------------------------------------------------------------------
# GPU emulator: Mesa llvmpipe renders real OpenGL on the EPYC CPU cores, so
# FusionOS reports a genuine emulated GPU (glxinfo / glxgears work over Xvnc).
# ---------------------------------------------------------------------------
GPU_INFO: dict = {
    "ok": False,
    "probing": False,
    "software": True,
    "note": "GPU information is available on demand via glxinfo",
    "renderer": None,
    "version": None,
    "fps": None,
}
_GPU_ENV = {
    **os.environ,
    "DISPLAY": os.environ.get("DISPLAY", ":1"),
    "LIBGL_ALWAYS_SOFTWARE": "1",
}


def _run_cmd_sync(argv, timeout_s: float):
    """subprocess.run gives reliable kill + partial-output capture on timeout."""
    try:
        p = subprocess.run(list(argv), capture_output=True, timeout=timeout_s, env=_GPU_ENV)
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"") + (e.stderr or b"")
        return None, out.decode("utf-8", errors="replace")
    except (FileNotFoundError, OSError):
        return None, ""
    return (
        p.returncode,
        (p.stdout or b"").decode("utf-8", errors="replace")
        + (p.stderr or b"").decode("utf-8", errors="replace"),
    )


async def _run_cmd(argv, timeout_s: float):
    return await asyncio.to_thread(_run_cmd_sync, argv, timeout_s)


async def probe_gpu() -> None:
    """Identify the software GPU; benchmark only when explicitly requested."""
    try:
        code, out = await _run_cmd(["glxinfo", "-B"], 8)
        if code != 0 or "OpenGL renderer" not in out:
            GPU_INFO.update({"ok": False, "probing": False, "note": "GLX unavailable"})
            return
        renderer = version = vendor = None
        for line in out.splitlines():
            if line.startswith("OpenGL renderer string:"):
                renderer = line.split(":", 1)[1].strip()
            elif line.startswith("OpenGL version string:"):
                version = line.split(":", 1)[1].strip()
            elif line.startswith("OpenGL vendor string:"):
                vendor = line.split(":", 1)[1].strip()
        GPU_INFO.update(
            {
                "ok": True,
                "probing": False,
                "renderer": renderer or "Mesa llvmpipe",
                "version": version,
                "vendor": vendor,
                "software": "llvmpipe" in (renderer or "").lower() or "softpipe" in (renderer or "").lower(),
                "cores": os.cpu_count() or 1,
            }
        )
    except Exception as e:
        GPU_INFO.update({"ok": False, "probing": False, "error": f"{type(e).__name__}: {e}"})
        return
    # A software-rendered benchmark competes with Firefox and the desktop on
    # Render Free. Keep the diagnostic available but never run it at startup
    # unless explicitly opted in by the operator.
    if os.environ.get("GPU_BENCHMARK") != "1":
        return
    try:
        # llvmpipe JIT-compiles shaders on first draw under boot load — allow
        # well past the 5 s window before glxgears prints its first FPS line.
        code, out = await _run_cmd(["glxgears", "-geometry", "320x240"], 16)
        GPU_INFO["benchCode"] = code
        GPU_INFO["benchRaw"] = (out or "")[:240]
        m = re.search(r"([\d.]+)\s+frames in\s+[\d.]+\s+seconds\s*=\s*([\d.]+)\s*FPS", out)
        if m:
            GPU_INFO["frames"] = int(float(m.group(1)))
            GPU_INFO["fps"] = float(m.group(2))
    except Exception as e:
        GPU_INFO["benchError"] = f"{type(e).__name__}: {e}"


async def _probe_gpu_later() -> None:
    await asyncio.sleep(2)
    try:
        await probe_gpu()
    except Exception:
        GPU_INFO.update({"ok": False, "probing": False})


def read_host_specs() -> dict:
    cores = os.cpu_count() or 2
    cpu_model = "x86_64 Native Server CPU"
    try:
        with open("/proc/cpuinfo", "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.lower().startswith("model name"):
                    cpu_model = line.split(":", 1)[1].strip()
                    break
    except OSError:
        pass

    ram_total_mb = None
    ram_avail_mb = None
    try:
        mem = {}
        with open("/proc/meminfo", "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.split(":")
                if len(parts) == 2:
                    mem[parts[0].strip()] = int(parts[1].strip().split()[0])
        if "MemTotal" in mem:
            ram_total_mb = mem["MemTotal"] // 1024
        if "MemAvailable" in mem:
            ram_avail_mb = mem["MemAvailable"] // 1024
    except OSError:
        pass

    disk_total_gb = None
    disk_free_gb = None
    try:
        os.makedirs(HOME_DIR, exist_ok=True)
        usage = shutil.disk_usage(HOME_DIR)
        disk_total_gb = round(usage.total / (1024 ** 3), 1)
        disk_free_gb = round(usage.free / (1024 ** 3), 1)
    except OSError:
        pass

    loadavg = None
    try:
        loadavg = [round(x, 2) for x in os.getloadavg()]
    except OSError:
        pass

    return {
        "ok": True,
        "vncReady": is_vnc_ready(),
        "cpuCores": cores,
        "cpus": cores,
        "cpuModel": cpu_model,
        "ramTotalMB": ram_total_mb,
        "ramAvailMB": ram_avail_mb,
        "ramUsedMB": max(0, ram_total_mb - ram_avail_mb) if ram_total_mb is not None and ram_avail_mb is not None else None,
        **read_cgroup_mem(),
        **read_cgroup_cpu(),
        "diskTotalGB": disk_total_gb,
        "diskFreeGB": disk_free_gb,
        "diskUsedGB": round(max(0.0, disk_total_gb - disk_free_gb), 1) if disk_total_gb is not None and disk_free_gb is not None else None,
        "loadavg": loadavg,
        "uptimeSeconds": round(time.time() - BOOTED_AT, 1),
        "gpu": dict(GPU_INFO),
        "wsLog": list(WS_LOG),
    }


def extract_save_key(request: web.Request) -> str:
    key = (request.headers.get("X-Save-Key") or request.query.get("key") or "").strip()
    if 12 <= len(key) <= 160 and all(c.isalnum() or c in "-_:." for c in key):
        return key
    return ""


def _sync_download_and_restore(save_key: str, owner_token: str = "") -> dict:
    hdrs = {"X-Save-Key": save_key, "User-Agent": "antiX-noVNC-CloudVM/2.0"}
    if owner_token:
        hdrs["X-Owner-Token"] = owner_token
    req = urllib.request.Request(f"{SAVE_VAULT_URL}/load", method="GET", headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            archive_bytes = resp.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {"ok": True, "restored": False, "exists": False}
        raise RuntimeError(f"Vault HTTP {e.code}") from e

    if not archive_bytes:
        raise RuntimeError("Vault returned an empty archive")

    os.makedirs(HOME_DIR, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False) as tmp:
        tmp.write(archive_bytes)
        tmp_path = tmp.name

    try:
        subprocess.run(["tar", "-xzf", tmp_path, "-C", HOME_DIR], check=True, timeout=30)
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    return {"ok": True, "restored": True, "exists": True, "sizeBytes": len(archive_bytes)}


def _sync_archive_and_upload(save_key: str, label: str, owner_token: str = "") -> dict:
    os.makedirs(HOME_DIR, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False) as tmp:
        tmp_path = tmp.name

    try:
        subprocess.run(
            [
                "tar",
                "--exclude=.cache",
                "--exclude=.vnc/*.log",
                "--exclude=.vnc/*.pid",
                "--exclude=.mozilla/firefox/*/storage/default/https*",
                "--exclude=.local/share/Trash",
                "-czf",
                tmp_path,
                "-C",
                HOME_DIR,
                ".",
            ],
            check=True,
            timeout=45,
        )
        with open(tmp_path, "rb") as f:
            payload = f.read()
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    hdrs = {
        "Content-Type": "application/gzip",
        "X-Save-Key": save_key,
        "X-Save-Label": label[:80],
        "User-Agent": "antiX-noVNC-CloudVM/2.0",
    }
    if owner_token:
        hdrs["X-Owner-Token"] = owner_token
    req = urllib.request.Request(f"{SAVE_VAULT_URL}/save", data=payload, method="POST", headers=hdrs)
    with urllib.request.urlopen(req, timeout=45) as resp:
        return json.loads(resp.read().decode("utf-8"))


@web.middleware
async def cors_middleware(request: web.Request, handler):
    if request.method == "OPTIONS":
        return web.Response(status=204, headers=CORS_HEADERS)
    resp = await handler(request)
    for k, v in CORS_HEADERS.items():
        resp.headers.setdefault(k, v)
    return resp


async def handle_health(request: web.Request) -> web.Response:
    upstream = extract_upstream_codespace(request)
    if upstream:
        return await proxy_upstream_http(request, upstream)
    specs = read_host_specs()
    return web.json_response(specs, headers={"Cache-Control": "no-store"})


async def handle_wake(request: web.Request) -> web.Response:
    has_token = bool(extract_owner_token(request))
    if not await verify_owner_access(request):
        ws_log({"stage": "wake", "result": "401", "hasToken": has_token})
        return owner_auth_error(request)

    upstream = extract_upstream_codespace(request)
    if upstream:
        return await proxy_upstream_http(request, upstream)

    save_key = extract_save_key(request)
    owner_token = extract_owner_token(request)
    ws_log({"stage": "wake", "result": "gate-pass", "hasToken": has_token, "hasSaveKey": bool(save_key)})
    restore_info = {"restored": False}
    if save_key and save_key not in RESTORED_KEYS:
        async with SAVE_LOCK:
            if save_key not in RESTORED_KEYS:
                try:
                    restore_info = await asyncio.to_thread(_sync_download_and_restore, save_key, owner_token)
                    RESTORED_KEYS.add(save_key)
                    RESTORE_FAILED_KEYS.discard(save_key)
                except Exception as exc:
                    RESTORE_FAILED_KEYS.add(save_key)
                    restore_info = {"restored": False, "warning": str(exc)}

    for _ in range(35):
        specs = read_host_specs()
        if specs["vncReady"]:
            ws_log({"stage": "wake", "result": "ready", "restored": bool(restore_info.get("restored"))})
            return web.json_response(
                {**specs, "restore": restore_info, **restore_info},
                headers={"Cache-Control": "no-store"},
            )
        await asyncio.sleep(0.1)

    ws_log({"stage": "wake", "result": "vnc-timeout", "restored": bool(restore_info.get("restored"))})
    return web.json_response(
        {**read_host_specs(), "restore": restore_info, **restore_info},
        headers={"Cache-Control": "no-store"},
    )


async def handle_save(request: web.Request) -> web.Response:
    if not await verify_owner_access(request):
        return owner_auth_error(request)

    upstream = extract_upstream_codespace(request)
    if upstream:
        return await proxy_upstream_http(request, upstream)

    save_key = extract_save_key(request)
    if not save_key:
        return web.json_response({"ok": False, "error": "Missing X-Save-Key header."}, status=400)
    label = request.headers.get("X-Save-Label") or "Cloud VM Workspace"
    owner_token = extract_owner_token(request)
    async with SAVE_LOCK:
        if (save_key in RESTORE_FAILED_KEYS and
                request.headers.get("X-Allow-Overwrite-After-Restore-Failure") != "yes"):
            return web.json_response({
                "ok": False, "code": "RESTORE_FAILED",
                "error": "The saved workspace could not be restored. Saving now could overwrite it."
            }, status=409)
        try:
            result = await asyncio.to_thread(_sync_archive_and_upload, save_key, label, owner_token)
            if not isinstance(result, dict) or result.get("ok") is not True:
                raise RuntimeError("Vault did not confirm the save")
            RESTORED_KEYS.add(save_key)
            RESTORE_FAILED_KEYS.discard(save_key)
            return web.json_response(result)
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=502)


async def handle_restore(request: web.Request) -> web.Response:
    if not await verify_owner_access(request):
        return owner_auth_error(request)

    upstream = extract_upstream_codespace(request)
    if upstream:
        return await proxy_upstream_http(request, upstream)

    save_key = extract_save_key(request)
    if not save_key:
        return web.json_response({"ok": False, "error": "Missing X-Save-Key header."}, status=400)
    owner_token = extract_owner_token(request)
    async with SAVE_LOCK:
        try:
            result = await asyncio.to_thread(_sync_download_and_restore, save_key, owner_token)
            RESTORED_KEYS.add(save_key)
            RESTORE_FAILED_KEYS.discard(save_key)
            return web.json_response(result)
        except Exception as exc:
            RESTORED_KEYS.discard(save_key)
            RESTORE_FAILED_KEYS.add(save_key)
            return web.json_response({"ok": False, "error": str(exc)}, status=502)


async def handle_exec(request: web.Request) -> web.Response:
    """Owner-authenticated real Linux bash command execution for FusionOS Terminal."""
    if not await verify_owner_access(request):
        return owner_auth_error(request)

    upstream = extract_upstream_codespace(request)
    if upstream:
        return await proxy_upstream_http(request, upstream)

    payload = await request.json()
    cmd = str(payload.get("command") or "").strip()
    rel_cwd = str(payload.get("cwd") or HOME_DIR).strip()
    os.makedirs(HOME_DIR, exist_ok=True)
    cwd_path = pathlib.Path(rel_cwd)
    if not cwd_path.is_dir():
        cwd_path = pathlib.Path(HOME_DIR)

    if not cmd:
        return web.json_response({"ok": True, "stdout": "", "stderr": "", "exitCode": 0, "cwd": str(cwd_path)})

    wrapped = f'{cmd}\n__ec=$?\npwd > /tmp/.fusion_cwd_$$\nexit $__ec'
    proc = await asyncio.create_subprocess_exec(
        "/bin/bash",
        "-lc",
        wrapped,
        cwd=str(cwd_path),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env={**os.environ, "HOME": HOME_DIR, "TERM": "xterm-256color"},
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=20.0)
        exit_code = proc.returncode or 0
    except asyncio.TimeoutError:
        proc.kill()
        return web.json_response({
            "ok": True,
            "stdout": "",
            "stderr": "Command timed out after 20s.",
            "exitCode": 124,
            "cwd": str(cwd_path),
        })

    new_cwd = str(cwd_path)
    cwd_file = f"/tmp/.fusion_cwd_{proc.pid}"
    if os.path.isfile(cwd_file):
        try:
            with open(cwd_file, "r", encoding="utf-8", errors="ignore") as f:
                new_cwd = f.read().strip() or new_cwd
            os.unlink(cwd_file)
        except OSError:
            pass

    return web.json_response({
        "ok": True,
        "stdout": stdout_b.decode("utf-8", errors="replace")[:64000],
        "stderr": stderr_b.decode("utf-8", errors="replace")[:32000],
        "exitCode": exit_code,
        "cwd": new_cwd,
    })


async def handle_fs(request: web.Request) -> web.Response:
    """Owner-authenticated file explorer & editor API inside HOME_DIR for FusionOS."""
    if not await verify_owner_access(request):
        return owner_auth_error(request)

    upstream = extract_upstream_codespace(request)
    if upstream:
        return await proxy_upstream_http(request, upstream)

    base = pathlib.Path(HOME_DIR).resolve()
    base.mkdir(parents=True, exist_ok=True)

    def safe_resolve(rel: str) -> pathlib.Path:
        cleaned = (rel or "").lstrip("/")
        if cleaned.startswith("home/demo"):
            cleaned = cleaned[len("home/demo"):].lstrip("/")
        candidate = (base / cleaned).resolve()
        if not str(candidate).startswith(str(base)):
            raise ValueError("Path outside workspace")
        return candidate

    if request.method == "GET":
        op = request.query.get("op", "list")
        rel = request.query.get("path", "")
        try:
            target = safe_resolve(rel)
        except ValueError as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=400)

        if op == "read":
            if not target.is_file():
                return web.json_response({"ok": False, "error": "File not found."}, status=404)
            content = target.read_text(encoding="utf-8", errors="replace")[:512_000]
            return web.json_response({"ok": True, "path": str(target), "content": content})

        if not target.is_dir():
            target = base
        entries = []
        for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if item.name in (".cache", ".vnc"):
                continue
            try:
                st = item.stat()
                entries.append({
                    "name": item.name,
                    "path": "/" + str(item.relative_to(base)).replace("\\", "/"),
                    "type": "dir" if item.is_dir() else "file",
                    "size": st.st_size,
                    "mtime": int(st.st_mtime * 1000),
                })
            except OSError:
                pass
        rel_dir = "/" if target == base else "/" + str(target.relative_to(base)).replace("\\", "/")
        return web.json_response({"ok": True, "cwd": rel_dir, "entries": entries})

    payload = await request.json()
    op = payload.get("op", "write")
    try:
        target = safe_resolve(str(payload.get("path") or ""))
    except ValueError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400)

    if op == "mkdir":
        target.mkdir(parents=True, exist_ok=True)
        return web.json_response({"ok": True})
    if op == "delete":
        if target == base:
            return web.json_response({"ok": False, "error": "Cannot delete home root."}, status=400)
        if target.is_dir():
            shutil.rmtree(target, ignore_errors=True)
        elif target.exists():
            target.unlink()
        return web.json_response({"ok": True})
    if op == "write":
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(payload.get("content") or ""), encoding="utf-8")
        return web.json_response({"ok": True})

    return web.json_response({"ok": False, "error": f"Unknown op {op}"}, status=400)


async def bridge_upstream_websocket(
    ws: web.WebSocketResponse,
    upstream_base: str,
    protocols: list[str],
    owner_token: str = "",
) -> web.WebSocketResponse:
    token_qs = f"?token={urllib.parse.quote(owner_token)}" if owner_token else ""
    ws_upstream = upstream_base.replace("https://", "wss://", 1) + f"/websockify{token_qs}"
    timeout = ClientTimeout(total=None, connect=10)
    try:
        async with ClientSession(timeout=timeout) as session:
            async with session.ws_connect(
                ws_upstream,
                origin=upstream_base,
                protocols=protocols,
                heartbeat=25.0,
                max_msg_size=16 * 1024 * 1024,
            ) as remote_ws:

                async def client_to_remote():
                    async for msg in ws:
                        if msg.type == WSMsgType.BINARY:
                            await remote_ws.send_bytes(msg.data)
                        elif msg.type == WSMsgType.TEXT:
                            await remote_ws.send_str(msg.data)
                        elif msg.type in (WSMsgType.CLOSE, WSMsgType.ERROR):
                            break
                    await remote_ws.close()

                async def remote_to_client():
                    async for msg in remote_ws:
                        if msg.type == WSMsgType.BINARY:
                            await ws.send_bytes(msg.data)
                        elif msg.type == WSMsgType.TEXT:
                            await ws.send_str(msg.data)
                        elif msg.type in (WSMsgType.CLOSE, WSMsgType.ERROR):
                            break
                    if not ws.closed:
                        await ws.close()

                await asyncio.gather(client_to_remote(), remote_to_client(), return_exceptions=True)
    except Exception:
        if not ws.closed:
            await ws.close(code=1011, message=b"Upstream Codespace unavailable")
    return ws


def _ws_req_meta(request: web.Request) -> dict:
    """Client fingerprints for diagnosing who/what a handshake came from."""
    return {
        "ua": (request.headers.get("User-Agent") or "")[:90],
        "origin": (request.headers.get("Origin") or "")[:80],
        "ext": (request.headers.get("Sec-WebSocket-Extensions") or "")[:80],
        "proto": (request.headers.get("Sec-WebSocket-Protocol") or "")[:40],
    }


async def handle_websockify(request: web.Request) -> web.WebSocketResponse:
    has_token = bool(extract_owner_token(request))
    meta = _ws_req_meta(request)
    if not await verify_owner_access(request):
        ws_log({"stage": "gate", "result": "401", "hasToken": has_token, **meta})
        if request.get("owner_auth_unavailable"):
            raise web.HTTPServiceUnavailable(text="Owner verification temporarily unavailable.")
        raise web.HTTPUnauthorized(text="Owner password required.")

    protocols = []
    offered = request.headers.get("Sec-WebSocket-Protocol", "")
    if "binary" in [p.strip() for p in offered.split(",")]:
        protocols.append("binary")

    # VNC's Tight/JPEG encodings already compress framebuffer updates. Avoid
    # a second WebSocket deflate pass on Render's limited CPU. Raw updates can
    # use more bandwidth; RFB's own negotiated compression remains enabled.
    ws = web.WebSocketResponse(
        protocols=protocols, max_msg_size=16 * 1024 * 1024,
        heartbeat=25.0, compress=False,
    )
    try:
        await ws.prepare(request)
    except Exception as exc:
        ws_log({"stage": "prepare", "result": f"failed: {type(exc).__name__}", "hasToken": has_token, **meta})
        raise
    ws_log({"stage": "prepare", "result": "101", "hasToken": has_token, **meta})

    upstream = extract_upstream_codespace(request)
    if upstream:
        return await bridge_upstream_websocket(ws, upstream, protocols, extract_owner_token(request))

    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(VNC_HOST, VNC_PORT),
            timeout=5.0,
        )
        sock = writer.get_extra_info("socket")
        if sock is not None:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except Exception:
        ws_log({"stage": "vnc-tcp", "result": "unavailable", "hasToken": has_token})
        await ws.close(code=1011, message=b"VNC server unavailable")
        ws_log({"stage": "close", "result": "1011"})
        return ws
    ws_log({"stage": "vnc-tcp", "result": "connected", "hasToken": has_token})

    stats = {"clientBytes": 0, "serverBytes": 0}

    async def ws_to_tcp():
        try:
            async for msg in ws:
                if msg.type == WSMsgType.BINARY:
                    stats["clientBytes"] += len(msg.data)
                    writer.write(msg.data)
                    await writer.drain()
                elif msg.type == WSMsgType.TEXT:
                    stats["clientBytes"] += len(msg.data)
                    writer.write(msg.data.encode("latin1", errors="ignore"))
                    await writer.drain()
                elif msg.type in (WSMsgType.CLOSE, WSMsgType.ERROR):
                    ws_log({"stage": "bridge", "dir": "client->vnc", "result": str(msg.type), **stats})
                    break
        except Exception as exc:
            ws_log({"stage": "bridge", "dir": "client->vnc", "result": f"{type(exc).__name__}: {exc}", **stats})
        finally:
            try:
                writer.close()
            except Exception:
                pass

    async def tcp_to_ws():
        try:
            while not ws.closed:
                chunk = await reader.read(65536)
                if not chunk:
                    ws_log({"stage": "bridge", "dir": "vnc->client", "result": "vnc-eof", **stats})
                    break
                stats["serverBytes"] += len(chunk)
                await ws.send_bytes(chunk)
        except Exception as exc:
            ws_log({"stage": "bridge", "dir": "vnc->client", "result": f"{type(exc).__name__}: {exc}", **stats})
        finally:
            if not ws.closed:
                await ws.close()

    await asyncio.gather(ws_to_tcp(), tcp_to_ws(), return_exceptions=True)
    ws_log({
        "stage": "close",
        "result": "normal",
        "closeCode": ws.close_code,
        "closeReason": (getattr(ws, "close_reason", None) or "")[:80],
        **stats,
    })
    return ws


async def handle_static(request: web.Request) -> web.StreamResponse:
    rel = request.match_info.get("path", "") or "index.html"
    if any(part.startswith(".") for part in pathlib.PurePosixPath(rel).parts):
        raise web.HTTPNotFound()
    target = (WEB_ROOT / rel).resolve()
    if not str(target).startswith(str(WEB_ROOT)) or not target.is_file():
        if rel == "index.html":
            return web.json_response({"service": "antiX-noVNC-CloudVM", **read_host_specs()})
        raise web.HTTPNotFound()
    # Revalidate every time so a fresh deploy is never masked by a cached
    # index.html/app bundle (stale JS was a real source of boot failures).
    return web.FileResponse(target, headers={"Cache-Control": "no-cache"})


async def _detector_guard(app: web.Application) -> None:
    """Keep Render's injected /portdetectorv2 dead.

    It bare-connects every listening port once a second; Xtigervnc counts
    each as a security failure and blacklists 127.0.0.1 ('Too many
    security failures'), after which every noVNC boot dies with WebSocket
    close 1006 within ~1 ms. start-container.sh strikes it twice at boot;
    this watchdog catches platform respawns for the life of the service.
    """
    while True:
        try:
            # Plain pkill/rm only: the container runs with no_new_privs, so
            # sudo can never gain root here, and the detector runs as demo.
            subprocess.run(
                ["pkill", "-x", "portdetectorv2"],
                capture_output=True,
                timeout=3,
            )
            pathlib.Path("/portdetectorv2").unlink(missing_ok=True)
        except Exception:
            pass
        # 2 s: the platform starts the detector right after the service
        # becomes healthy, and Xtigervnc blacklists after only ~3-5 bare
        # probes — kill fast enough that it never reaches the threshold.
        await asyncio.sleep(2)


async def _desktop_guard(app: web.Application) -> None:
    """Revive the X11 session if IceWM dies while X is up.

    A dead window manager leaves the classic GRAY X root on screen: the
    user sees nothing but gray with no way to recover. When :1 exists but
    no WM process does for three consecutive probes, strike xstartup again
    — it re-applies the wallpaper / dark background, then relaunches IceWM.
    """
    xstartup = pathlib.Path(HOME_DIR) / ".vnc" / "xstartup"
    x_socket = pathlib.Path("/tmp/.X11-unix/X1")
    misses = 0
    last_restart = 0.0
    while True:
        try:
            wm_up = False
            if x_socket.exists():
                for name in ("icewm", "icewm-session"):
                    rc = subprocess.run(
                        ["pgrep", "-x", name],
                        capture_output=True,
                        timeout=3,
                    ).returncode
                    if rc == 0:
                        wm_up = True
                        break
            misses = 0 if wm_up else misses + 1
            now = time.monotonic()
            if (
                misses >= 3
                and xstartup.exists()
                and x_socket.exists()
                and now - last_restart > 20
            ):
                last_restart = now
                misses = 0
                log_path = pathlib.Path(HOME_DIR) / ".vnc" / "session.log"
                subprocess.Popen(
                    [
                        "/bin/sh",
                        "-c",
                        f"DISPLAY=:1 {xstartup} >> {log_path} 2>&1",
                    ],
                    start_new_session=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
        except Exception:
            pass
        await asyncio.sleep(5)


def create_app() -> web.Application:
    app = web.Application(middlewares=[cors_middleware])
    app.router.add_get("/api/health", handle_health)
    app.router.add_get("/api/wake", handle_wake)
    app.router.add_post("/api/wake", handle_wake)
    app.router.add_post("/api/save", handle_save)
    app.router.add_post("/api/restore", handle_restore)
    app.router.add_post("/api/exec", handle_exec)
    app.router.add_get("/api/fs", handle_fs)
    app.router.add_post("/api/fs", handle_fs)
    app.router.add_get("/websockify", handle_websockify)
    app.router.add_get("/", handle_static)
    app.router.add_get("/{path:.*}", handle_static)

    async def _start_guard(a: web.Application) -> None:
        a["detectorGuard"] = asyncio.create_task(_detector_guard(a))
        if os.environ.get("GPU_PROBE_ON_START") == "1":
            GPU_INFO["probing"] = True
            a["gpuProbe"] = asyncio.create_task(_probe_gpu_later())
        a["desktopGuard"] = asyncio.create_task(_desktop_guard(a))

    async def _stop_guard(a: web.Application) -> None:
        for key in ("detectorGuard", "gpuProbe", "desktopGuard"):
            task = a.get(key)
            if task is not None:
                task.cancel()

    app.on_startup.append(_start_guard)
    app.on_cleanup.append(_stop_guard)
    return app


if __name__ == "__main__":
    web.run_app(create_app(), host="0.0.0.0", port=PORT, print=lambda msg: print(msg, flush=True))
