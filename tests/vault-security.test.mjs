import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createHmac } from 'node:crypto';

test('vault rejects anonymous and forged tokens and distinguishes storage outages from missing backups', async () => {
    let handler;
    let configStatus = 200;
    let archiveStatus = 200;
    const cfg = {version:1, saltHex:'11'.repeat(16), passwordHashHex:'22'.repeat(32), secretHex:'33'.repeat(32)};
    const expiry = Date.now() + 60000;
    const sig = createHmac('sha256', Buffer.from(cfg.secretHex, 'hex')).update(`owner:${expiry}`).digest('hex');
    const token = `axtok_${expiry}.${sig}`;
    const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno;
    globalThis.Deno = {env:{get:() => 'configured'}, serve(fn) {handler = fn;}};
    globalThis.fetch = async url => {
        if (String(url).includes('owner-auth/config-v1.json')) {
            return new Response(configStatus === 200 ? JSON.stringify(cfg) : '', {status:configStatus});
        }
        return new Response(archiveStatus === 200 ? new Uint8Array([31,139,8]) : '', {status:archiveStatus});
    };
    try {
        const src = readFileSync('tools/supabase-novnc-vault.ts', 'utf8');
        const js = stripTypeScriptTypes(src, {mode:'strip'});
        await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
        const call = (route, tok) => handler(new Request(`https://vm.test/novnc-save-vault/${route}`, {
            headers:{'X-Save-Key':'axvm_0123456789abcdef', ...(tok ? {'X-Owner-Token':tok} : {})},
        }));
        assert.equal((await call('load')).status, 401);
        assert.equal((await call('load', 'axtok_forged')).status, 401);
        assert.equal((await call('load', token)).status, 200);
        archiveStatus = 404;
        assert.equal((await call('load', token)).status, 404);
        archiveStatus = 503;
        assert.equal((await call('load', token)).status, 502);
        configStatus = 404;
        assert.equal((await call('load', token)).status, 401);
        const verify = await call('auth-verify', token);
        assert.equal((await verify.json()).valid, false);
        configStatus = 503;
        await assert.rejects(() => call('load', token), /configuration unavailable/);
        await assert.rejects(() => call('auth-verify', token), /configuration unavailable/);
    } finally {
        globalThis.fetch = savedFetch;
        globalThis.Deno = savedDeno;
    }
});
