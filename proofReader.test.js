'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReader, parseJsonAnswer, normalizeAnswer, splitList } = require('./proofReader');

const GOOD = { screen_type: 'web_receipt', is_payment_screen: true, status_success: true, receiver: 'Mn9or', amount: '30.00', fees: 1.96, total: '31.96', currency: 'aed', datetime: '2026-12-06 13:56:26', domain: 'pay.ziina.com', confidence: 'high', tamper_signs: [] };
const gemini = (obj) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });
const groq = (obj) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '```json\n' + JSON.stringify(obj) + '\n```' } }] }) });
const fail = (status) => ({ ok: false, status, json: async () => ({}) });
const quiet = { warn() {}, log() {} };
const img = Buffer.from('png');

test('helpers: list splitting, fenced JSON, type cleaning', () => {
    assert.deepEqual(splitList('a, b\nc ; d'), ['a', 'b', 'c', 'd']);
    assert.deepEqual(parseJsonAnswer('```json\n{"a":1}\n```'), { a: 1 });
    assert.throws(() => parseJsonAnswer('sorry I cannot'));
    const n = normalizeAnswer(GOOD);
    assert.equal(n.amount, 30);
    assert.equal(n.total, 31.96);
    assert.equal(n.currency, 'AED');
    assert.equal(n.is_payment_screen, true);
    const bad = normalizeAnswer({ is_payment_screen: 'yes', confidence: 'maybe', screen_type: 'x', amount: 'abc' });
    assert.deepEqual([bad.is_payment_screen, bad.confidence, bad.screen_type, bad.amount], [false, 'low', 'other', null]);
});

test('Gemini answers; the picture and the key are sent correctly', async () => {
    const calls = [];
    const read = createReader({ GEMINI_API_KEYS: 'k1' }, { log: quiet, fetchImpl: async (url, opts) => { calls.push({ url, opts }); return gemini(GOOD); } });
    const r = await read(img, 'image/png');
    assert.equal(r.provider, 'gemini');
    assert.equal(r.data.receiver, 'Mn9or');
    assert.match(calls[0].url, /gemini-3\.5-flash:generateContent$/);
    assert.equal(calls[0].opts.headers['x-goog-api-key'], 'k1');
    assert.equal(JSON.parse(calls[0].opts.body).contents[0].parts[1].inline_data.data, img.toString('base64'));
});

test('rate limit (429) on a key -> next model, next key, then Groq', async () => {
    const seen = [];
    const read = createReader({ GEMINI_API_KEYS: 'g1,g2', GROQ_API_KEYS: 'q1' }, {
        log: quiet,
        fetchImpl: async (url, opts) => {
            seen.push(url.includes('groq') ? 'groq' : url.match(/models\/([^:]+)/)[1] + ':' + opts.headers['x-goog-api-key']);
            return url.includes('groq') ? groq(GOOD) : fail(429);
        },
    });
    const r = await read(img);
    assert.equal(r.provider, 'groq');
    assert.deepEqual(seen, ['gemini-3.5-flash:g1', 'gemini-3.5-flash-lite:g1', 'gemini-3.5-flash:g2', 'gemini-3.5-flash-lite:g2', 'groq']);
});

test('keys are used in turn (round-robin)', async () => {
    const used = [];
    const read = createReader({ GEMINI_API_KEYS: 'a,b,c', GEMINI_MODELS: 'm' }, { log: quiet, fetchImpl: async (u, o) => { used.push(o.headers['x-goog-api-key']); return gemini(GOOD); } });
    for (let i = 0; i < 4; i++) await read(img);
    assert.deepEqual(used, ['a', 'b', 'c', 'a']);
});

test('a refused key (403) is skipped from then on', async () => {
    const used = [];
    const read = createReader({ GEMINI_API_KEYS: 'bad,good', GEMINI_MODELS: 'm' }, {
        log: quiet,
        fetchImpl: async (u, o) => { const k = o.headers['x-goog-api-key']; used.push(k); return k === 'bad' ? fail(403) : gemini(GOOD); },
    });
    await read(img); await read(img); await read(img);
    assert.equal(used.filter((k) => k === 'bad').length, 1);
});

test('bad JSON from the AI -> tries the next one; everything fails -> clear error', async () => {
    const read = createReader({ GEMINI_API_KEYS: 'a', GEMINI_MODELS: 'm1,m2' }, { log: quiet, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'no json here' }] } }] }) }) });
    await assert.rejects(read(img), /could not read the picture/);
});

test('big picture skips Groq; no keys at all -> error', async () => {
    const calls = [];
    const read = createReader({ GROQ_API_KEYS: 'q' }, { log: quiet, fetchImpl: async (u) => { calls.push(u); return groq(GOOD); } });
    await assert.rejects(read(Buffer.alloc(4 * 1024 * 1024)), /too big/);
    assert.equal(calls.length, 0);
    await assert.rejects(createReader({}, { log: quiet })(img), /no AI key/);
});
