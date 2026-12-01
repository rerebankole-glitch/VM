// One-shot diagnostic: login, then either exec inside the Render container
// (step=exec) or perform a CLEAN full RFB handshake over the live WebSocket
// (version -> security None -> ServerInit) with no garbage bytes, so the
// probe itself never increments Xtigervnc's failure counter.
const GUARD = "b7f3c2a91e6d4f0a8c5e2d7b913f6a04";

function hex(b: Uint8Array): string {
  return Array.from(b.subarray(0, 96)).map((x) => x.toString(16).padStart(2, "0")).join(" ");
}

function fullRfbProbe(url: string, ms: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const out: Record<string, unknown> = { url: url.replace(/token=[^&]+/, "token=<redacted>") };
    let buf = new Uint8Array(0);
    let stage = "wait-banner";
    let rx = 0;
    let tx = 0;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const finish = (extra: Record<string, unknown> = {}) => {
      Object.assign(out, extra, { stage, rxBytes: rx, txBytes: tx });
      try { ws.close(); } catch { /* ignore */ }
      resolve(out);
    };
    const t = setTimeout(() => finish({ result: "timeout" }), ms);
    const send = (b: Uint8Array) => { tx += b.length; ws.send(b); };
    const pump = () => {
      if (stage === "wait-banner" && buf.length >= 12) {
        out.banner = new TextDecoder().decode(buf.subarray(0, 12));
        buf = buf.subarray(12);
        // Reply with the version the server offered (3.8 or lower).
        const offered = out.banner === "RFB 003.008\n" ? "RFB 003.008\n"
          : out.banner === "RFB 003.007\n" ? "RFB 003.007\n" : "RFB 003.003\n";
        send(new TextEncoder().encode(offered));
        stage = "wait-security";
      }
      if (stage === "wait-security" && buf.length >= 2) {
        const n = buf[0];
        if (n === 0) {
          // 3.3 style: u32 security type follows directly (0 = failed + reason)
          if (buf.length < 5) return;
          const reasonLen = (buf[1] << 24 | buf[2] << 16 | buf[3] << 8 | buf[4]) >>> 0;
          finish({ result: "REJECTED", reason: new TextDecoder().decode(buf.subarray(5, 5 + Math.min(reasonLen, 80))) });
          return;
        }
        if (buf.length < 1 + n) return;
        out.securityTypes = Array.from(buf.subarray(1, 1 + n));
        buf = buf.subarray(1 + n);
        send(new Uint8Array([1])); // None
        stage = "wait-secresult";
      }
      if (stage === "wait-secresult" && buf.length >= 4) {
        out.securityResult = (buf[0] << 24 | buf[1] << 16 | buf[2] << 8 | buf[3]) >>> 0;
        buf = buf.subarray(4);
        send(new Uint8Array([1])); // ClientInit shared
        stage = "wait-serverinit";
      }
      if (stage === "wait-serverinit" && buf.length >= 24) {
        const nameLen = (buf[20] << 24 | buf[21] << 16 | buf[22] << 8 | buf[23]) >>> 0;
        if (nameLen > 1024) { finish({ result: "FAIL", error: `bogus nameLen ${nameLen}`, rawHex: hex(buf) }); return; }
        if (buf.length < 24 + nameLen) return;
        out.serverInit = {
          width: (buf[0] << 8) | buf[1],
          height: (buf[2] << 8) | buf[3],
          bpp: buf[4],
          trueColor: buf[7],
          name: new TextDecoder().decode(buf.subarray(24, 24 + nameLen)),
        };
        stage = "handshake-complete";
        clearTimeout(t);
        out.result = "FULL_HANDSHAKE_OK";
        setTimeout(() => finish({}), 1200); // confirm the link stays up
      }
    };
    ws.onopen = () => { out.opened = true; };
    ws.onmessage = (ev) => {
      const data = ev.data;
      let b: Uint8Array;
      if (typeof data === "string") b = new TextEncoder().encode(data);
      else if (data instanceof ArrayBuffer) b = new Uint8Array(data);
      else return;
      rx += b.length;
      const next = new Uint8Array(buf.length + b.length);
      next.set(buf);
      next.set(b, buf.length);
      buf = next;
      pump();
    };
    ws.onerror = () => { out.error = true; };
    ws.onclose = (ev) => {
      clearTimeout(t);
      out.closed = { code: ev.code, reason: ev.reason, wasClean: ev.wasClean };
      finish({});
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
    if (step === "login") {
      return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json" } });
    }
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
      out.rfb = await fullRfbProbe(`wss://antix-novnc-vm.onrender.com/websockify?token=${encodeURIComponent(token)}`, 12000);
      out.healthAfter = await health("clean");
    }
  } catch (e) {
    out.error = String(e);
  }

  return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json" } });
});
