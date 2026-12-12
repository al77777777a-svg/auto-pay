'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyProof, parseScreenTime, sameReceiver, fingerprintOf } = require('./verify');

// what the AI reads from the real Ziina "paid" page the owner sent (Mn9or, 30.00 + 1.96 fees = 31.96, 2026/12/6 13:56:26)
const REAL = {
    is_payment_screen: true, status_success: true, receiver: 'Mn9or',
    amount: 30, fees: 1.96, total: 31.96, currency: 'AED',
    datetime: '2026-12-06 13:56:26', reference: null, confidence: 'high', tamper_signs: [],
    screen_type: 'web_receipt', domain: 'pay.ziina.com',
};
// the app's "Money sent!" screen the owner also sent: Mn9or received 18.99, Total AED 18.99, no date, no time
const APP = {
    screen_type: 'app_sent', is_payment_screen: true, status_success: true, receiver: 'Mn9or',
    amount: 18.99, fees: null, total: 18.99, currency: 'AED', datetime: null, domain: null,
    reference: null, confidence: 'high', tamper_signs: [],
};
const CONFIG = { PAYMENT_RECEIVER: 'Mn9or', PAYMENT_TZ_OFFSET: 4, PROOF_MAX_AGE_MIN: 30 };
const PAID_AT = Date.UTC(2026, 11, 6, 9, 56, 26); // 13:56:26 at UTC+4
const order = (over = {}) => ({ amountMinor: 3000, currency: 'AED', createdAt: new Date(PAID_AT - 2 * 60000).toISOString(), ...over });
const at = (minutesAfter) => ({ now: PAID_AT + minutesAfter * 60000 });

test('the real screenshot passes when it is fresh and the invoice is 30 AED', () => {
    const r = verifyProof(REAL, order(), CONFIG, at(3));
    assert.deepEqual(r.reasons, []);
    assert.equal(r.ok, true);
    assert.equal(r.paidAt, PAID_AT);
    assert.equal(r.fingerprint, 'mn9or|3196|2026-12-06 13:56:26');
});

test('time zone: 13:56:26 at UTC+4 is 09:56:26 UTC', () => {
    assert.equal(parseScreenTime('2026/12/6 13:56:26', 4), PAID_AT);
    assert.equal(parseScreenTime('2026-12-06 13:56', 4), PAID_AT - 26000);
    assert.equal(parseScreenTime('garbage', 4), null);
    assert.equal(parseScreenTime('2026-13-06 13:56:26', 4), null);
});

test('wrong amount is rejected (29 or 31 or the total instead of the price)', () => {
    for (const amount of [29, 31, 31.96, 300]) {
        const r = verifyProof({ ...REAL, amount, total: amount + 1.96 }, order(), CONFIG, at(3));
        assert.ok(r.reasons.includes('amount'), `amount ${amount}`);
    }
});

test('numbers that do not add up are rejected (edited screenshot)', () => {
    const r = verifyProof({ ...REAL, total: 99.96 }, order(), CONFIG, at(3));
    assert.deepEqual(r.reasons, ['total']);
});

test('receiver: OCR slip of one letter is fine, a different name is not', () => {
    assert.equal(sameReceiver('Mn9or', 'Mn9or'), true);
    assert.equal(sameReceiver('mn9or ', 'Mn9or'), true);
    assert.equal(sameReceiver('Mngor', 'Mn9or'), true);   // 9 read as g
    assert.equal(sameReceiver('Ahmed', 'Mn9or'), false);
    assert.equal(sameReceiver('', 'Mn9or'), false);
    assert.equal(sameReceiver('Ab', 'Ac'), false);          // short names must match exactly
    assert.ok(verifyProof({ ...REAL, receiver: 'Someone' }, order(), CONFIG, at(3)).reasons.includes('receiver'));
});

test('currency must match the invoice', () => {
    assert.ok(verifyProof({ ...REAL, currency: 'SAR' }, order(), CONFIG, at(3)).reasons.includes('currency'));
});

test('time: too old, before the invoice, in the future, missing', () => {
    assert.ok(verifyProof(REAL, order(), CONFIG, at(31)).reasons.includes('time_old'));
    assert.equal(verifyProof(REAL, order(), CONFIG, at(29)).ok, true);
    const late = order({ createdAt: new Date(PAID_AT + 10 * 60000).toISOString() });
    assert.ok(verifyProof(REAL, late, CONFIG, at(12)).reasons.includes('time_before'));
    assert.ok(verifyProof(REAL, order(), CONFIG, at(-10)).reasons.includes('time_future'));
    const none = verifyProof({ ...REAL, datetime: null }, order(), CONFIG, at(3));
    assert.ok(none.reasons.includes('time_missing'));
    assert.equal(none.fingerprint, null);
});

test('not a payment page / failed / low confidence / tamper signs', () => {
    assert.ok(verifyProof({ ...REAL, is_payment_screen: false }, order(), CONFIG, at(3)).reasons.includes('not_payment'));
    assert.ok(verifyProof({ ...REAL, status_success: false }, order(), CONFIG, at(3)).reasons.includes('not_payment'));
    assert.ok(verifyProof({ ...REAL, confidence: 'low' }, order(), CONFIG, at(3)).reasons.includes('unreadable'));
    assert.ok(verifyProof({ ...REAL, tamper_signs: ['two different fonts in the amount'] }, order(), CONFIG, at(3)).reasons.includes('tamper'));
    assert.deepEqual(verifyProof(null, order(), CONFIG, at(3)).reasons, ['unreadable']);
});

test('the same payment cannot be used twice', () => {
    const used = new Set([fingerprintOf(REAL)]);
    const r = verifyProof(REAL, order(), CONFIG, { ...at(3), isDuplicate: (fp) => used.has(fp) });
    assert.deepEqual(r.reasons, ['duplicate']);
    assert.equal(r.ok, false);
});

test('a price with a decimal point works (20.99)', () => {
    const data = { ...REAL, amount: 20.99, fees: 1.5, total: 22.49 };
    assert.equal(verifyProof(data, order({ amountMinor: 2099 }), CONFIG, at(3)).ok, true);
});

test('the app "Money sent!" screen has no time: never automatic, goes to staff', () => {
    const r = verifyProof(APP, order({ amountMinor: 1899 }), CONFIG, at(3));
    assert.deepEqual(r.reasons, ['app_screen']);
    assert.equal(r.ok, false);
    assert.equal(r.manual, true);
    assert.equal(r.fingerprint, null);
});

test('app screen with a wrong amount is a plain rejection, not a review', () => {
    const r = verifyProof({ ...APP, amount: 5, total: 5 }, order({ amountMinor: 1899 }), CONFIG, at(3));
    assert.ok(r.reasons.includes('amount'));
    assert.equal(r.manual, false);
});

test('a page that is not on ziina.com is rejected', () => {
    const r = verifyProof({ ...REAL, domain: 'fake-pay.example.net' }, order(), CONFIG, at(3));
    assert.deepEqual(r.reasons, ['not_ziina']);
});

test('web receipt: ok is true and manual is false', () => {
    const r = verifyProof(REAL, order(), CONFIG, at(3));
    assert.equal(r.manual, false);
});

test('SAR invoice paid via UAE Ziina link (receipt in AED) passes with SAR_TO_AED=1', () => {
    const r = verifyProof(REAL, order({ currency: 'SAR' }), { ...CONFIG, SAR_TO_AED: 1 }, at(3));
    assert.equal(r.ok, true);
});
