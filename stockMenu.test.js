'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('./store');
const stockMenu = require('./stockMenu');
const { handleInteraction } = require('./handlers');

function makeCtx() {
    const store = new Store(null);
    store.addStock('Nitro', ['A1']);
    store.setPrice('Nitro', 1899, 'SAR');
    store.addStock('Nitro Promo ( 3 Months )', []);
    store.setPrice('Nitro Promo ( 3 Months )', 999, 'SAR');

    const config = {
        REQUIRED_ROLE_ID: 'role1',
        OWNER_ID: 'owner1',
        DEFAULT_CURRENCY: 'SAR',
        MAX_AMOUNT: 100000,
        FOOTER_TEXT: 'VOLA PAY',
    };
    const client = { channels: { fetch: async () => null } };
    return { store, config, client };
}

test('stockMenu renders quick-add buttons for Nitro and Nitro Promo and adds codes via modal', async () => {
    const ctx = makeCtx();
    const payload = stockMenu.buildStockMenuPayload(ctx.store, ctx.config);
    const btnLabels = payload.components[0].components.map((b) => b.toJSON().label);
    assert.deepEqual(btnLabels, ['➕ Nitro (1)', '➕ Nitro Promo ( 3 Months ) (0)']);

    // Non-staff user is blocked
    const blocked = [];
    await handleInteraction({
        customId: 'stock_add_btn:nitro',
        user: { id: 'stranger' },
        member: { roles: { cache: new Set() } },
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        reply: async (p) => blocked.push(p),
    }, ctx);
    assert.match(blocked[0].content, /للإدارة والملاك فقط/);

    // Owner clicks Nitro -> modal opens
    const modals = [];
    await handleInteraction({
        customId: 'stock_add_btn:nitro',
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        isButton: () => true,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        showModal: async (m) => modals.push(m.toJSON()),
    }, ctx);
    assert.equal(modals[0].custom_id, 'stock_add_modal:nitro');

    // Owner submits new codes in modal -> stock increases
    const replies = [];
    await handleInteraction({
        customId: 'stock_add_modal:nitro',
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        fields: { getTextInputValue: () => 'CODE2\nCODE3' },
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        deferReply: async () => {},
        editReply: async (p) => replies.push(p),
        reply: async (p) => replies.push(p),
    }, ctx);
    assert.equal(ctx.store.getItem('nitro').codes.length, 3);
    assert.match(replies[0].content, /تم إضافة \*\*2\*\*/);

    // Owner updates Nitro Promo price via price modal
    const priceReplies = [];
    await handleInteraction({
        customId: 'stock_price_modal:nitro promo ( 3 months )',
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        fields: { getTextInputValue: () => '12.5' },
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        deferReply: async () => {},
        editReply: async (p) => priceReplies.push(p),
        reply: async (p) => priceReplies.push(p),
    }, ctx);
    assert.equal(ctx.store.getItem('nitro promo ( 3 months )').priceMinor, 1250);
    assert.match(priceReplies[0].content, /12\.50/);

    // Selecting Nitro from dropdown shows its stored codes + action buttons with exact key
    const viewReplies = [];
    await handleInteraction({
        customId: 'stock_manage_select',
        values: ['nitro'],
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        isButton: () => false,
        isStringSelectMenu: () => true,
        isModalSubmit: () => false,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        reply: async (p) => viewReplies.push(p),
    }, ctx);
    assert.match(viewReplies[0].embeds[0].toJSON().description, /CODE2/);

    // Item where store key ("nitro promo") differs from item.name ("Nitro Promo ( 3 Months )")
    ctx.store.data.items['alias_key'] = { name: 'Nitro Promo ( 3 Months )', codes: ['P1'], priceMinor: 999, currency: 'SAR' };
    const aliasView = [];
    await handleInteraction({
        customId: 'stock_manage_select',
        values: ['alias_key'],
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        isButton: () => false,
        isStringSelectMenu: () => true,
        isModalSubmit: () => false,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        reply: async (p) => aliasView.push(p),
    }, ctx);
    assert.equal(aliasView[0].components[0].components[0].toJSON().custom_id, 'stock_add_btn:alias_key');

    // Owner deletes code #2 from Nitro via delete modal
    const delReplies = [];
    await handleInteraction({
        customId: 'stock_delcode_modal:nitro',
        user: { id: 'owner1' },
        member: { roles: { cache: new Set() } },
        fields: { getTextInputValue: () => '2' },
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => true,
        isAutocomplete: () => false,
        isChatInputCommand: () => false,
        deferReply: async () => {},
        editReply: async (p) => delReplies.push(p),
        reply: async (p) => delReplies.push(p),
    }, ctx);
    assert.deepEqual(ctx.store.getItem('nitro').codes, ['A1', 'CODE3']);
    assert.match(delReplies[0].content, /CODE2/);
});
