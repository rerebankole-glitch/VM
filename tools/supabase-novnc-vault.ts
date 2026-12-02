/**
 * Supabase Edge Function (`novnc-save-vault` v2) — Owner-Only Password Gate (PBKDF2 + HMAC)
 * + Zero-Expiration Cloud Save Vault for Render, GitHub Codespaces & FusionOS.
 *
 * Deployed at: https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/novnc-save-vault
 * Bucket:      vmframe (on project bmgmuykcjhppxauzxefs, ca-central-1)
 */

const BUCKET = "vmframe";
const MAX_SAVE_BYTES = 50 * 1024 * 1024; // 50 MB compressed tar.gz
const OWNER_CONFIG_PATH = "owner-auth/config-v1.json";
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PBKDF2_ITERATIONS = 120_000;

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, x-save-key, x-save-label, x-owner-token, authorization",
  "access-control-expose-headers": "content-length, x-save-updated-at, x-save-bytes",
  "access-control-max-age": "86400",
};

interface OwnerAuthConfig {
  version: number;
  saltHex: string;
  passwordHashHex: string;
  secretHex: string;
  createdAt: string;
  updatedAt: string;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(`novnc-vault-v1:${input}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

async function pbkdf2Hex(password: string, saltHex: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: hexToBytes(saltHex),
      iterations: PBKDF2_ITERATIONS,
    },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hmacHex(secretHex: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    hexToBytes(secretHex),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

async function signOwnerToken(secretHex: string, nowMs = Date.now()): Promise<{ token: string; expiresAt: string }> {
  const expMs = nowMs + TOKEN_TTL_MS;
  const payload = `owner:${expMs}`;
  const sig = await hmacHex(secretHex, payload);
  return {
    token: `axtok_${expMs}.${sig}`,
    expiresAt: new Date(expMs).toISOString(),
  };
}

async function verifyOwnerToken(token: string, cfg: OwnerAuthConfig | null): Promise<boolean> {
  if (!cfg) return false; // Before owner sets password for the very first time
  const clean = (token || "").trim();
  if (!clean.startsWith("axtok_")) return false;
  const body = clean.slice("axtok_".length);
  const dot = body.indexOf(".");
  if (dot <= 0) return false;
  const expStr = body.slice(0, dot);
  const sigHex = body.slice(dot + 1);
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || expMs <= Date.now() || sigHex.length !== 64) {
    return false;
  }
  const expected = await hmacHex(cfg.secretHex, `owner:${expMs}`);
  return timingSafeEqualStr(sigHex, expected);
}

async function loadOwnerConfig(supabaseUrl: string, authHeaders: Record<string, string>): Promise<OwnerAuthConfig | null> {
  const res = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${OWNER_CONFIG_PATH}`, {
    method: "GET",
    headers: authHeaders,
  });
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.ok) throw new Error("Owner configuration unavailable");
  const cfg = await res.json();
  if (!cfg || typeof cfg.secretHex !== "string" || typeof cfg.passwordHashHex !== "string" || typeof cfg.saltHex !== "string") {
    throw new Error("Owner configuration invalid");
  }
  return cfg;
}

async function saveOwnerConfig(
  supabaseUrl: string,
  authHeaders: Record<string, string>,
  cfg: OwnerAuthConfig,
  upsert: boolean,
): Promise<Response> {
  return await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${OWNER_CONFIG_PATH}`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "content-type": "application/json",
      "x-upsert": upsert ? "true" : "false",
    },
    body: JSON.stringify(cfg),
  });
}

function extractOwnerToken(req: Request, url: URL): string {
  return (req.headers.get("x-owner-token") || url.searchParams.get("token") || "").trim();
}

function extractSaveKey(req: Request, url: URL): string | null {
  const raw = (req.headers.get("x-save-key") || url.searchParams.get("key") || "").trim();
  if (raw.length < 12 || raw.length > 160 || /[^\w\-:.]/.test(raw)) {
    return null;
  }
  return raw;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) {
    return json(500, { ok: false, error: "Supabase runtime environment missing." });
  }

  const authHeaders = {
    "authorization": `Bearer ${serviceKey}`,
    "apikey": serviceKey,
  };

  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const fnIdx = parts.indexOf("novnc-save-vault");
  const route = (fnIdx >= 0 ? parts[fnIdx + 1] : parts[parts.length - 1]) || "status";

  if (route === "status" || route === "health") {
    return json(200, {
      ok: true,
      version: 2,
      bucket: BUCKET,
      maxSaveBytes: MAX_SAVE_BYTES,
      ownerAuthSupported: true,
      zeroExpiration: true,
    });
  }

  // ---------------- Owner-Only Password Gate Routes ----------------
  if (route === "auth-status" && req.method === "GET") {
    const cfg = await loadOwnerConfig(supabaseUrl, authHeaders);
    const token = extractOwnerToken(req, url);
    const authenticated = cfg ? await verifyOwnerToken(token, cfg) : false;
    return json(200, {
      ok: true,
      initialized: Boolean(cfg),
      authenticated,
    });
  }

  if (route === "auth-verify" && (req.method === "GET" || req.method === "POST")) {
    const cfg = await loadOwnerConfig(supabaseUrl, authHeaders);
    if (!cfg) {
      return json(200, { ok: true, initialized: false, valid: false });
    }
    const token = extractOwnerToken(req, url);
    const valid = await verifyOwnerToken(token, cfg);
    return json(valid ? 200 : 401, { ok: valid, initialized: true, valid });
  }

  if (route === "auth-setup" && req.method === "POST") {
    const existing = await loadOwnerConfig(supabaseUrl, authHeaders);
    if (existing) {
      return json(403, { ok: false, error: "Owner password is already locked to the owner." });
    }
    const body = await req.json().catch(() => ({}));
    const password = String(body?.password || "");
    if (password.length < 4 || password.length > 128) {
      return json(400, { ok: false, error: "Password must be between 4 and 128 characters." });
    }
    const saltHex = randomHex(16);
    const secretHex = randomHex(32);
    const passwordHashHex = await pbkdf2Hex(password, saltHex);
    const nowIso = new Date().toISOString();
    const cfg: OwnerAuthConfig = {
      version: 1,
      saltHex,
      passwordHashHex,
      secretHex,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const up = await saveOwnerConfig(supabaseUrl, authHeaders, cfg, false);
    if (!up.ok) {
      await up.body?.cancel().catch(() => {});
      return json(409, { ok: false, error: "Owner password was just initialized." });
    }
    await up.body?.cancel().catch(() => {});
    const signed = await signOwnerToken(secretHex);
    return json(200, { ok: true, initialized: true, ...signed });
  }

  if (route === "auth-login" && req.method === "POST") {
    const cfg = await loadOwnerConfig(supabaseUrl, authHeaders);
    if (!cfg) {
      return json(400, { ok: false, initialized: false, error: "Set your owner password first." });
    }
    const body = await req.json().catch(() => ({}));
    const password = String(body?.password || "");
    const candidateHex = await pbkdf2Hex(password, cfg.saltHex);
    if (!timingSafeEqualStr(candidateHex, cfg.passwordHashHex)) {
      await new Promise((r) => setTimeout(r, 450));
      return json(401, { ok: false, error: "Incorrect owner password." });
    }
    const signed = await signOwnerToken(cfg.secretHex);
    return json(200, { ok: true, initialized: true, ...signed });
  }

  if (route === "auth-change" && req.method === "POST") {
    const cfg = await loadOwnerConfig(supabaseUrl, authHeaders);
    if (!cfg) {
      return json(400, { ok: false, error: "Owner password not initialized yet." });
    }
    const body = await req.json().catch(() => ({}));
    const currentPassword = String(body?.currentPassword || "");
    const newPassword = String(body?.newPassword || "");
    if (newPassword.length < 4 || newPassword.length > 128) {
      return json(400, { ok: false, error: "New password must be between 4 and 128 characters." });
    }
    const candidateHex = await pbkdf2Hex(currentPassword, cfg.saltHex);
    if (!timingSafeEqualStr(candidateHex, cfg.passwordHashHex)) {
      await new Promise((r) => setTimeout(r, 450));
      return json(401, { ok: false, error: "Current password is incorrect." });
    }
    const saltHex = randomHex(16);
    const secretHex = randomHex(32); // Rotates secret so all other devices are logged out
    const passwordHashHex = await pbkdf2Hex(newPassword, saltHex);
    const nextCfg: OwnerAuthConfig = {
      ...cfg,
      saltHex,
      passwordHashHex,
      secretHex,
      updatedAt: new Date().toISOString(),
    };
    const up = await saveOwnerConfig(supabaseUrl, authHeaders, nextCfg, true);
    if (!up.ok) {
      await up.body?.cancel().catch(() => {});
      return json(502, { ok: false, error: "Could not update owner password. Try again." });
    }
    await up.body?.cancel().catch(() => {});
    const signed = await signOwnerToken(secretHex);
    return json(200, { ok: true, changed: true, ...signed });
  }

  // ---------------- FusionOS Hybrid State Sync Routes ----------------
  if (route === "fusion-save" || route === "fusion-load") {
    const cfg = await loadOwnerConfig(supabaseUrl, authHeaders);
    const ownerTok = extractOwnerToken(req, url);
    if (!cfg || !(await verifyOwnerToken(ownerTok, cfg))) {
      return json(401, { ok: false, error: "Owner unlock required." });
    }
    const saveKey = extractSaveKey(req, url);
    if (!saveKey) return json(400, { ok: false, error: "Missing X-Save-Key." });
    const slotHash = await sha256Hex(`fusion:${saveKey}`);
    const fusionPath = `novnc-saves/fusion-${slotHash}.json`;

    if (route === "fusion-load" && req.method === "GET") {
      const dl = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${fusionPath}`, {
        method: "GET",
        headers: authHeaders,
      });
      if (!dl.ok) {
        await dl.body?.cancel().catch(() => {});
        return json(200, { ok: true, exists: false });
      }
      const stateJson = await dl.json().catch(() => null);
      return json(200, { ok: true, exists: Boolean(stateJson), state: stateJson });
    }

    if (route === "fusion-save" && (req.method === "POST" || req.method === "PUT")) {
      const payload = new Uint8Array(await req.arrayBuffer());
      if (payload.byteLength > 10 * 1024 * 1024) {
        return json(413, { ok: false, error: "FusionOS state exceeds 10 MB." });
      }
      const up = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${fusionPath}`, {
        method: "POST",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
          "x-upsert": "true",
        },
        body: payload,
      });
      await up.body?.cancel().catch(() => {});
      return json(200, { ok: true, updatedAt: new Date().toISOString(), sizeBytes: payload.byteLength });
    }
  }

  // Require a verified owner for every workspace metadata/read/write request.
  const ownerCfg = await loadOwnerConfig(supabaseUrl, authHeaders);
  if (!ownerCfg || !(await verifyOwnerToken(extractOwnerToken(req, url), ownerCfg))) {
    return json(401, { ok: false, error: "Owner unlock required." });
  }

  // ---------------- Cloud Linux tar.gz Save Vault Routes ----------------
  const saveKey = extractSaveKey(req, url);
  if (!saveKey) {
    return json(400, {
      ok: false,
      error: "Missing or invalid X-Save-Key (must be 12–160 alphanumeric/dash characters).",
    });
  }

  const slotHash = await sha256Hex(saveKey);
  const archivePath = `novnc-saves/${slotHash}.tar.gz`;
  const metaPath = `novnc-saves/${slotHash}.json`;

  if (route === "meta" && req.method === "GET") {
    const metaRes = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${metaPath}`, {
      method: "GET",
      headers: authHeaders,
    });
    if (!metaRes.ok) {
      await metaRes.body?.cancel().catch(() => {});
      if (metaRes.status === 404) return json(200, { ok: true, exists: false });
      return json(502, { ok: false, error: "Cloud storage could not be reached." });
    }
    const meta = await metaRes.json().catch(() => null);
    return json(200, { ok: true, exists: true, meta, ...(meta || {}) });
  }

  if (route === "save" && (req.method === "POST" || req.method === "PUT")) {
    const payload = new Uint8Array(await req.arrayBuffer());
    if (payload.byteLength === 0) {
      return json(400, { ok: false, error: "Empty save archive." });
    }
    if (payload.byteLength > MAX_SAVE_BYTES) {
      return json(413, { ok: false, error: `Save archive exceeds ${MAX_SAVE_BYTES} bytes.` });
    }

    const upArchive = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${archivePath}`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "content-type": "application/gzip",
        "x-upsert": "true",
      },
      body: payload,
    });
    if (!upArchive.ok) {
      const errTxt = await upArchive.text().catch(() => "");
      return json(502, { ok: false, error: `Storage upload failed (${upArchive.status}): ${errTxt}` });
    }

    const metaObj = {
      savedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sizeBytes: payload.byteLength,
      label: (req.headers.get("x-save-label") || "Cloud VM Workspace").slice(0, 80),
    };
    await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${metaPath}`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
        "x-upsert": "true",
      },
      body: JSON.stringify(metaObj),
    }).then((r) => r.body?.cancel()).catch(() => {});

    return json(200, { ok: true, meta: metaObj, ...metaObj });
  }

  if (route === "load" && req.method === "GET") {
    const dlRes = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${archivePath}`, {
      method: "GET",
      headers: authHeaders,
    });
    if (!dlRes.ok) {
      await dlRes.body?.cancel().catch(() => {});
      if (dlRes.status === 404) return json(404, { ok: false, exists: false, error: "No saved VM state for this key yet." });
      return json(502, { ok: false, error: "Cloud storage could not be reached." });
    }
    return new Response(dlRes.body, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/gzip",
        "cache-control": "no-store",
      },
    });
  }

  return json(404, { ok: false, error: `Unknown route "${route}"` });
});
