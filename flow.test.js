'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MessageFlags } = require('discord.js');
const { buildInvoice, buildPayUrl, PAY_HINT } = require('./invoice');
const { BRAND_COLOR } = require('./designs');
const { handleInteraction, handleMessage } = require('./handlers');
const { commandsData } = require('./commands');
const { loadConfig, validateConfig } = require('./config');

const GUILD = '111111111111111111';
const ROLE = '222222222222222222';
const CONFIG = {
    TOKEN: 'x.y.z', CLIENT_ID: '333333333333333333', GUILD_ID: GUILD, REQUIRED_ROLE_ID: ROLE,
    ZIINA_LINK: 'https://pay.ziina.com/n1store', THUMBNAIL_URL: 'https://example.com/thumb.png',
    FOOTER_TEXT: '© N1 PAY', INVOICE_DESIGN: 'banner', SAR_TO_AED: 1, MAX_AMOUNT: 100000,
};
const fakePicture = () => Buffer.from('png');
const ctxFake = { config: CONFIG, buildInvoice: (o, c) => buildInvoice(o, c, fakePicture) };
const ctxReal = { config: CONFIG, buildInvoice };

function fakeInteraction({ command, roles = [ROLE], strings = {}, integers = {} }) {
    const calls = [];
    return {
        calls,
        commandName: command,
        isChatInputCommand: () => true,
        member: { roles: { cache: new Set(roles) } },
        options: { getString: (n) => strings[n] ?? null, getInteger: (n) => integers[n] ?? null },
        reply: async (p) => { calls.push(['reply', p]); },
        deferReply: async () => { calls.push(['deferReply']); },
        editReply: async (p) => { calls.push(['editReply', p]); },
    };
}

function fakeMessage({ content, roles = [ROLE], bot = false, guildId = GUILD, member = true }) {
    const replies = [];
    const reactions = [];
    const staff = { roles: { cache: new Set(roles) } };
    return {
        replies, reactions, content, guildId,
        author: { bot, id: '999' },
        member: member ? staff : null,
        guild: { members: { fetch: async () => staff } },
        channel: { sendTyping: async () => {} },
        reply: async (p) => { replies.push(p); },
        react: async (e) => { reactions.push(e); },
    };
}

test('invoice: 30 AED -> embed, photo, Pay Now link', () => {
    const inv = buildInvoice({ amountMinor: 3000, currency: 'AED' }, CONFIG, fakePicture);
    const embed = inv.embeds[0].toJSON();
    assert.equal(embed.title, '💳 Payment Invoice');
    assert.equal(embed.description, `💰 **Final Amount:** **30 AED**\n${PAY_HINT}`);
    assert.equal(inv.files[0].description, '30 AED');      // picture alt text
    assert.equal(embed.footer.text, '© N1 PAY');
    assert.equal(embed.color, parseInt(BRAND_COLOR.slice(1), 16)); // blue stripe on the left
    assert.ok(embed.timestamp, 'time of the invoice is shown next to the footer');
    assert.equal(embed.thumbnail.url, CONFIG.THUMBNAIL_URL);
    assert.equal(embed.image.url, 'attachment://invoice.png');
    assert.equal(inv.files.length, 1);
    assert.equal(inv.files[0].name, 'invoice.png');
    const button = inv.components[0].toJSON().components[0];
    assert.equal(button.label, 'Pay Now');
    assert.equal(button.emoji.name, '💳');
    assert.equal(button.style, 5); // link button
    assert.equal(button.url, 'https://pay.ziina.com/n1store?amount=30');
});

test('invoice: SAR shows SAR only and the Ziina link carries the SAME number (no difference)', () => {
    const inv = buildInvoice({ amountMinor: 10000, currency: 'SAR' }, CONFIG, fakePicture);
    // written SAR -> the text shows SAR only: no "To pay in AED" line, no rate line, no AED at all
    const text = inv.embeds[0].toJSON().description;
    assert.equal(text, `💰 **Final Amount:** **100 SAR**\n${PAY_HINT}`);
    assert.doesNotMatch(text, /AED/);
    assert.equal(inv.files[0].description, '100 SAR');
    assert.deepEqual(inv.summary, { finalMinor: 10000, payAedMinor: 10000, currency: 'SAR' });
    assert.equal(inv.components[0].toJSON().components[0].url, 'https://pay.ziina.com/n1store?amount=100');

    // the exact example from the shop owner: 20.99 SAR -> Ziina opens with 20.99
    const odd = buildInvoice({ amountMinor: 2099, currency: 'SAR' }, CONFIG, fakePicture);
    assert.equal(odd.components[0].toJSON().components[0].url, 'https://pay.ziina.com/n1store?amount=20.99');
    assert.equal(odd.files[0].description, '20.99 SAR');
    const aed = buildInvoice({ amountMinor: 2099, currency: 'AED' }, CONFIG, fakePicture);
    assert.equal(aed.components[0].toJSON().components[0].url, 'https://pay.ziina.com/n1store?amount=20.99');
});

test('invoice: the exchange rate is still available if the owner sets SAR_TO_AED', () => {
    const inv = buildInvoice({ amountMinor: 10000, currency: 'SAR' }, { ...CONFIG, SAR_TO_AED: 0.9793 }, fakePicture);
    assert.equal(inv.components[0].toJSON().components[0].url, 'https://pay.ziina.com/n1store?amount=97.93');
    assert.doesNotMatch(inv.embeds[0].toJSON().description, /AED/); // still no AED text
});

test('invoice: discount, decimals and thousands', () => {
    const inv = buildInvoice({ amountMinor: 20000, currency: 'AED', discountPercent: 10 }, CONFIG, fakePicture);
    const text = inv.embeds[0].toJSON().description;
    assert.match(text, /Final Amount:\*\* \*\*180 AED/);
    assert.match(text, /Discount:\*\* 10%/);
    assert.match(text, /Original Amount:\*\* 200 AED/);
    assert.ok(text.endsWith(PAY_HINT), 'the hint for the customer is the last line');
    assert.equal(inv.files[0].description, '180 AED');
    const big = buildInvoice({ amountMinor: 125050, currency: 'AED' }, CONFIG, fakePicture);
    assert.equal(big.files[0].description, '1,250.50 AED');
    assert.equal(big.components[0].toJSON().components[0].url, 'https://pay.ziina.com/n1store?amount=1250.50');
});

test('invoice: the design chosen in the settings is passed to the picture maker', () => {
    const seen = [];
    const spy = (opts) => { seen.push(opts); return Buffer.from('png'); };
    buildInvoice({ amountMinor: 3000, currency: 'AED' }, CONFIG, spy);
    buildInvoice({ amountMinor: 2099, currency: 'SAR' }, { ...CONFIG, INVOICE_DESIGN: 'glass' }, spy);
    assert.deepEqual(seen, [
        { amountText: '30', currency: 'AED', design: 'banner' },
        { amountText: '20.99', currency: 'SAR', design: 'glass' },
    ]);
});

test('invoice: if the photo cannot be drawn the invoice is still sent', () => {
    const originalError = console.error;
    console.error = () => {};
    try {
        const inv = buildInvoice({ amountMinor: 3000, currency: 'AED' }, CONFIG, () => { throw new Error('boom'); });
        assert.equal(inv.files.length, 0);
        assert.equal(inv.embeds[0].toJSON().image, undefined);
        assert.equal(inv.components.length, 1);
        // without the photo the price is still written as text, so the customer sees it
        assert.match(inv.embeds[0].toJSON().description, /Final Amount:\*\* \*\*30 AED\*\*/);
    } finally { console.error = originalError; }
});

test('Ziina link that already has a query string keeps it', () => {
    assert.equal(buildPayUrl('https://pay.ziina.com/n1?ref=a', 3000), 'https://pay.ziina.com/n1?ref=a&amount=30');
    assert.equal(buildPayUrl('https://pay.ziina.com/', 3000), 'https://pay.ziina.com/?amount=30');
});

test('slash command list is valid for Discord', () => {
    assert.deepEqual(commandsData.map((c) => c.name), ['pay', 'discount', 'stock', 'checkproof', 'panel', 'help']);
    const pay = commandsData.find((c) => c.name === 'pay');
    assert.deepEqual(pay.options.map((o) => [o.name, o.type, Boolean(o.required)]), [['amount', 3, true], ['discount', 4, false], ['item', 3, false], ['buyer', 6, false]]);
    const disc = commandsData.find((c) => c.name === 'discount');
    assert.deepEqual(disc.options.map((o) => [o.name, o.type, Boolean(o.required)]), [['amount', 3, true], ['percent', 4, true]]);
});

test('/pay amount:100 SAR discount:10 -> invoice for 90 SAR', async () => {
    const i = fakeInteraction({ command: 'pay', strings: { amount: '100 SAR' }, integers: { discount: 10 } });
    await handleInteraction(i, ctxFake);
    assert.deepEqual(i.calls.map((c) => c[0]), ['deferReply', 'editReply']);
    const payload = i.calls[1][1];
    assert.equal(payload.files[0].description, '90 SAR');
    assert.match(payload.embeds[0].toJSON().description, /Final Amount:\*\* \*\*90 SAR/);
    assert.doesNotMatch(payload.embeds[0].toJSON().description, /AED/);
    assert.match(payload.embeds[0].toJSON().description, /Discount:\*\* 10%/);
    assert.equal(payload.components[0].toJSON().components[0].url, 'https://pay.ziina.com/n1store?amount=90');
});

test('/pay with a plain number is AED, with garbage it explains', async () => {
    const ok = fakeInteraction({ command: 'pay', strings: { amount: '45' } });
    await handleInteraction(ok, ctxFake);
    assert.match(ok.calls[1][1].embeds[0].toJSON().description, /\*\*45 AED\*\*/);
    assert.equal(ok.calls[1][1].files[0].description, '45 AED');

    const bad = fakeInteraction({ command: 'pay', strings: { amount: 'abc' } });
    await handleInteraction(bad, ctxFake);
    assert.equal(bad.calls[0][0], 'reply');
    assert.equal(bad.calls[0][1].flags, MessageFlags.Ephemeral);
    assert.match(bad.calls[0][1].content, /can't use this price/);

    const tooBig = fakeInteraction({ command: 'pay', strings: { amount: '#500000' } });
    await handleInteraction(tooBig, ctxFake);
    assert.match(tooBig.calls[0][1].content, /can't use this price/);

    const zero = fakeInteraction({ command: 'pay', strings: { amount: '50' }, integers: { discount: 100 } });
    await handleInteraction(zero, ctxFake);
    assert.match(zero.calls[0][1].content, /becomes 0/);
});

test('/discount and /help', async () => {
    const d = fakeInteraction({ command: 'discount', strings: { amount: '200 AED' }, integers: { percent: 25 } });
    await handleInteraction(d, ctxFake);
    const fields = d.calls[0][1].embeds[0].toJSON().fields;
    assert.deepEqual(fields.map((f) => f.value), ['200 AED', '25%', '150 AED']);
    assert.equal(d.calls[0][1].embeds[0].toJSON().footer.text, CONFIG.FOOTER_TEXT); // one place to rebrand

    const h = fakeInteraction({ command: 'help' });
    await handleInteraction(h, ctxFake);
    const embed = h.calls[0][1].embeds[0].toJSON();
    assert.equal(h.calls[0][1].flags, MessageFlags.Ephemeral);
    assert.match(embed.description, /\/pay/);
    assert.match(embed.description, /\/discount/);
    assert.match(embed.description, /#50/);
    assert.equal(embed.footer.text, 'Made by mste');
});

test('people without the staff role cannot use commands', async () => {
    const i = fakeInteraction({ command: 'pay', roles: ['555'], strings: { amount: '50' } });
    await handleInteraction(i, ctxFake);
    assert.equal(i.calls.length, 1);
    assert.match(i.calls[0][1].content, /required role/);
});

test('staff writes a price in chat -> bot answers with the invoice (real photo)', async () => {
    const m = fakeMessage({ content: '#100 SAR' });
    await handleMessage(m, ctxReal);
    assert.equal(m.replies.length, 1);
    const reply = m.replies[0];
    assert.equal(reply.embeds[0].toJSON().description, `💰 **Final Amount:** **100 SAR**\n${PAY_HINT}`); // SAR stays SAR
    assert.equal(reply.files[0].description, '100 SAR');
    assert.equal(reply.files.length, 1);
    assert.ok(reply.files[0].attachment.length > 100000, 'real PNG attached');
    assert.deepEqual(reply.allowedMentions, { repliedUser: false });

    for (const [text, expect] of [['30SR', '30 SAR'], ['30 AED', '30 AED'], ['#10', '10 AED'], ['#250', '250 AED'], ['#1000 aed', '1,000 AED']]) {
        const msg = fakeMessage({ content: text });
        await handleMessage(msg, ctxFake);
        assert.equal(msg.replies.length, 1, text);
        // the text and the photo show exactly the currency that was written
        assert.equal(msg.replies[0].embeds[0].toJSON().description, `💰 **Final Amount:** **${expect}**\n${PAY_HINT}`, text);
        assert.equal(msg.replies[0].files[0].description, expect, text);
    }
});

test('chat: the bot stays quiet when it should', async () => {
    const quiet = [
        fakeMessage({ content: 'hello everyone' }),
        fakeMessage({ content: '#100', roles: ['555'] }),             // not staff
        fakeMessage({ content: '#100', bot: true }),                  // another bot
        fakeMessage({ content: '#100', guildId: '999999999999999999' }), // other server
        fakeMessage({ content: '#100', guildId: null }),              // DM
        fakeMessage({ content: '<#123456789012345678>' }),            // channel mention
        fakeMessage({ content: '' }),
    ];
    for (const m of quiet) {
        await handleMessage(m, ctxFake);
        assert.equal(m.replies.length, 0, JSON.stringify(m.content));
        assert.equal(m.reactions.length, 0);
    }
});

test('chat: staff member not in cache is fetched; too big price gets a warning reaction', async () => {
    const notCached = fakeMessage({ content: '50 AED', member: false });
    await handleMessage(notCached, ctxFake);
    assert.equal(notCached.replies.length, 1);

    const huge = fakeMessage({ content: '#900000' });
    await handleMessage(huge, ctxFake);
    assert.equal(huge.replies.length, 0);
    assert.deepEqual(huge.reactions, ['⚠️']);
});

test('settings: variables win over config.txt, placeholders are reported', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n1cfg-'));
    fs.writeFileSync(path.join(dir, 'config.txt'), '﻿' + JSON.stringify({
        TOKEN: 'short', CLIENT_ID: '1536870', GUILD_ID: '15638677', REQUIRED_ROLE_ID: '156387',
        ZIINA_LINK: 'https://pay.ziina.com/', FOOTER_TEXT: '© FILE',
    }));
    const cfg = loadConfig({ root: dir, env: { CLIENT_ID: '"444444444444444444"', DISCORD_TOKEN: 'a'.repeat(24) + '.' + 'b'.repeat(6) + '.' + 'c'.repeat(30) } });
    assert.equal(cfg.CLIENT_ID, '444444444444444444');   // variable wins, quotes removed
    assert.equal(cfg.GUILD_ID, '15638677');               // from the file
    assert.equal(cfg.FOOTER_TEXT, '© FILE');
    assert.equal(cfg.SAR_TO_AED, 1);                       // default: SAR and AED are the same number
    assert.equal(cfg.INVOICE_DESIGN, 'banner');            // default photo design
    assert.equal(cfg.MAX_AMOUNT, 100000);
    const { errors, warnings } = validateConfig(cfg);
    assert.deepEqual(errors, []);
    assert.equal(warnings.filter((w) => /GUILD_ID|REQUIRED_ROLE_ID|ZIINA_LINK/.test(w)).length, 3);

    // the design name is not case sensitive; a wrong name is only a warning (the bot uses the default design)
    const glass = loadConfig({ root: dir, env: { INVOICE_DESIGN: ' Glass ' } });
    assert.equal(glass.INVOICE_DESIGN, 'glass');
    assert.equal(validateConfig(glass).warnings.filter((w) => /INVOICE_DESIGN/.test(w)).length, 0);
    const wrong = loadConfig({ root: dir, env: { INVOICE_DESIGN: 'rainbow' } });
    const wrongCheck = validateConfig(wrong);
    assert.equal(wrongCheck.warnings.filter((w) => /INVOICE_DESIGN "rainbow"/.test(w)).length, 1);
    assert.deepEqual(wrongCheck.errors, []);

    const empty = validateConfig(loadConfig({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'n1cfg-')), env: {} }));
    assert.ok(empty.errors.length >= 5);
    fs.rmSync(dir, { recursive: true, force: true });
});
