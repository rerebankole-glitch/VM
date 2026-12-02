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
        const panel = readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8');
        assert.match(panel, /button_lclick_command = ".*open-start"/);
        assert.match(panel, /task_active_background_id = 3/);
        assert.match(readFileSync(join(home, '.local/share/win11-inspired/open-start'), 'utf8'), /xdotool key ctrl\+Escape/);
        assert.match(readFileSync(join(home, '.local/share/win11-inspired/start-menu.py'), 'utf8'), /class StartMenu/);
    } finally { rmSync(home, { recursive: true, force: true }); }
});


test('Start menu fallback opens IceWM when Python GTK is missing', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-start-fallback-'));
    try {
        const bin = join(home, 'bin'); mkdirSync(bin);
        const fakePython = join(bin, 'python3');
        const fakeXdotool = join(bin, 'xdotool');
        writeFileSync(fakePython, '#!/bin/sh\nexit 1\n'); chmodSync(fakePython, 0o755);
        writeFileSync(fakeXdotool, '#!/bin/sh\nprintf "%s" "$*" > "$HOME/fallback"\n'); chmodSync(fakeXdotool, 0o755);
        const env = { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` };
        execFileSync('sh', [script, '--setup-only'], { env });
        execFileSync('sh', [join(home, '.local/share/win11-inspired/open-start')], { env });
        assert.equal(readFileSync(join(home, 'fallback'), 'utf8'), 'key ctrl+Escape');
    } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Start menu ships a syntax-valid launcher and guest share includes it', () => {
    execFileSync('python3', ['-c', "import ast, pathlib; ast.parse(pathlib.Path('assets/desktop/start-menu.py').read_text())"]);
    const launcher = readFileSync('assets/desktop/start-menu.py', 'utf8');
    assert.match(launcher, /Gio.AppInfo.get_all/);
    assert.match(launcher, /should_show\(\)/);
    assert.match(launcher, /app.launch\(\[\], None\)/);
    assert.match(launcher, /get_display_name/);
    assert.doesNotMatch(launcher, /shell=True/);
    assert.match(readFileSync('app/app.js', 'utf8'), /"apply-theme.sh", "start-menu.py", "win11-wallpaper.jpg"/);
});


test('Start menu lists real visible applications and launches without a shell', () => {
    const result = execFileSync('python3', ['tests/start-menu-logic.py'], { encoding: 'utf8' });
    assert.match(result, /Start menu logic passed/);
});

test('cloud images bake in GTK appearance tools and a pinned GitHub theme', () => {
    for (const path of ['Dockerfile', '.devcontainer/Dockerfile']) {
        const docker = readFileSync(path, 'utf8');
        for (const pkg of ['lxappearance', 'obconf', 'gtk2-engines-murrine', 'gtk2-engines-pixbuf', 'fonts-inter']) {
            assert.match(docker, new RegExp(`\\b${pkg}\\b`), `${path} must install ${pkg}`);
        }
        assert.match(docker, /https:\/\/github\.com\/vinceliuice\/Fluent-gtk-theme\.git 7a49a464b0188c340101c52965c18190b1c694cf/);
        assert.match(docker, /test -s \/tmp\/themes\/Fluent-Dark\/gtk-3\.0\/gtk\.css/);
        assert.match(docker, /test -s \/tmp\/themes\/Fluent-Dark\/COPYING/);
        assert.match(docker, /COPY --from=fluent-theme \/tmp\/themes\/Fluent-Dark \/usr\/share\/themes\/Fluent-Dark/);
    }
    const start = readFileSync('cloud-vm/start-container.sh', 'utf8');
    assert.match(start, /Appearance \(GTK\).*lxappearance/);
    const app = readFileSync('app/app.js', 'utf8');
    assert.match(app, /sudo and apt installs are blocked at runtime/);
});
