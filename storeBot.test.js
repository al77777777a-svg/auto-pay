'use strict';
/**
 * Tests for the store flow (buy button -> payment screenshot -> automatic delivery).
 * Discord objects are small fakes, the AI and the image download are fakes too: no network is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder } = require('discord.js');
const { Store } = require('./store');
const storeBot = require('./storeBot');
const { handleInteraction, handleMessage } = require('./handlers');

const ROLE = 'staffrole', OWNER = 'owner1', ADMIN = 'adminch', BUYER = 'buyer1', STAFF = 'staff1', GUILD = 'g1', TICKET = 'tk1';
const baseConfig = {
    GUILD_ID: GUILD, REQUIRED_ROLE_ID: ROLE, OWNER_ID: OWNER, ADMIN_CHANNEL_ID: ADMIN, TICKET_PREFIX: 'ticket,store',
    FOOTER_TEXT: 'F', MAX_AMOUNT: 100000, PAYMENT_RECEIVER: 'Mn9or', PAYMENT_TZ_OFFSET: 4, PROOF_MAX_AGE_MIN: 30, AUTO_MAX_AMOUNT: 0,
};
const json = (x) => x.toJSON();
const cid = (button) => { const j = json(button); return j.custom_id ?? j.CustomId; };
const title = (embed) => json(embed).title;
const quietLogs = () => { const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {}; return () => { console.warn = w; console.error = e; }; };

/** the time as the Ziina page would show it (UAE, UTC+4) `secondsAgo` seconds ago */
function screenTime(secondsAgo = 30, offset = 4) {
    const d = new Date(Date.now() - secondsAgo * 1000 + offset * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
const receipt = (over = {}) => ({
    screen_type: 'web_receipt', is_payment_screen: true, status_success: true, receiver: 'Mn9or',
    amount: 18.99, fees: 1.5, total: 20.49, currency: 'AED', datetime: screenTime(), domain: 'pay.ziina.com',
    reference: null, confidence: 'high', tamper_signs: [], ...over,
});

let currentCtx;
function world({ dmFails = [], config = {}, ai = receipt() } = {}) {
    const sent = [];
    const client = {
        user: { id: 'botid' },
        users: { fetch: async (id) => ({ send: async (p) => { if (dmFails.includes(id)) throw new Error('closed'); sent.push({ to: `dm:${id}`, p }); } }) },
        channels: { fetch: async (id) => ({ id, send: async (p) => { sent.push({ to: `ch:${id}`, p }); }, messages: { fetch: async () => ({ embeds: [new EmbedBuilder().setTitle('inv')], edit: async (p) => { sent.push({ to: `edit:${id}`, p }); } }) } }) },
    };
    const store = new Store(null);
    store.addStock('Nitro', ['N1', 'N2', 'N3']);
    store.addStock('Nitro Promo', ['P1']);
    store.setPrice('nitro', 1899);
    store.setPrice('nitro promo', 999);
    store.setTicket(TICKET, BUYER);
    const state = { ai };
    const ctx = {
        config: { ...baseConfig, ...config }, store, client, sent,
        readProof: async () => { if (state.ai instanceof Error) throw state.ai; return { data: state.ai, provider: 'gemini', model: 'm' }; },
        buildInvoice: () => ({ embeds: [new EmbedBuilder().setTitle('inv').setDescription('x')], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Pay Now'))], summary: { finalMinor: 1899 } }),
    };
    currentCtx = ctx;
    return { ctx, store, sent, state };
}

const staffMember = (roles = [ROLE]) => ({ roles: { cache: new Set(roles) } });
function buttonInteraction(customId, { userId = BUYER, member = staffMember([]), channelId = TICKET, message, qty = '1' } = {}) {
    const calls = [];
    const self = {
        calls, customId, channelId, user: { id: userId }, member,
        message: message || { embeds: [new EmbedBuilder().setTitle('inv').setDescription('x')] },
        isButton: () => true, isAutocomplete: () => false, isChatInputCommand: () => false,
        reply: async (p) => { calls.push(['reply', p]); }, update: async (p) => { calls.push(['update', p]); },
        followUp: async (p) => { calls.push(['followUp', p]); }, fetchReply: async () => ({ id: 'msg1' }),
        // the "how many?" window: answered at once
        showModal: async (modal) => {
            await storeBot.handleBuyModal({ ...self, customId: modal.toJSON().custom_id, fields: { getTextInputValue: () => qty } }, currentCtx);
        },
    };
    return self;
}

let imageCounter = 0;
const png = () => Buffer.from(`image-${++imageCounter}-${Math.random()}`);
function proofMessage({ userId = BUYER, channelId = TICKET, image = png(), type = 'image/png' } = {}) {
    const replies = [];
    const message = {
        author: { id: userId, bot: false }, guildId: GUILD, channelId,
        attachments: new Map([['a', { contentType: type, url: 'https://cdn.example/a.png', name: 'a.png' }]]),
        reply: async (p) => { replies.push(p.content); }, react: async () => {},
    };
    const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => image });
    return { message, replies, fetchImpl };
}
const buy = async (w, key = 'nitro') => {
    const click = buttonInteraction(`buy:${key}`);
    await storeBot.handleButton(click, w.ctx);
    return click;
};
const openOrder = (w) => w.store.pendingOrderFor(TICKET, BUYER);
const sendProof = async (w, opts) => {
    const m = proofMessage(opts);
    await storeBot.handleProof(m.message, w.ctx, { fetchImpl: m.fetchImpl });
    return m;
};

// ---------------------------------------------------------------- ticket + buy button
test('new ticket: welcome message shows prices and one buy button per item in stock', async () => {
    const w = world();
    const sentCh = [];
    const channel = {
        id: 'newtk', guildId: GUILD, name: 'Ticket-0042', isTextBased: () => true,
        permissionOverwrites: { cache: { find: (fn) => [{ type: 1, id: 'botid' }, { type: 1, id: 'opener' }, { type: 0, id: 'role' }].find(fn) } },
        send: async (p) => sentCh.push(p),
    };
    await storeBot.handleChannelCreate(channel, w.ctx, { delayMs: 0, sleep: async () => {} });
    assert.equal(w.store.getTicket('newtk').ownerId, 'opener');
    const text = json(sentCh[0].embeds[0]).description;
    assert.match(text, /<@opener>/);
    assert.match(text, /Nitro.*18\.99 ريال/);
    const ids = sentCh[0].components.flatMap((r) => r.components.map(cid));
    assert.deepEqual(ids, ['buy:nitro', 'buy:nitro promo']);
    await storeBot.handleChannelCreate({ ...channel, name: 'general' }, w.ctx, { sleep: async () => {} });
    assert.equal(sentCh.length, 1, 'other channels are ignored');
});

test('buy button: invoice for the ticket owner, with Pay Now + confirm button, order is saved', async () => {
    const w = world();
    const click = await buy(w);
    const [kind, payload] = click.calls[0];
    assert.equal(kind, 'reply');
    assert.equal(payload.components[0].components.length, 2);
    assert.match(payload.content, /Nitro/);
    assert.match(payload.content, /18\.99/);
    assert.match(payload.content, /صوّر الشاشة/);
    const order = openOrder(w);
    assert.deepEqual([order.itemKey, order.amountMinor, order.currency, order.source, order.messageId], ['nitro', 1899, 'SAR', 'auto', 'msg1']);
});

test('buy button: someone else, out of stock, no price -> refused; a new choice cancels the old invoice', async () => {
    const w = world();
    const other = buttonInteraction('buy:nitro', { userId: 'stranger' });
    await storeBot.handleButton(other, w.ctx);
    assert.match(other.calls[0][1].content, /مو لك/);
    assert.equal(openOrder(w), null);

    w.store.addStock('empty', []); w.store.setPrice('empty', 500);
    const out = buttonInteraction('buy:empty');
    await storeBot.handleButton(out, w.ctx);
    assert.match(out.calls[0][1].content, /خلص/);

    w.store.addStock('nopr', ['x']);
    const np = buttonInteraction('buy:nopr');
    await storeBot.handleButton(np, w.ctx);
    assert.match(np.calls[0][1].content, /مو متوفر/);

    await buy(w, 'nitro');
    const first = openOrder(w);
    await buy(w, 'nitro promo');
    assert.equal(w.store.getOrder(first.id).status, 'cancelled');
    assert.equal(openOrder(w).itemKey, 'nitro promo');
});

// ---------------------------------------------------------------- the payment screenshot
test('good screenshot: delivered at once, owner gets the picture, admins mention the buyer, invoice turns green', async () => {
    const w = world();
    await buy(w);
    const order = openOrder(w);
    const m = await sendProof(w);
    assert.equal(w.store.getOrder(order.id).status, 'paid');
    assert.equal(w.store.getOrder(order.id).confirmedBy, 'auto');
    assert.equal(w.store.getOrder(order.id).delivered, true);
    assert.match(w.sent.find((s) => s.to === `dm:${BUYER}`).p.content, /N1/);
    assert.match(w.sent.find((s) => s.to === `dm:${BUYER}`).p.content, /ضمان النيترو/);
    assert.match(w.sent.find((s) => s.to === `ch:${TICKET}`).p.content, /N1/);

    // Nitro Promo must NOT include the Nitro warranty instructions
    await buy(w, 'nitro promo');
    const promoOrder = openOrder(w);
    w.state.ai = receipt({ amount: 9.99, total: 11.49 });
    await sendProof(w);
    const promoDm = w.sent.filter((s) => s.to === `dm:${BUYER}`).pop().p.content;
    assert.match(promoDm, /P1/);
    assert.doesNotMatch(promoDm, /ضمان النيترو/);
    assert.equal(w.store.getOrder(promoOrder.id).status, 'paid');
    const ownerDm = w.sent.find((s) => s.to === `dm:${OWNER}`).p;
    assert.match(ownerDm.content, /تحقق أوتوماتيك/);
    assert.equal(ownerDm.files.length, 1, 'the screenshot is attached');
    assert.match(w.sent.find((s) => s.to === `ch:${ADMIN}`).p.content, new RegExp(`<@${BUYER}>`));
    assert.equal(title(w.sent.find((s) => s.to === `edit:${TICKET}`).p.embeds[0]), '✅ تم الدفع');
    assert.match(m.replies[0], /انرسل لك/);
    assert.match(m.replies[0], /قراه الـ AI/);
    assert.equal(w.store.getItem('nitro').codes.length, 2);
});

test('the same screenshot can never pay twice (same picture, or the same payment re-photographed)', async () => {
    const w = world();
    await buy(w);
    const image = png();
    await sendProof(w, { image });
    // a second invoice, the customer sends the SAME file again
    await buy(w);
    const again = await sendProof(w, { image });
    assert.match(again.replies[0], /ما قدرت أتحقق/);
    assert.equal(w.store.getItem('nitro').codes.length, 2, 'no second link was given');
    // the same payment as a different picture (same receiver, amount and second)
    const sameMoment = await sendProof(w, { image: png() });
    assert.match(sameMoment.replies[0], /ما قدرت أتحقق/);
    assert.equal(w.store.getItem('nitro').codes.length, 2);
    assert.ok(w.sent.some((s) => s.to === `dm:${OWNER}` && /مشبوهة|مكررة/.test(s.p.content)), 'owner is told');
});

test('wrong amount: not delivered, the customer is told why, and owners receive the screenshot for review', async () => {
    const w = world({ ai: receipt({ amount: 5, total: 6.5 }) });
    await buy(w);
    const m = await sendProof(w);
    assert.match(m.replies[0], /المبلغ ما يطابق/);
    assert.equal(openOrder(w).status, 'pending');
    assert.ok(w.sent.some((s) => s.to === `dm:${OWNER}` && s.p.files?.length === 1));
});

test('wrong receiver / old screenshot are explained to the customer', async () => {
    const w = world({ ai: receipt({ receiver: 'Somebody' }) });
    await buy(w);
    assert.match((await sendProof(w)).replies[0], /المستلم/);
    assert.ok(w.sent.some((s) => s.to === `dm:${OWNER}` && s.p.files?.length === 1));
    // a time that fits neither the UAE nor the Saudi clock: not rejected, staff confirm it
    w.state.ai = receipt({ datetime: screenTime(3 * 3600) });
    assert.match((await sendProof(w)).replies[0], /تأكيد بسيط من الإدارة/);
    assert.ok(w.sent.some((s) => s.to === `ch:${ADMIN}` && /تأكد من الدفع في زينة/.test(s.p.content)));
    assert.equal(openOrder(w).status, 'pending');
});

test('edited screenshot: customer gets a plain message (no hints), staff are told at once', async () => {
    const w = world({ ai: receipt({ tamper_signs: ['different font in the amount'] }) });
    await buy(w);
    const m = await sendProof(w);
    assert.doesNotMatch(m.replies[0], /تعديل/);
    assert.match(m.replies[0], /يتم مراجعة الصورة من قبل الإدارة/);
    assert.equal(w.store.getItem('nitro').codes.length, 3);
    assert.ok(w.sent.some((s) => s.to === `ch:${ADMIN}` && /مشبوهة/.test(s.p.content)));
});

test('app "Money sent!" screen (no time): staff must confirm, nothing delivered', async () => {
    const w = world({ ai: { ...receipt({ screen_type: 'app_sent', fees: null, total: 18.99, datetime: null, domain: null }) } });
    await buy(w);
    const m = await sendProof(w);
    assert.match(m.replies[0], /الستاف بيراجعها/);
    assert.equal(openOrder(w).status, 'pending');
    const adminMsg = w.sent.find((s) => s.to === `ch:${ADMIN}`).p;
    assert.match(adminMsg.content, /تأكيد الدفع/);
    assert.equal(adminMsg.files.length, 1);
});

test('AI is down: customer waits for staff, staff get the screenshot', async () => {
    const restore = quietLogs();
    try {
        const w = world({ ai: new Error('all keys limited') });
        await buy(w);
        const m = await sendProof(w);
        assert.match(m.replies[0], /الستاف بيراجعها/);
        assert.ok(w.sent.some((s) => s.to === `dm:${OWNER}` && s.p.files?.length === 1));
        assert.equal(openOrder(w).status, 'pending');
    } finally { restore(); }
});

test('amount above AUTO_MAX_AMOUNT goes to staff even when everything matches', async () => {
    const w = world({ config: { AUTO_MAX_AMOUNT: 10 } });
    await buy(w);
    const m = await sendProof(w);
    assert.match(m.replies[0], /المبلغ كبير/);
    assert.equal(openOrder(w).status, 'pending');
});

test('screenshots that are ignored: not the buyer, not a ticket, no invoice, no AI, not an image', async () => {
    const w = world();
    await buy(w);
    for (const opts of [{ userId: 'stranger' }, { channelId: 'general' }, { type: 'application/pdf' }]) {
        const m = await sendProof(w, opts);
        assert.deepEqual(m.replies, []);
    }
    assert.equal(openOrder(w).attempts, 0);
    const noAi = world(); await buy(noAi); noAi.ctx.readProof = null;
    assert.deepEqual((await sendProof(noAi)).replies, []);
    const noOrder = world();
    assert.deepEqual((await sendProof(noOrder)).replies, []);
});

test('too many tries on one invoice -> staff look at it', async () => {
    const w = world({ ai: receipt({ amount: 5, total: 6.5 }) });
    await buy(w);
    let last;
    for (let i = 0; i < 6; i++) last = await sendProof(w);
    assert.match(last.replies[0], /الحد الأقصى/);
});

test('digital goods are never lost: DMs closed -> link goes into the ticket', async () => {
    const w = world({ dmFails: [BUYER] });
    await buy(w);
    await sendProof(w);
    assert.match(w.sent.find((s) => s.to === `ch:${TICKET}`).p.content, /N1/);
});

// ---------------------------------------------------------------- staff made invoices and the confirm button
test('staff: /pay with item and buyer, then the confirm button delivers once', async () => {
    const w = world();
    const payI = {
        commandName: 'pay', isChatInputCommand: () => true, channelId: TICKET, user: { id: STAFF }, member: staffMember(),
        options: { getString: (n) => ({ amount: '50', item: 'nitro' }[n] ?? null), getInteger: () => null, getUser: () => ({ id: BUYER }) },
        reply: async () => {}, deferReply: async () => {}, editReply: async (p) => { payI.out = p; },
    };
    await handleInteraction(payI, w.ctx);
    const orderId = cid(payI.out.components[0].components[1]).split(':')[1];
    assert.equal(w.store.getOrder(orderId).buyerId, BUYER);

    const click = buttonInteraction(`pay_confirm:${orderId}`, { userId: STAFF, member: staffMember() });
    await handleInteraction(click, w.ctx);
    assert.equal(click.calls[0][0], 'update');
    assert.equal(click.calls[0][1].components.length, 0);
    assert.match(w.sent.find((s) => s.to === `dm:${BUYER}`).p.content, /N1/);
    assert.match(w.sent.find((s) => s.to === `dm:${OWNER}`).p.content, /<@staff1>/);

    const before = w.sent.length;
    const again = buttonInteraction(`pay_confirm:${orderId}`, { userId: STAFF, member: staffMember() });
    await storeBot.handleButton(again, w.ctx);
    assert.equal(again.calls[0][0], 'reply');
    assert.equal(w.sent.length, before);
});

test('confirm button: a customer cannot press it', async () => {
    const w = world();
    const o = w.store.createOrder({ channelId: TICKET, buyerId: BUYER, itemKey: 'nitro', amountMinor: 100, currency: 'AED' });
    const bad = buttonInteraction(`pay_confirm:${o.id}`, { member: staffMember([]) });
    await storeBot.handleButton(bad, w.ctx);
    assert.equal(bad.calls[0][0], 'reply');
    assert.equal(w.store.getOrder(o.id).status, 'pending');
});

test('confirm: out of stock and unknown buyer are handled without losing anything', async () => {
    const w = world();
    w.store.addStock('gone', []);
    const o = w.store.createOrder({ channelId: TICKET, buyerId: BUYER, itemKey: 'gone', amountMinor: 100, currency: 'AED' });
    await storeBot.handleButton(buttonInteraction(`pay_confirm:${o.id}`, { userId: STAFF, member: staffMember() }), w.ctx);
    assert.match(w.sent.find((s) => s.to === `dm:${OWNER}`).p.content, /المخزون خلص/);

    const w2 = world();
    const o2 = w2.store.createOrder({ channelId: 'x', itemKey: 'nitro', amountMinor: 100, currency: 'AED' });
    const c2 = buttonInteraction(`pay_confirm:${o2.id}`, { userId: STAFF, member: staffMember() });
    await storeBot.handleButton(c2, w2.ctx);
    assert.match(c2.calls.find((c) => c[0] === 'followUp')[1].content, /N1/);
});

test('chat price "#50 nitro": item is found in the text, buyer = ticket owner', async () => {
    const w = world();
    const msg = {
        content: '#50 nitro', author: { bot: false, id: STAFF }, guildId: GUILD, channelId: TICKET, member: staffMember(),
        mentions: { users: new Map() }, channel: { sendTyping: async () => {} }, reply: async (p) => { msg.out = p; }, react: async () => {},
    };
    await handleMessage(msg, w.ctx);
    const order = w.store.getOrder(cid(msg.out.components[0].components[1]).split(':')[1]);
    assert.deepEqual([order.itemKey, order.buyerId], ['nitro', BUYER]);
});

// ---------------------------------------------------------------- /stock and /checkproof
const slash = (sub, opts) => {
    const c = [];
    return { c, options: { getSubcommand: () => sub, getString: (n) => opts[n] ?? null, getNumber: (n) => opts[n] ?? null }, reply: async (p) => c.push(p) };
};

test('/stock add, price, list, remove', async () => {
    const w = world();
    const add = slash('add', { item: 'Gift', codes: 'a b c' });
    await storeBot.stockCommand(add, w.ctx);
    assert.match(add.c[0].content, /3/);
    assert.match(add.c[0].content, /\/stock price/);
    const pr = slash('price', { item: 'gift', amount: 12.5 });
    await storeBot.stockCommand(pr, w.ctx);
    assert.match(pr.c[0].content, /12\.50 ريال/);
    assert.equal(w.store.getItem('gift').priceMinor, 1250);
    assert.equal(w.store.getItem('gift').currency, 'SAR');
    const bad = slash('price', { item: 'nothing', amount: 1 });
    await storeBot.stockCommand(bad, w.ctx);
    assert.match(bad.c[0].content, /ما لقيت/);
    const list = slash('list', {});
    await storeBot.stockCommand(list, w.ctx);
    assert.match(list.c[0].content, /Nitro Promo.*9\.99 ريال/);
    const rm = slash('remove', { item: 'gift' });
    await storeBot.stockCommand(rm, w.ctx);
    assert.equal(w.store.getItem('gift'), null);
});

test('/checkproof shows what the bot read and whether it would pass', async () => {
    const w = world({ ai: receipt({ datetime: '2026-12-06 13:56:26' }) });
    const calls = [];
    const i = {
        options: { getAttachment: () => ({ contentType: 'image/png', url: 'u' }), getNumber: () => 18.99 },
        reply: async (p) => calls.push(p), deferReply: async () => {}, editReply: async (p) => calls.push(p),
    };
    await storeBot.checkProofCommand(i, w.ctx, { fetchImpl: async () => ({ ok: true, arrayBuffer: async () => png() }) });
    assert.match(calls[0], /Mn9or/);
    assert.match(calls[0], /كل الفحوصات تمر/, 'an old screenshot still passes the test mode');
    w.ctx.readProof = null;
    const none = []; await storeBot.checkProofCommand({ ...i, reply: async (p) => none.push(p) }, w.ctx);
    assert.match(none[0].content, /GEMINI_API_KEYS/);
});

test('new ticket: skips other bots in permissionOverwrites and self-heals bot-owned ticket on buy', async () => {
    const w = world();
    const membersMap = new Map([
        ['ticketbot', { id: 'ticketbot', user: { id: 'ticketbot', bot: true }, roles: { cache: new Set() } }],
        ['staff1', { id: 'staff1', user: { id: 'staff1', bot: false }, roles: { cache: new Set([ROLE]) } }],
        ['opener', { id: 'opener', user: { id: 'opener', bot: false }, roles: { cache: new Set() } }],
    ]);
    const overwrites = [
        { type: 1, id: 'botid' },
        { type: 1, id: 'ticketbot' },
        { type: 1, id: 'staff1' },
        { type: 1, id: 'opener' },
        { type: 0, id: ROLE },
    ];
    const sentCh = [];
    const channel = {
        id: 'tk-with-bot',
        guildId: GUILD,
        name: 'ticket-0099',
        isTextBased: () => true,
        guild: { members: { cache: membersMap, fetch: async (id) => membersMap.get(id) || null } },
        permissionOverwrites: { cache: { values: () => overwrites.values(), find: (fn) => overwrites.find(fn) } },
        send: async (p) => sentCh.push(p),
    };

    await storeBot.handleChannelCreate(channel, w.ctx, { delayMs: 0, sleep: async () => {} });
    assert.equal(w.store.getTicket('tk-with-bot').ownerId, 'opener');
    assert.match(json(sentCh[0].embeds[0]).description, /<@opener>/);

    // Self-heal if an earlier ticket had stored the ticket bot as ownerId
    w.store.setTicket('tk-stale', 'ticketbot');
    w.ctx.client.users.fetch = async (id) => (id === 'ticketbot' ? { id, bot: true } : { id, bot: false, send: async () => {} });
    const click = buttonInteraction('buy:nitro', { userId: 'realbuyer', channelId: 'tk-stale' });
    await storeBot.handleButton(click, w.ctx);
    assert.equal(w.store.getTicket('tk-stale').ownerId, 'realbuyer');
    assert.match(click.calls[0][1].content, /Nitro/);
});

test('multiple owners: all owners receive payment DMs and can use staff actions without staff role', async () => {
    const w = world({ config: { OWNER_ID: `${OWNER},co1,co2` } });
    await buy(w);
    const order = openOrder(w);
    const coConfirm = buttonInteraction(`pay_confirm:${order.id}`, { userId: 'co1', member: staffMember([]) });
    await storeBot.handleButton(coConfirm, w.ctx);
    assert.equal(w.store.getOrder(order.id).status, 'paid');
    assert.ok(w.sent.some((s) => s.to === `dm:${OWNER}`));
    assert.ok(w.sent.some((s) => s.to === 'dm:co1'));
    assert.ok(w.sent.some((s) => s.to === 'dm:co2'));

    // Also on any sent payment screenshot (even if rejected on attempt 1), all owners get notified in DMs
    w.sent.length = 0;
    w.state.ai = receipt({ amount: 5, total: 6.5 });
    await buy(w);
    await sendProof(w);
    assert.ok(w.sent.some((s) => s.to === `dm:${OWNER}` && s.p.files?.length === 1));
    assert.ok(w.sent.some((s) => s.to === 'dm:co1' && s.p.files?.length === 1));
    assert.ok(w.sent.some((s) => s.to === 'dm:co2' && s.p.files?.length === 1));
});

test('quantity: 2 pieces double the invoice; a picture confirmed by staff cannot be used again', async () => {
    const w = world();
    await storeBot.handleButton(buttonInteraction('buy:nitro', { qty: '2' }), w.ctx);
    const first = openOrder(w);
    assert.deepEqual([first.qty, first.amountMinor], [2, 3798]);
    w.state.ai = receipt({ amount: 37.98, fees: 2.21, total: 40.19, datetime: screenTime(3 * 3600) });
    const image = png();
    await sendProof(w, { image });
    await storeBot.handleButton(buttonInteraction(`pay_confirm:${first.id}`, { userId: STAFF, member: staffMember() }), w.ctx);
    assert.equal(w.store.getOrder(first.id).status, 'paid');
    await buy(w);
    await sendProof(w, { image });
    assert.equal(openOrder(w).status, 'pending');
});

test('DUPLICATE_CHECK=false: the same picture is accepted again', async () => {
    const w = world({ config: { DUPLICATE_CHECK: false } });
    const image = png();
    await buy(w);
    await sendProof(w, { image });
    await buy(w);
    await sendProof(w, { image });
    assert.equal(openOrder(w), null);
    assert.equal(w.store.getItem('nitro').codes.length, 1);
});

test('a cropped "Money sent!" picture (no clock) is delivered at once', async () => {
    const ai = receipt({ screen_type: 'app_sent', datetime: null, fees: null, total: 18.99, domain: null, phone_clock: null });
    const w = world({ ai, config: { APP_AUTO_CONFIRM: true, DUPLICATE_CHECK: false } });
    await buy(w);
    const { replies } = await sendProof(w);
    assert.equal(openOrder(w), null);
    assert.match(replies[0], /تم التحقق/);
});

test('after payment the invoice has no picture (inside the embed or above it) and no buttons', async () => {
    const w = world();
    await buy(w);
    await sendProof(w);
    const edit = w.sent.find((s) => s.to === `edit:${TICKET}`).p;
    assert.deepEqual([edit.attachments, edit.components], [[], []]);
    assert.equal(json(edit.embeds[0]).image, undefined);
});
