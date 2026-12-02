import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const script = resolve('assets/desktop/apply-theme.sh');

test('theme setup keeps IceWM fallback, backups and an idempotent startup', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-theme-'));
    try {
        mkdirSync(join(home, '.icewm'));
        writeFileSync(join(home, '.icewm/preferences'), 'WorkspaceNames="Existing"\nShowTaskBar=1\n');
        const env = { ...process.env, HOME: home, PATH: '/usr/bin:/bin' };
        execFileSync('sh', [script, '--setup-only'], { env });
        execFileSync('sh', [script, '--setup-only'], { env });
        const prefs = readFileSync(join(home, '.icewm/preferences'), 'utf8');
        assert.match(prefs, /WorkspaceNames="Existing"/);
        assert.match(prefs, /ShowTaskBar=1/);
        assert.equal((prefs.match(/BEGIN win11-inspired/g) || []).length, 1);
        assert.equal((readFileSync(join(home, '.icewm/startup'), 'utf8').match(/# win11-inspired startup/g) || []).length, 1);
        assert.match(readFileSync(join(home, '.local/share/win11-inspired/backup/preferences'), 'utf8'), /WorkspaceNames="Existing"/);
        assert.match(readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8'), /panel_shrink = 1/);
    } finally { rmSync(home, { recursive: true, force: true }); }
});

test('theme enables centered panel only when its required tools exist', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-theme-tools-'));
    try {
        const bin = join(home, 'bin'); mkdirSync(bin);
        for (const tool of ['tint2', 'xdotool']) {
            const file = join(bin, tool); writeFileSync(file, '#!/bin/sh\nexit 0\n'); chmodSync(file, 0o755);
        }
        execFileSync('sh', [script, '--setup-only'], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
        assert.match(readFileSync(join(home, '.icewm/preferences'), 'utf8'), /ShowTaskBar=0/);
        assert.match(readFileSync(join(home, '.config/tint2/win11-base.tint2rc'), 'utf8'), /strut_policy = follow_size/);
        assert.match(readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8'), /button_lclick_command = xdotool key ctrl\+Escape/);
    } finally { rmSync(home, { recursive: true, force: true }); }
});
