'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, splitCodes, keyOf } = require('./store');

test('splitCodes: spaces, new lines and commas', () => {
    assert.deepEqual(splitCodes('https://a.gg/1  https://a.gg/2\nhttps://a.gg/3,https://a.gg/4'),
        ['https://a.gg/1', 'https://a.gg/2', 'https://a.gg/3', 'https://a.gg/4']);
    assert.deepEqual(splitCodes('  '), []);
});

test('stock: add, skip duplicates, take one by one, empty -> null', () => {
    const s = new Store(null);
    assert.deepEqual(s.addStock('Nitro', ['a', 'b', 'a']).added, 2);
    assert.equal(s.addStock('nitro', ['b', 'c']).added, 1); // same item (case does not matter)
    assert.deepEqual(s.listItems(), [{ key: 'nitro', name: 'Nitro', stock: 3, priceMinor: null, currency: 'SAR' }]);
    assert.deepEqual(s.takeCode('NITRO'), { code: 'a', left: 2 });
    assert.deepEqual(s.takeCode('nitro'), { code: 'b', left: 1 });
    assert.deepEqual(s.takeCode('nitro'), { code: 'c', left: 0 });
    assert.equal(s.takeCode('nitro'), null);
    assert.equal(s.takeCode('unknown'), null);

    // Adding stock by display name when store key differs must update the existing item, not create a duplicate
    s.data.items['promo_key'] = { name: 'Nitro Promo ( 3 Months )', codes: [], priceMinor: 599, currency: 'SAR' };
    s.addStock('Nitro Promo ( 3 Months )', ['L1', 'L2']);
    assert.deepEqual(s.getItem('promo_key').codes, ['L1', 'L2']);
    assert.equal(Object.keys(s.data.items).length, 2);
});

test('returnCode puts the link back first', () => {
    const s = new Store(null);
    s.addStock('nitro', ['a', 'b']);
    const { code } = s.takeCode('nitro');
    s.returnCode('nitro', code);
    assert.equal(s.takeCode('nitro').code, 'a');
});

test('findItemInText: finds the item written next to the price', () => {
    const s = new Store(null);
    s.addStock('nitro', ['x']);
    s.addStock('nitro basic', ['y']);
    s.addStock('نيترو', ['z']);
    assert.equal(s.findItemInText('#50 Nitro').key, 'nitro');
    assert.equal(s.findItemInText('#20 nitro basic please').key, 'nitro basic'); // longest name wins
    assert.equal(s.findItemInText('#30 نيترو').key, 'نيترو');
    assert.equal(s.findItemInText('#50'), null);
});

test('order: confirm works once only', () => {
    const s = new Store(null);
    const order = s.createOrder({ channelId: '1', buyerId: '2', itemKey: 'Nitro', amountMinor: 5000, currency: 'AED' });
    assert.equal(order.status, 'pending');
    assert.equal(order.itemKey, 'nitro');
    const first = s.confirmOrder(order.id, 'staff1');
    assert.equal(first.ok, true);
    assert.equal(first.order.status, 'paid');
    assert.equal(first.order.confirmedBy, 'staff1');
    const second = s.confirmOrder(order.id, 'staff2');
    assert.deepEqual([second.ok, second.reason], [false, 'already']);
    assert.equal(s.getOrder(order.id).confirmedBy, 'staff1');
    assert.equal(s.confirmOrder('nope', 'x').reason, 'missing');
});

test('tickets: remembers who opened the ticket', () => {
    const s = new Store(null);
    s.setTicket('chan', 'user');
    assert.equal(s.getTicket('chan').ownerId, 'user');
    assert.equal(s.getTicket('other'), null);
});

test('file: saved and loaded again, no temp file left behind', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
    const file = path.join(dir, 'data', 'store.json');
    const a = new Store(file);
    a.addStock('nitro', ['a', 'b']);
    const order = a.createOrder({ channelId: '1', amountMinor: 100, currency: 'AED' });
    const b = new Store(file);
    assert.equal(b.listItems()[0].stock, 2);
    assert.equal(b.getOrder(order.id).status, 'pending');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['store.json']);
});

test('file: a broken file is kept as a copy, not overwritten silently', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
    const file = path.join(dir, 'store.json');
    fs.writeFileSync(file, '{ not json');
    const originalError = console.error;
    console.error = () => {};
    try {
        const s = new Store(file);
        assert.deepEqual(s.listItems(), []);
    } finally { console.error = originalError; }
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('store.json.broken-')));
});

test('keyOf', () => assert.equal(keyOf('  Nitro   Basic '), 'nitro basic'));

test('price: set, shown in the list, unknown item -> null', () => {
    const s = new Store(null);
    s.addStock('Nitro Promo', ['a']);
    assert.equal(s.setPrice('nitro promo', 1899, 'AED').priceMinor, 1899);
    assert.equal(s.setPrice('nothing', 1, 'AED'), null);
    assert.deepEqual(s.listItems()[0], { key: 'nitro promo', name: 'Nitro Promo', stock: 1, priceMinor: 1899, currency: 'AED' });
});

test('pending orders: newest first, only that buyer, cancelled when a new one starts', () => {
    const s = new Store(null);
    const a = s.createOrder({ channelId: 'c', buyerId: 'u1', itemKey: 'nitro', amountMinor: 1, currency: 'AED', source: 'auto' });
    a.createdAt = '2026-01-01T00:00:00.000Z';
    const b = s.createOrder({ channelId: 'c', buyerId: 'u1', itemKey: 'nitro', amountMinor: 2, currency: 'AED', source: 'auto' });
    assert.equal(s.pendingOrderFor('c', 'u1').id, b.id);
    assert.equal(s.pendingOrderFor('c', 'someone-else'), null);
    s.cancelPending('c');
    assert.equal(s.pendingOrderFor('c', 'u1'), null);
    assert.equal(s.getOrder(a.id).status, 'cancelled');
});

test('proofs: a fingerprint or an image hash can be used once, and it survives a restart', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
    const file = path.join(dir, 'store.json');
    const s = new Store(file);
    assert.equal(s.isProofUsed({ fingerprint: 'f1', hash: 'h1' }), false);
    s.recordProof({ fingerprint: 'f1', hash: 'h1' });
    assert.equal(s.isProofUsed({ fingerprint: 'f1' }), true);
    assert.equal(s.isProofUsed({ hash: 'h1' }), true);
    assert.equal(s.isProofUsed({ fingerprint: 'f2', hash: 'h2' }), false);
    assert.equal(new Store(file).isProofUsed({ fingerprint: 'f1' }), true);
});

test('attempts counter and order message id', () => {
    const s = new Store(null);
    const o = s.createOrder({ channelId: 'c', amountMinor: 1, currency: 'AED' });
    assert.equal(s.bumpAttempts(o.id), 1);
    assert.equal(s.bumpAttempts(o.id), 2);
    s.setOrderMessage(o.id, 'm1');
    assert.equal(s.getOrder(o.id).messageId, 'm1');
});
