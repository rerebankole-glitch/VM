// One-shot diagnostic: login, then hold a WebSocket open against the live
// Render server, send a VALID RFB 3.3 version reply + ClientInit, dump raw
// hex of everything received, and hold for several seconds so the origin's
// byte counters can prove whether client->server data arrives at all.
const GUARD = "b7f3c2a91e6d4f0a8c5e2d7b913f6a04";

function hex(b: Uint8Array): string {
  return Array.from(b.subarray(0, 128)).map((x) => x.toString(16).padStart(2, "0")).join(" ");
}

function uplinkProbe(url: string, holdMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const out: Record<string, unknown> = { url: url.replace(/token=[^&]+/, "token=<redacted>") };
    const chunks: Uint8Array[] = [];
    let tx = 0;
    let sentVersion = false;
    let sentClientInit = false;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const finish = () => {
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let off = 0;
      for (const c of chunks) { all.set(c, off); off += c.length; }
      out.rxBytes = all.length;
      out.txBytes = tx;
      out.rawHex = hex(all);
      out.rawAscii = new TextDecoder().decode(all.subarray(0, 96)).replace(/[^\x20-\x7e]/g, ".");
      try { ws.close(); } catch { /* ignore */ }
      resolve(out);
    };
    const timer = setTimeout(finish, holdMs);
    ws.onopen = () => {
      out.opened = true;
      // Hold-open marker first so the origin's clientBytes counter proves
      // uplink even if VNC chokes on it; then a valid 3.3 version reply.
      const marker = new TextEncoder().encode("UPLINK-TEST-1234");
      tx += marker.length;
      ws.send(marker);
    };
    ws.onmessage = (ev) => {
      const data = ev.data;
      let b: Uint8Array;
      if (typeof data === "string") b = new TextEncoder().encode(data);
      else if (data instanceof ArrayBuffer) b = new Uint8Array(data);
      else { out.firstType = typeof data; return; }
      chunks.push(b);
      const total = chunks.reduce((n, c) => n + c.length, 0);
      if (!sentVersion && total >= 12) {
        sentVersion = true;
        const v = new TextEncoder().encode("RFB 003.003\n");
        tx += v.length;
        ws.send(v);
      }
      if (sentVersion && !sentClientInit && total >= 16) {
        sentClientInit = true;
        tx += 1;
        ws.send(new Uint8Array([1]));
      }
    };
    ws.onerror = () => { out.error = true; };
    ws.onclose = (ev) => {
      clearTimeout(timer);
      out.closed = { code: ev.code, wasClean: ev.wasClean };
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let off = 0;
      for (const c of chunks) { all.set(c, off); off += c.length; }
      out.rxBytes = all.length;
      out.txBytes = tx;
      out.rawHex = hex(all);
      resolve(out);
    };
  });
}

async function health(tag: string) {
  try {
    const r = await fetch(`https://antix-novnc-vm.onrender.com/api/health?probe=wsdig-${tag}&_=${Date.now()}`, { cache: "no-store" });
    return await r.json();
  } catch (e) {
    return { error: String(e) };
  }
}

Deno.serve(async (req: Request) => {
  const want = new URL(req.url).searchParams.get("k");
  if (want !== GUARD) {
    return new Response(JSON.stringify({ error: "guard" }), { status: 403, headers: { "content-type": "application/json" } });
  }

  const SUPA_URL = Deno.env.get("SUPABASE_URL") || "";
  const VAULT = `${SUPA_URL}/functions/v1/novnc-save-vault`;
  const step = new URL(req.url).searchParams.get("step") || "full";
  const out: Record<string, unknown> = { t: new Date().toISOString(), step };

  try {
    const r = await fetch(`${VAULT}/auth-login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "rere@1" }),
    });
    const j = await r.json().catch(() => ({}) as Record<string, unknown>);
    out.login = { status: r.status, ok: j.ok };
    const token = (j as { token?: string }).token;
    if (r.status === 200 && token) {
      if (step === "exec") {
        const cmd = new URL(req.url).searchParams.get("cmd") || "echo missing";
        const er = await fetch("https://antix-novnc-vm.onrender.com/api/exec", {
          method: "POST",
          headers: { "content-type": "application/json", "X-Owner-Token": token },
          body: JSON.stringify({ command: cmd }),
        });
        out.exec = { status: er.status, ...(await er.json().catch(() => ({}))) };
        return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json" } });
      }
      out.rfb = await uplinkProbe(`wss://antix-novnc-vm.onrender.com/websockify?token=${encodeURIComponent(token)}`, 4000);
      out.healthAfter = await health("uplink");
    }
  } catch (e) {
    out.error = String(e);
  }

  return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json" } });
});
