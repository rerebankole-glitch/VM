import test from 'node:test';
import assert from 'node:assert/strict';
import { sendPasteToGuest } from '../app/paste.js';

test('cloud clipboard preserves multiline text without typing or sending keys', async () => {
    const calls = [];
    const cloud = {isRunning: true, sendClipboard: text => calls.push(text)};
    const browser = {isRunning: true, sendText: () => { throw Error('must not type'); }};
    const text = 'echo first\nsudo apt update\n';
    assert.equal(await sendPasteToGuest(text, {novncEngine: cloud, engine: browser}), 'clipboard');
    assert.deepEqual(calls, [text]);
});

test('browser VM only types one line and rejects newlines before sending', async () => {
    const calls = [];
    const engine = {isRunning: true, sendText: async text => calls.push(text)};
    for (const text of ['first\nsecond', 'first\rsecond', 'first\r\nsecond']) {
        await assert.rejects(sendPasteToGuest(text, {engine}), /one line/);
    }
    assert.deepEqual(calls, []);
    assert.equal(await sendPasteToGuest('echo hello', {engine}), 'typed');
    assert.deepEqual(calls, ['echo hello']);
    await assert.rejects(sendPasteToGuest('a', {engine, fusionActive: true}), /Start or resume/);
    await assert.rejects(sendPasteToGuest('', {engine}), /Enter or paste/);
});
