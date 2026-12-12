'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const price = require('./price');

// [what the staff writes, price in fils/halalas, currency]
const READ = [
    // the examples from the request
    ['#30SR', 3000, 'SAR'],
    ['30SR', 3000, 'SAR'],
    ['#30 SR', 3000, 'SAR'],
    ['30 SR', 3000, 'SAR'],
    ['30 SAR', 3000, 'SAR'],
    ['#30SAR', 3000, 'SAR'],
    ['30 AED', 3000, 'AED'],
    ['30AED', 3000, 'AED'],
    ['#30 AED', 3000, 'AED'],
    ['#30', 3000, 'AED'],
    // any amount: 10, 100 or more
    ['#10', 1000, 'AED'],
    ['#100', 10000, 'AED'],
    ['100 SAR', 10000, 'SAR'],
    ['#250 aed', 25000, 'AED'],
    ['1500 sar', 150000, 'SAR'],
    ['#1,250.50 AED', 125050, 'AED'],
    ['12.5 aed', 1250, 'AED'],
    ['12,5 aed', 1250, 'AED'],
    ['#12.345', 1235, 'AED'],
    ['#12.344', 1234, 'AED'],
    ['30,000 AED', 3000000, 'AED'],
    // currency first
    ['AED 75', 7500, 'AED'],
    ['SAR 120', 12000, 'SAR'],
    ['#SAR120', 12000, 'SAR'],
    ['sr 5', 500, 'SAR'],
    // Arabic digits / words, full-width letters, other spellings
    ['٣٠ درهم', 3000, 'AED'],
    ['#٥٠٠ ريال', 50000, 'SAR'],
    ['٣٠SR', 3000, 'SAR'],
    ['＃30ＳＲ', 3000, 'SAR'],
    ['100 DHS', 10000, 'AED'],
    ['100 dirhams', 10000, 'AED'],
    // inside a sentence, extra spaces, several prices (first one wins)
    ['price is 75 sr please', 7500, 'SAR'],
    ['ok #40 thanks', 4000, 'AED'],
    ['  #30  SR  ', 3000, 'SAR'],
    ['30SR, then 40 aed', 3000, 'SAR'],
    ['<@123456789012345678> 60 AED', 6000, 'AED'],
];

const IGNORED = [
    'hello', '100', 'I need 30 apples', 'order 1234', 'room 12:30',
    'x100 AED', '30 SRA', '30 AEDX', '#100abc', '#', '# AED',
    '<#123456789012345678>', '<@123456789012345678>', '<:emoji:123456789012345678>',
    '<t:1700000000:R>', 'https://example.com/#123', 'see https://example.com/page#42 now',
];

test('reads every way of writing a price', () => {
    for (const [text, minor, currency] of READ) {
        const found = price.findPrice(text);
        assert.ok(found, `should find a price in: ${text}`);
        assert.equal(found.minor, minor, `amount of: ${text}`);
        assert.equal(found.currency, currency, `currency of: ${text}`);
    }
});

test('ignores messages that only look like a price', () => {
    for (const text of IGNORED) assert.equal(price.findPrice(text), null, `should ignore: ${text}`);
});

test('a lone number is accepted only where allowed (the /pay command)', () => {
    assert.equal(price.findPrice('50'), null);
    assert.deepEqual(
        { minor: price.findPrice('50', { allowBare: true }).minor, currency: price.findPrice('50', { allowBare: true }).currency },
        { minor: 5000, currency: 'AED' });
    assert.equal(price.findPrice(' 50.5 ', { allowBare: true }).minor, 5050);
    assert.equal(price.findPrice('50 apples', { allowBare: true }), null);
    assert.equal(price.findPrice('abc', { allowBare: true }), null);
});

test('amount limits', () => {
    assert.equal(price.isValidAmount(0, 100000), false);
    assert.equal(price.isValidAmount(1, 100000), true);
    assert.equal(price.isValidAmount(10000000, 100000), true);   // exactly 100,000.00
    assert.equal(price.isValidAmount(10000001, 100000), false);
    assert.equal(price.isValidAmount(Infinity, 100000), false);
    assert.equal(price.isValidAmount(NaN, 100000), false);
    // absurd number of digits must not crash and must be refused
    const huge = price.findPrice('#' + '9'.repeat(400));
    assert.equal(price.isValidAmount(huge.minor, 100000), false);
});

test('money maths', () => {
    assert.equal(price.formatMinor(3000), '30');
    assert.equal(price.formatMinor(125050), '1,250.50');
    assert.equal(price.formatMinor(5), '0.05');
    assert.equal(price.formatMinor(10000000), '100,000');
    assert.equal(price.plainMinor(3000), '30');
    assert.equal(price.plainMinor(2938), '29.38');
    assert.equal(price.plainMinor(125050), '1250.50');
    assert.equal(price.applyDiscount(10000, 10), 9000);
    assert.equal(price.applyDiscount(9999, 15), 8499);
    assert.equal(price.applyDiscount(10000, 100), 0);
    assert.equal(price.toAedMinor(3000, 'SAR', 0.9793), 2938);   // 30 SAR = 29.38 AED
    assert.equal(price.toAedMinor(10000, 'SAR', 0.9793), 9793);  // 100 SAR = 97.93 AED
    assert.equal(price.toAedMinor(3000, 'AED', 0.9793), 3000);
});
