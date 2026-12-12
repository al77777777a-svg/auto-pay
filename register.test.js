'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerCommands } = require('./register');

const makeLog = () => ({
    lines: [],
    log(...args) { this.lines.push(['log', ...args]); },
    error(...args) { this.lines.push(['error', ...args]); },
});
const noWait = async () => {};

test('commands load on the first try', async () => {
    let calls = 0;
    const log = makeLog();
    const ok = await registerCommands(async () => { calls++; }, { log, sleep: noWait });
    assert.equal(ok, true);
    assert.equal(calls, 1);
    assert.ok(log.lines.some((l) => String(l[1]).includes('Commands Loaded Successfully')));
});

test('a failure is reported, not thrown, when there are no retries', async () => {
    const log = makeLog();
    const ok = await registerCommands(async () => { throw new Error('Missing Access'); }, { log, sleep: noWait });
    assert.equal(ok, false);
    assert.ok(log.lines.some((l) => l[0] === 'error'));
});

test('right after the invite it tries again until it works', async () => {
    let calls = 0;
    const waits = [];
    const ok = await registerCommands(
        async () => { if (++calls < 3) throw new Error('Missing Access'); },
        { retries: 5, delayMs: 123, log: makeLog(), sleep: async (ms) => { waits.push(ms); } });
    assert.equal(ok, true);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [123, 123]);
});

test('it gives up after the last retry', async () => {
    let calls = 0;
    const ok = await registerCommands(
        async () => { calls++; throw new Error('nope'); },
        { retries: 2, log: makeLog(), sleep: noWait });
    assert.equal(ok, false);
    assert.equal(calls, 3);
});
