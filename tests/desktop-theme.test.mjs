import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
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
        const basePanel = readFileSync(join(home, '.config/tint2/win11-base.tint2rc'), 'utf8');
        assert.match(basePanel, /strut_policy = follow_size/);
        assert.match(basePanel, /panel_items = FSPC/);
        assert.match(basePanel, /open-flyout" quick/);
        assert.match(basePanel, /open-flyout" calendar/);
        assert.match(readFileSync(join(home, '.local/share/win11-inspired/flyouts.py'), 'utf8'), /class Flyout/);
        assert.match(readFileSync(join(home, '.icewm/preferences'), 'utf8'), /KeyWinTileLeft="Super\+Left"/);
        const panel = readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8');
        assert.match(panel, /button_lclick_command = ".*open-start"/);
        assert.match(panel, /panel_items = PPP?LT/);
        assert.match(panel, /button_tooltip = Search apps/);
        assert.match(panel, /task_active_background_id = 3/);
        assert.match(panel, /task_background_id = 4/);
        assert.match(panel, /task_urgent_background_id = 5/);
        assert.match(panel, /task_iconified_background_id = 6/);
        assert.match(panel, /mouse_middle = none/);
        assert.match(panel, /mouse_scroll_down = next_task/);
        assert.match(panel, /panel_size = 52% 48/);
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
    assert.match(readFileSync('app/app.js', 'utf8'), /"apply-theme.sh", "start-menu.py", "flyouts.py", "win11-wallpaper.jpg"/);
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


test('themed snap bindings never overwrite custom IceWM bindings', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-keys-'));
    try {
        mkdirSync(join(home, '.icewm'));
        writeFileSync(join(home, '.icewm/preferences'), 'KeyWinTileLeft="Ctrl+Alt+F8"\nModSuperIsCtrlAlt=1\n');
        const env = { ...process.env, HOME: home, PATH: '/usr/bin:/bin' };
        for (let n = 0; n < 2; n++) execFileSync('sh', [script, '--setup-only'], {env});
        const prefs = readFileSync(join(home, '.icewm/preferences'), 'utf8');
        assert.match(prefs, /KeyWinTileLeft="Ctrl\+Alt\+F8"/);
        assert.doesNotMatch(prefs, /KeyWinTileLeft="Super\+Left"/);
        assert.match(prefs, /ModSuperIsCtrlAlt=1/);
        assert.equal((prefs.match(/KeyWinTileRight=/g) || []).length, 1);
    } finally { rmSync(home, {recursive:true, force:true}); }
});

test('flyout helpers use real status and available executables', () => {
    const result = execFileSync('python3', ['tests/flyouts-logic.py'], {encoding:'utf8'});
    assert.match(result, /Flyout logic passed/);
});

test('fresh GTK defaults are only installed when Fluent exists and never overwrite user settings', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-gtk-defaults-'));
    try {
        const themes = join(home, 'themes', 'Fluent-Dark');
        mkdirSync(join(themes, 'gtk-2.0'), {recursive: true});
        mkdirSync(join(themes, 'gtk-3.0'), {recursive: true});
        writeFileSync(join(themes, 'gtk-2.0', 'gtkrc'), 'test');
        writeFileSync(join(themes, 'gtk-3.0', 'gtk.css'), 'test');
        const env = { ...process.env, HOME: home, GTK_THEME_ROOT: join(home, 'themes'), PATH:'/usr/bin:/bin' };
        execFileSync('sh', [script, '--setup-only'], {env});
        const gtk3 = join(home, '.config/gtk-3.0/settings.ini');
        assert.match(readFileSync(gtk3, 'utf8'), /gtk-theme-name=Fluent-Dark/);
        assert.match(readFileSync(join(home, '.gtkrc-2.0'), 'utf8'), /Fluent-Dark/);
        writeFileSync(gtk3, '[Settings]\ngtk-theme-name=MyChoice\n');
        writeFileSync(join(home, '.gtkrc-2.0'), 'my own settings\n');
        execFileSync('sh', [script, '--setup-only'], {env});
        assert.match(readFileSync(gtk3, 'utf8'), /MyChoice/);
        assert.equal(readFileSync(join(home, '.gtkrc-2.0'), 'utf8'), 'my own settings\n');
        const iconRoot = join(home, '.local/share/win11-inspired');
        for (const name of ['icon-files.svg', 'icon-terminal.svg', 'icon-settings.svg', 'quick.svg', 'search.svg']) {
            execFileSync('python3', ['-c', 'import sys, xml.etree.ElementTree as ET; ET.parse(sys.argv[1])', join(iconRoot, name)]);
        }
    } finally {rmSync(home, {recursive: true, force: true});}
});

test('browser launcher uses a real installed browser and preserves argument boundaries', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-browser-'));
    try {
        const bin = join(home, 'bin'); mkdirSync(bin);
        const fake = join(bin, 'firefox-esr');
        writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/browser-args"\n');
        chmodSync(fake, 0o755);
        const env = {...process.env, HOME:home, PATH:`${bin}:/usr/bin:/bin`};
        execFileSync('sh', [script, '--setup-only'], {env});
        const base = join(home, '.local/share/win11-inspired');
        assert.match(readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8'), /launcher_item_app = .*browser\.desktop/);
        assert.match(readFileSync(join(base, 'browser.desktop'), 'utf8'), /Name=Browser/);
        execFileSync('sh', [join(base, 'launch-browser'), 'https://example.org/a b'], {env});
        assert.equal(readFileSync(join(home, 'browser-args'), 'utf8'), 'https://example.org/a b\n');
    } finally {rmSync(home, {recursive:true, force:true});}
});

test('desktop hotkeys and open-in-terminal action preserve existing user configuration', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-hotkeys-'));
    try {
        const bin = join(home, 'bin'); mkdirSync(bin);
        for (const cmd of ['pcmanfm', 'lxappearance']) {
            const path = join(bin, cmd); writeFileSync(path, '#!/bin/sh\n'); chmodSync(path, 0o755);
        }
        const term = join(bin, 'lxterminal');
        writeFileSync(term, '#!/bin/sh\npwd > "$HOME/terminal-cwd"\n'); chmodSync(term, 0o755);
        mkdirSync(join(home, '.icewm'));
        writeFileSync(join(home, '.icewm/keys'), 'key "Super+e" user-file-manager\nkey "Alt+x" something\n');
        const env = {...process.env, HOME:home, PATH:`${bin}:/usr/bin:/bin`};
        execFileSync('sh', [script, '--setup-only'], {env});
        execFileSync('sh', [script, '--setup-only'], {env});
        const keys = readFileSync(join(home, '.icewm/keys'), 'utf8');
        assert.match(keys, /key "Super\+e" user-file-manager/);
        assert.equal((keys.match(/key "Super\+e"/g) || []).length, 1);
        assert.match(keys, /key "Super\+i" lxappearance/);
        assert.match(keys, /key "Alt\+x" something/);
        assert.match(readFileSync(join(home, '.local/share/win11-inspired/backup/keys'), 'utf8'), /user-file-manager/);
        const action = join(home, '.local/share/file-manager/actions/win11-open-terminal.desktop');
        assert.match(readFileSync(action, 'utf8'), /MimeTypes=inode\/directory/);
        const target = join(home, 'directory with spaces'); mkdirSync(target);
        execFileSync('sh', [join(home, '.local/share/win11-inspired/launch-terminal'), target], {env});
        assert.equal(readFileSync(join(home, 'terminal-cwd'), 'utf8').trim(), target);
        writeFileSync(action, 'my own action');
        execFileSync('sh', [script, '--setup-only'], {env});
        assert.equal(readFileSync(action, 'utf8'), 'my own action');
    } finally {rmSync(home, {recursive:true, force:true});}
});


test('no browser launcher is pinned when no supported browser is installed', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-no-browser-'));
    try {
        const bin = join(home, 'bin'); mkdirSync(bin);
        // A controlled PATH ensures this test is independent of CI browser packages.
        for (const tool of ['id', 'dirname', 'mkdir', 'cp', 'cat', 'touch', 'sed', 'grep', 'chmod']) {
            symlinkSync(`/usr/bin/${tool}`, join(bin, tool));
        }
        const env = {...process.env, HOME:home, PATH:bin};
        execFileSync('/bin/sh', [script, '--setup-only'], {env});
        const panel = readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8');
        assert.doesNotMatch(panel, /launcher_item_app = .*browser\.desktop/);
        assert.match(readFileSync(join(home, '.config/tint2/win11-base.tint2rc'), 'utf8'), /panel_items = FSPC\s*$/m);
    } finally {rmSync(home, {recursive:true, force:true});}
});


test('show desktop only appears with IceWM control and toggles reported state safely', () => {
    const home = mkdtempSync(join(tmpdir(), 'desktop-toggle-'));
    try {
        const bin = join(home, 'bin'); mkdirSync(bin);
        const fake = join(bin, 'icesh');
        writeFileSync(fake, `#!/bin/sh
if [ "$#" = 1 ]; then cat "$HOME/state"; else printf "%s\n" "$*" > "$HOME/result"; fi
`); chmodSync(fake, 0o755);
        const env = {...process.env, HOME:home, PATH:`${bin}:/usr/bin:/bin`};
        execFileSync('sh', [script, '--setup-only'], {env});
        const base = join(home, '.local/share/win11-inspired');
        const panel = readFileSync(join(home, '.config/tint2/win11-base.tint2rc'), 'utf8');
        assert.match(panel, /panel_items = FSPCP/);
        assert.match(panel, /button_lclick_command = ".*show-desktop"/);
        const center = readFileSync(join(home, '.config/tint2/win11-center.tint2rc'), 'utf8');
        assert.match(center, /panel_items = PPPLT/);
        assert.match(center, /button_lclick_command = icesh windowlist/);
        for (const [state, target] of [['desktop 0', 'desktop 1'], ['desktop 1', 'desktop 0']]) {
            writeFileSync(join(home, 'state'), state);
            execFileSync('sh', [join(base, 'show-desktop')], {env});
            assert.equal(readFileSync(join(home, 'result'), 'utf8').trim(), target);
        }
        writeFileSync(join(home, 'state'), 'unknown');
        assert.throws(() => execFileSync('sh', [join(base, 'show-desktop')], {env}));
        assert.equal(readFileSync(join(home, 'result'), 'utf8').trim(), 'desktop 0');
    } finally {rmSync(home, {recursive:true, force:true});}
});
