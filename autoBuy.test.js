'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');
const { Store } = require('./store');
const autoBuy = require('./autoBuy');
const storeBot = require('./storeBot');
const { handleInteraction } = require('./handlers');

const baseConfig = {
    GUILD_ID: 'g1',
    REQUIRED_ROLE_ID: 'role1',
    OWNER_ID: 'owner1,owner2',
    ADMIN_CHANNEL_ID: 'admin1',
    AUTO_BUY_CHANNEL_ID: 'panelch',
    AUTO_BUY_CATEGORY_ID: 'cat1',
    ORDER_TIMEOUT_MIN: 15,
    AUTO_CONFIRM: true,
    ZIINA_LINK: 'https://pay.ziina.com/Mn9or911',
    SAR_TO_AED: 1,
    MAX_AMOUNT: 100000,
    FOOTER_TEXT: 'VOLA PAY',
    PAYMENT_RECEIVER: 'Mn9or',
    PAYMENT_TZ_OFFSET: 4,
    PROOF_MAX_AGE_MIN: 30,
    AUTO_MAX_AMOUNT: 0,
};

function setupWorld(configOver = {}) {
    const store = new Store(null);
    store.addStock('Nitro', ['LINK1', 'LINK2', 'LINK3']);
    store.setPrice('Nitro', 1750, 'SAR');
    store.addStock('Empty', []);
    store.setPrice('Empty', 950, 'SAR');

    const sent = [];
    const createdChannels = new Map();
    const panelChannel = {
        id: 'panelch',
        isTextBased: () => true,
        messages: {
            fetch: async (id) => {
                const m = sent.find((x) => x.id === id);
                if (!m) throw new Error('not found');
                return m;
            },
        },
        send: async (payload) => {
            const msg = {
                id: `pmsg_${sent.length + 1}`,
                payload,
                edit: async (p) => { msg.payload = p; },
            };
            sent.push(msg);
            return msg;
        },
    };
    createdChannels.set('panelch', panelChannel);

    const guild = {
        id: 'g1',
        channels: {
            fetch: async (id) => createdChannels.get(id) || null,
            create: async (opts) => {
                const msgs = [];
                const chId = `ordch_${createdChannels.size + 1}`;
                const ch = {
                    id: chId,
                    ...opts,
                    isTextBased: () => true,
                    deleted: false,
                    editedPerms: {},
                    permissionOverwrites: {
                        edit: async (targetId, perms) => { ch.editedPerms[targetId] = { ...ch.editedPerms[targetId], ...perms }; },
                    },
                    setName: async (name) => { ch.name = name; },
                    delete: async () => { ch.deleted = true; },
                    messages: {
                        fetch: async (id) => msgs.find((m) => m.id === id),
                    },
                    send: async (p) => {
                        const m = { id: `m_${msgs.length + 1}`, payload: p, edit: async (np) => { m.payload = np; } };
                        msgs.push(m);
                        return m;
                    },
                    _msgs: msgs,
                };
                createdChannels.set(chId, ch);
                return ch;
            },
        },
    };

    const dmSent = [];
    // the "how many?" window: answer it with 1 and go on
    guild.answer = async (click, qty = '1') => {
        if (click.modal) {
            await handleInteraction({
                ...click, customId: click.modal, fields: { getTextInputValue: () => qty },
                isButton: () => false, isModalSubmit: () => true,
            }, ctx);
        }
    };
    const client = {
        user: { id: 'bot1' },
        users: { fetch: async (id) => ({ send: async (p) => dmSent.push({ to: id, p }) }) },
        channels: {
            fetch: async (id) => createdChannels.get(id) || { id, send: async (p) => dmSent.push({ to: `ch:${id}`, p }) },
        },
    };

    const ctx = { config: { ...baseConfig, ...configOver }, store, client, readProof: null };
    return { ctx, store, guild, createdChannels, sent, dmSent };
}

test('storefront payload renders Components V2 items and stock badges', () => {
    const { ctx, store } = setupWorld();
    const payload = autoBuy.buildStorefrontPayload(store, ctx.config);
    assert.equal(payload.flags, MessageFlags.IsComponentsV2);
    const json = payload.components[0].toJSON();
    const text = JSON.stringify(json);
    assert.match(text, /المتجر التلقائي/);
    assert.match(text, /attachment:\/\/store-banner\.png/);
    assert.equal(payload.files.length, 1);
    assert.doesNotMatch(text, /ريال/);
    assert.match(text, /1556715244267634728/);
    assert.match(text, /Nitro/);
    assert.match(text, /الكمية : 3/);
    assert.match(text, /نفدت الكمية/);
});

test('Auto-Buy flow: buy button creates private room, updates quantity, and delivers multi-qty on confirm', async () => {
    const { ctx, store, guild, createdChannels, dmSent } = setupWorld();
    const replies = [];
    const buyClick = {
        customId: 'autobuy:nitro',
        user: { id: 'buyer1' },
        guild,
        showModal: async (m) => { await guild.answer({ ...buyClick, modal: m.toJSON().custom_id }); },
        channel: { id: 'panelch', parentId: 'cat1' },
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        deferReply: async () => {},
        editReply: async (c) => replies.push(c),
        reply: async (c) => replies.push(c),
    };

    await handleInteraction(buyClick, ctx);
    assert.match(replies[0], /<#ordch_2>/);

    const order = store.pendingAutoOrderForBuyer('buyer1');
    assert.equal(order.orderNumber, 1);
    assert.equal(order.qty, 1);
    assert.equal(order.amountMinor, 1750);

    const room = createdChannels.get(order.channelId);
    assert.equal(room.name, 'طلب-شراء-1');
    assert.equal(room._msgs.length, 2);

    // Prevent opening duplicate room for same buyer
    const dupReplies = [];
    await handleInteraction({ ...buyClick, reply: async (c) => dupReplies.push(c), editReply: async (c) => dupReplies.push(c) }, ctx);
    assert.match(dupReplies[0].content, /عندك طلب مفتوح/);

    // Update quantity via modal to 2
    const modalReplies = [];
    await handleInteraction({
        customId: `order_qty_modal:${order.id}`,
        user: { id: 'buyer1' },
        channel: room,
        fields: { getTextInputValue: () => '2' },
        isModalSubmit: () => true,
        isButton: () => false,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        reply: async (c) => modalReplies.push(c),
    }, ctx);
    assert.match(modalReplies[0].content, /35 <:__:1556715244267634728>/);
    assert.equal(store.getOrder(order.id).qty, 2);
    assert.equal(store.getOrder(order.id).amountMinor, 3500);

    // Owner confirms manually -> delivers 2 links to DM + room
    await handleInteraction({
        customId: `pay_confirm:${order.id}`,
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        message: room._msgs[1].payload,
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        update: async () => {},
        reply: async () => {},
        followUp: async () => {},
    }, ctx);

    assert.equal(store.getOrder(order.id).status, 'paid');
    assert.equal(room.name, '✅-طلب-شراء-1');
    assert.equal(room.deleted, false);
    // Paid ticket stays open until an owner/staff clicks order_close
    assert.equal(room.editedPerms.buyer1, undefined);
    assert.equal(store.getItem('nitro').codes.length, 1);
    const buyerDm = dmSent.find((d) => d.to === 'buyer1').p.content;
    assert.match(buyerDm, /LINK1/);
    assert.match(buyerDm, /LINK2/);
    assert.match(buyerDm, /ضمان النيترو/);
    assert.ok(room._msgs.some((m) => m.payload.content?.includes('LINK1') && m.payload.content?.includes('LINK2')));

    // Owner clicks close button -> hides ticket from customer
    await handleInteraction({
        customId: `order_close:${order.id}`,
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        channel: room,
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        update: async () => {},
        reply: async () => {},
    }, ctx);
    assert.equal(room.editedPerms.buyer1.ViewChannel, false);
    assert.equal(room.editedPerms.buyer1.SendMessages, false);
});

test('Auto-Buy mentions Mansour + Support role and skips Nitro warranty on Nitro Promo', async () => {
    const { ctx, store, guild, createdChannels, dmSent } = setupWorld({
        AUTO_BUY_MENTION_USERS: '880373860854292500',
        AUTO_BUY_MENTION_ROLE_ID: '1549793971860021338',
    });
    store.addStock('Nitro Promo ( 3 Months )', ['PROMO1']);
    store.setPrice('Nitro Promo ( 3 Months )', 599, 'SAR');

    await handleInteraction({
        customId: 'autobuy:nitro promo ( 3 months )',
        user: { id: 'buyer_promo' },
        guild,
        channel: { id: 'panelch', parentId: 'cat1' },
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        deferReply: async () => {},
        editReply: async () => {},
        reply: async () => {},
    }, ctx);

    const order = store.pendingAutoOrderForBuyer('buyer_promo');
    const room = createdChannels.get(order.channelId);
    const payContent = room._msgs[1].payload.content;
    assert.match(payContent, /<@880373860854292500>/);
    assert.match(payContent, /<@&1549793971860021338>/);

    await handleInteraction({
        customId: `pay_confirm:${order.id}`,
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        message: room._msgs[1].payload,
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        update: async () => {},
        reply: async () => {},
        followUp: async () => {},
    }, ctx);

    const promoDm = dmSent.find((d) => d.to === 'buyer_promo').p.content;
    assert.match(promoDm, /PROMO1/);
    assert.doesNotMatch(promoDm, /ضمان النيترو/);
});

test('Auto-Buy cancel button cancels order and updates card', async () => {
    const { ctx, store, guild, createdChannels } = setupWorld();
    await handleInteraction({
        customId: 'autobuy:nitro',
        user: { id: 'buyer2' },
        guild,
        showModal: async function (mod) { await guild.answer({ ...this, modal: mod.toJSON().custom_id }); },
        channel: { id: 'panelch', parentId: 'cat1' },
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        deferReply: async () => {},
        editReply: async () => {},
        reply: async () => {},
    }, ctx);

    const order = store.pendingAutoOrderForBuyer('buyer2');
    const room = createdChannels.get(order.channelId);
    await handleInteraction({
        customId: `order_cancel:${order.id}`,
        user: { id: 'buyer2' },
        member: { roles: { cache: new Set() } },
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        reply: async () => {},
    }, ctx);

    assert.equal(store.getOrder(order.id).status, 'cancelled');
    assert.equal(room.name, '🔒-طلب-شراء-1');
    assert.equal(room.deleted, false);
    assert.equal(room.editedPerms.buyer2.ViewChannel, false);
    assert.equal(room.editedPerms.buyer2.SendMessages, false);
    assert.match(room._msgs[0].payload.embeds[0].toJSON().description, /الطلب ملغي/);
    assert.ok(room._msgs.some((m) => m.payload.embeds?.[0]?.toJSON().title?.includes('انلغى الطلب')));

    // Customer cannot delete archived room; owner can
    const denied = [];
    await handleInteraction({
        customId: `order_delete:${order.id}`,
        user: { id: 'buyer2' },
        member: { roles: { cache: new Set() } },
        channel: room,
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        reply: async (p) => denied.push(p),
    }, ctx);
    assert.equal(room.deleted, false);
    assert.match(denied[0].content, /الإدارة/);

    await handleInteraction({
        customId: `order_delete:${order.id}`,
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        channel: room,
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        reply: async () => {},
    }, ctx);
    assert.equal(room.deleted, true);
});

test('AUTO_CONFIRM=false: AI verifies proof and waits for owner confirmation', async () => {
    const { ctx, store, guild, createdChannels, dmSent } = setupWorld({ AUTO_CONFIRM: false });
    const d = new Date(Date.now() - 30000 + 4 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    const dt = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
    ctx.readProof = async () => ({
        provider: 'gemini',
        model: 'gemini-3.5-flash',
        data: {
            screen_type: 'web_receipt', is_payment_screen: true, status_success: true,
            receiver: 'Mn9or', amount: 17.5, fees: 1.5, total: 19, currency: 'AED',
            datetime: dt, domain: 'pay.ziina.com', reference: null, confidence: 'high', tamper_signs: [],
        },
    });

    await handleInteraction({
        customId: 'autobuy:nitro',
        user: { id: 'buyer3' },
        guild,
        showModal: async function (mod) { await guild.answer({ ...this, modal: mod.toJSON().custom_id }); },
        channel: { id: 'panelch', parentId: 'cat1' },
        isButton: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        isModalSubmit: () => false,
        deferReply: async () => {},
        editReply: async () => {},
        reply: async () => {},
    }, ctx);

    const order = store.pendingAutoOrderForBuyer('buyer3');
    const replies = [];
    await storeBot.handleProof({
        author: { id: 'buyer3', bot: false },
        guildId: 'g1',
        channelId: order.channelId,
        attachments: new Map([['a', { contentType: 'image/png', url: 'https://cdn.example/p.png', name: 'p.png' }]]),
        reply: async (m) => replies.push(m.content),
        react: async () => {},
    }, ctx, { fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Buffer.from('img') }) });

    assert.match(replies[0], /بانتظار تأكيد الإدارة/);
    assert.equal(store.getOrder(order.id).status, 'pending');
    assert.equal(store.getItem('nitro').codes.length, 3);
    assert.ok(dmSent.some((d) => d.to === 'owner1' && d.p.content.includes('بانتظار تأكيدك')));
});

test('regular tickets are ignored by handleChannelCreate when AUTO_BUY_CHANNEL_ID is configured', async () => {
    const { ctx } = setupWorld();
    ctx.config.TICKET_PREFIX = '📘,ticket';
    let sentCount = 0;
    await storeBot.handleChannelCreate({
        id: 'regular-ticket',
        guildId: 'g1',
        name: '📘-test',
        isTextBased: () => true,
        permissionOverwrites: { cache: { find: () => null } },
        send: async () => { sentCount += 1; },
    }, ctx, { delayMs: 0, sleep: async () => {} });
    assert.equal(sentCount, 0);
});

test('regular tickets ignore typed prices when AUTO_BUY_CHANNEL_ID is configured, and DEFAULT_CURRENCY=SAR applies', async () => {
    const { ctx } = setupWorld({ DEFAULT_CURRENCY: 'SAR' });
    ctx.buildInvoice = (o) => ({ embeds: [], components: [], files: [], summary: { finalMinor: o.amountMinor, currency: o.currency } });
    const replies = [];
    await handleInteraction({
        commandName: 'pay',
        isChatInputCommand: () => true,
        isAutocomplete: () => false,
        isButton: () => false,
        isModalSubmit: () => false,
        channelId: 'any',
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        options: { getString: (k) => (k === 'amount' ? '50' : null), getInteger: () => null, getUser: () => null },
        deferReply: async () => {},
        editReply: async (p) => replies.push(p),
        reply: async (p) => replies.push(p),
    }, ctx);
    assert.equal(replies[0].summary.currency, 'SAR');

    const { handleMessage } = require('./handlers');
    const msgReplies = [];
    await handleMessage({
        author: { id: 'owner1', bot: false },
        guildId: 'g1',
        channelId: 'regular-ticket',
        channel: { name: '📘-ticket' },
        content: '5.99 AED',
        member: { roles: { cache: new Set(['role1']) } },
        reply: async (p) => msgReplies.push(p),
        react: async () => {},
    }, ctx);
    assert.equal(msgReplies.length, 0);
});

test('regular ticket images are ignored by handleProof when AUTO_BUY_CHANNEL_ID is configured', async () => {
    const { ctx, store } = setupWorld();
    store.setTicket('reg-tk', 'buyer1');
    store.createOrder({ channelId: 'reg-tk', buyerId: 'buyer1', itemKey: 'nitro', amountMinor: 1899, currency: 'SAR', source: 'staff', autoRoom: false });
    const replies = [];
    await storeBot.handleProof({
        author: { id: 'buyer1', bot: false },
        guildId: 'g1',
        channelId: 'reg-tk',
        attachments: new Map([['a', { contentType: 'image/png', url: 'https://cdn.example/p.png', name: 'p.png' }]]),
        reply: async (m) => replies.push(m.content),
        react: async () => {},
    }, ctx);
    assert.equal(replies.length, 0);
});

test('the stock number is a clear grey button, and pressing it answers', async () => {
    const { ctx, store } = setupWorld();
    const json = JSON.stringify(autoBuy.buildStorefrontPayload(store, ctx.config).components[0].toJSON());
    assert.match(json, /"style":2[^}]*"custom_id":"autobuy_qty:nitro"|"custom_id":"autobuy_qty:nitro"[^}]*"style":2/);
    const replies = [];
    await handleInteraction({
        customId: 'autobuy_qty:nitro', user: { id: 'u' }, isButton: () => true, isAutocomplete: () => false,
        isChatInputCommand: () => false, isModalSubmit: () => false, reply: async (p) => replies.push(p),
    }, ctx);
    assert.match(replies[0].content, /3/);
});
