'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('./store');
const { verifyProof, fingerprintOf } = require('./verify');
const { quantityModal, readQuantity } = require('./quantity');
const autoBuy = require('./autoBuy');

const config = { PAYMENT_RECEIVER: 'Mn9or', PAYMENT_TZ_OFFSET: 4, PROOF_MAX_AGE_MIN: 30 };
const now = Date.parse('2026-12-24T17:25:00Z'); // 21:25 UAE, 20:25 Saudi
const order = { amountMinor: 1899, currency: 'SAR', createdAt: '2026-12-24T17:15:00Z' };
const data = (over = {}) => ({
    screen_type: 'web_receipt', is_payment_screen: true, status_success: true, receiver: 'Mn9or',
    amount: 18.99, fees: 1.63, total: 20.62, currency: 'AED', datetime: '2026-12-24 21:21:37',
    domain: 'pay.ziina.com', confidence: 'high', tamper_signs: [], ...over,
});
const check = (over, opts = {}) => verifyProof(data(over), order, config, { now, ...opts });

test('UAE and Saudi phone clocks are both accepted', () => {
    assert.equal(check().ok, true);
    assert.equal(check({ datetime: '2026-12-24 20:21:37' }).ok, true);
});

test('a strange time is never a rejection: staff decide', () => {
    const v = check({ datetime: '2026-12-24 12:07:49' });
    assert.equal(v.ok, false);
    assert.equal(v.manual, true);
});

test('wrong price or wrong receiver is rejected; a nearly right name goes to staff', () => {
    assert.equal(check({ amount: 3.99, total: 5.17, fees: 1.18 }).manual, false);
    assert.equal(check({ receiver: 'Ahmed' }).manual, false);
    const close = check({ receiver: 'Mn8or' });
    assert.deepEqual([close.ok, close.manual], [false, true]);
});

test('the same payment opened on another timezone is still a duplicate', () => {
    const used = new Set([fingerprintOf(data())]);
    const v = check({ datetime: '2026-12-24 20:21:37' }, { isDuplicate: (f) => used.has(f) });
    assert.ok(v.reasons.includes('duplicate'));
});

test('ticket numbers continue after 99 and never go back', async () => {
    const store = new Store(null, { startNumber: 100 });
    assert.equal(store.nextOrderSeq(), 100);
    const channels = new Map([['a', { name: '✅-طلب-شراء-140' }], ['b', { name: 'general' }]]);
    await autoBuy.recoverOrderNumber({
        store, config: { GUILD_ID: 'g' },
        client: { guilds: { fetch: async () => ({ channels: { fetch: async () => channels } }) } },
    });
    assert.equal(store.nextOrderSeq(), 141);
});

test('quantity window: Arabic digits work, more than the stock is refused', () => {
    const item = { name: 'Nitro', codes: ['a', 'b', 'c'] };
    assert.ok(quantityModal('x:nitro', item).toJSON());
    const answer = (v) => readQuantity({ fields: { getTextInputValue: () => v } }, 3);
    assert.deepEqual([answer('٢'), answer('4'), answer('0'), answer('x')], [2, null, null, null]);
});

test('app "Money sent!" screen: confirmed at once, but the same one cropped again is a duplicate', () => {
    const app = { screen_type: 'app_sent', datetime: null, fees: null, total: 18.99, domain: null, phone_clock: '4:41', phone_battery: 7 };
    const on = { ...config, APP_AUTO_CONFIRM: true };
    const first = verifyProof(data(app), order, on, { now });
    assert.equal(first.ok, true);
    const again = verifyProof(data(app), order, on, { now, isDuplicate: (f) => f === first.fingerprint });
    assert.deepEqual(again.reasons, ['duplicate']);
    assert.equal(verifyProof(data({ ...app, phone_clock: null }), order, on, { now }).manual, true);
    assert.equal(verifyProof(data({ ...app, amount: 3.99 }), order, on, { now }).ok, false);
});
