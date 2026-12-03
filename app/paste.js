/** Send text without ever submitting a command or synthesizing a paste key. */
export async function sendPasteToGuest(text, { novncEngine, engine, fusionActive = false } = {}) {
    if (typeof text !== 'string' || !text) throw new Error('Enter or paste text first.');
    if (text.length > 1000000) throw new Error('Text is too long (limit: 1,000,000 characters).');
    if (novncEngine?.isRunning) {
        novncEngine.sendClipboard(text);
        return 'clipboard';
    }
    if (!fusionActive && engine?.isRunning) {
        // PS/2 typing is not a clipboard. Newlines would press Enter and could
        // immediately execute commands; require the user to send one line.
        if (/[\r\n]/.test(text)) {
            throw new Error('Browser VM typing is limited to one line; newlines could run terminal commands. Send one line at a time.');
        }
        await engine.sendText(text);
        return 'typed';
    }
    throw new Error('Start or resume a supported VM first.');
}
