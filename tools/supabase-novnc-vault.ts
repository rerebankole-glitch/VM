/**
 * Supabase Edge Function (`novnc-save-vault` v1) — Zero-Expiration Cloud Save
 * Vault for the 16 GB RAM Hugging Face `noVNC` Linux VM.
 *
 * Deployed at: https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/novnc-save-vault
 * Bucket:      vmframe (on project bmgmuykcjhppxauzxefs, ca-central-1)
 *
 * Security model:
 *   - Uses internal SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY inside Edge runtime (zero keys in client/Docker).
 *   - Hashes the caller's 128-bit `X-Save-Key` with SHA-256 (`novnc-saves/<sha256>.tar.gz`), so save slots
 *     cannot be enumerated or overwritten without possessing the exact secret Save Key.
 */

const BUCKET = "vmframe";
const MAX_SAVE_BYTES = 50 * 1024 * 1024; // 50 MB compressed tar.gz (~250 MB uncompressed workspace)

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, x-save-key, x-save-label, authorization",
  "access-control-expose-headers": "content-length, x-save-updated-at, x-save-bytes",
  "access-control-max-age": "86400",
};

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

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(`novnc-vault-v1:${input}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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

  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  const fnIdx = parts.indexOf("novnc-save-vault");
  const route = (fnIdx >= 0 ? parts[fnIdx + 1] : parts[parts.length - 1]) || "status";

  if (route === "status" || route === "health") {
    return json(200, {
      ok: true,
      version: 1,
      bucket: BUCKET,
      maxSaveBytes: MAX_SAVE_BYTES,
      zeroExpiration: true,
    });
  }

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
  const authHeaders = {
    "authorization": `Bearer ${serviceKey}`,
    "apikey": serviceKey,
  };

  if (route === "meta" && req.method === "GET") {
    const metaRes = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${metaPath}`, {
      method: "GET",
      headers: authHeaders,
    });
    if (!metaRes.ok) {
      await metaRes.body?.cancel().catch(() => {});
      return json(200, { ok: true, exists: false });
    }
    const meta = await metaRes.json().catch(() => null);
    return json(200, { ok: true, exists: true, ...(meta || {}) });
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
      updatedAt: new Date().toISOString(),
      sizeBytes: payload.byteLength,
      label: (req.headers.get("x-save-label") || "antiX noVNC Workspace").slice(0, 80),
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

    return json(200, { ok: true, ...metaObj });
  }

  if (route === "load" && req.method === "GET") {
    const dlRes = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${archivePath}`, {
      method: "GET",
      headers: authHeaders,
    });
    if (!dlRes.ok) {
      await dlRes.body?.cancel().catch(() => {});
      return json(404, { ok: false, exists: false, error: "No saved VM state for this key yet." });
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
