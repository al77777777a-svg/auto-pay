'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('./store');
const { giveBuyerRole, sendDailyReport } = require('./rewards');

test('the buyer gets the role', async () => {
    const added = [];
    const client = { guilds: { fetch: async () => ({ members: { fetch: async () => ({ roles: { add: async (r) => added.push(r) } }) } }) } };
    assert.equal(await giveBuyerRole('u1', { client, config: { GUILD_ID: 'g', BUYER_ROLE_ID: 'r' } }), true);
    assert.deepEqual(added, ['r']);
});

test('daily report: one per day, with the sales of that UAE day', async () => {
    const store = new Store(null);
    const order = store.createOrder({ amountMinor: 1899, currency: 'SAR', itemKey: 'nitro', buyerId: 'u1' });
    store.confirmOrder(order.id, 'auto');
    order.confirmedAt = '2026-12-30T10:00:00Z';
    const sent = [];
    const ctx = { store, config: { OWNER_ID: 'o', DAILY_REPORT_TIME: '23:59' }, client: { users: { fetch: async () => ({ send: async (p) => sent.push(p) }) } } };
    await sendDailyReport(ctx, Date.parse('2026-12-30T08:00:00Z')); // first run
    assert.equal(sent.length, 0);
    await sendDailyReport(ctx, Date.parse('2026-12-30T19:59:30Z')); // 23:59 UAE
    await sendDailyReport(ctx, Date.parse('2026-12-30T20:05:00Z'));
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /18\.99 SAR/);
    assert.equal(sent[0].files.length, 1);
});
