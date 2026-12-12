'use strict';
/**
 * Interactive Admin Stock Manager.
 *
 * Gives owners/staff a clickable menu (in ADMIN_CHANNEL_ID and via `/stock manage`):
 *   - Click any item button ("➕ Nitro (1)") to paste & add more codes immediately.
 *   - Pick any item from the dropdown to VIEW its codes, add codes, edit price, delete a specific code, or delete the item.
 *   - Click "منتج جديد" to create a new product with price & codes.
 */
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
    ModalBuilder,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle,
} = require('discord.js');
const price = require('./price');
const { splitCodes } = require('./store');
const { isOwner } = require('./config');

const EPHEMERAL = MessageFlags.Ephemeral;
const STOCK_ADD_BTN = 'stock_add_btn:';
const STOCK_ADD_MODAL = 'stock_add_modal:';
const STOCK_MANAGE_SELECT = 'stock_manage_select';
const STOCK_PRICE_BTN = 'stock_price_btn:';
const STOCK_PRICE_MODAL = 'stock_price_modal:';
const STOCK_DELCODE_BTN = 'stock_delcode_btn:';
const STOCK_DELCODE_MODAL = 'stock_delcode_modal:';
const STOCK_DELITEM_BTN = 'stock_delitem_btn:';
const STOCK_NEW_BTN = 'stock_new_btn';
const STOCK_NEW_MODAL = 'stock_new_modal';
const STOCK_REFRESH_BTN = 'stock_refresh_btn';

const COLOR_BRAND = '#506EBD';
const SAR_EMOJI = '<:__:1556715244267634728>';
const BOX_ID = '1556714888330747925';

const hasAdminAccess = (member, userId, config) =>
    Boolean(member?.roles?.cache?.has?.(config?.REQUIRED_ROLE_ID)) || isOwner(userId ?? member?.id ?? member?.user?.id, config);

const formatPrice = (item) => {
    if (!item.priceMinor) return 'بدون سعر';
    const num = price.formatMinor(item.priceMinor);
    return String(item.currency || 'SAR').toUpperCase() === 'SAR' ? `${num} ${SAR_EMOJI}` : `${num} ${item.currency}`;
};

function buildItemDetailPayload(key, item, config) {
    const numbered = item.codes.length
        ? item.codes.map((c, i) => `${i + 1}. \`${c}\``)
        : ['*(المخزون فاضي حالياً)*'];
    let body = '';
    for (const line of numbered) {
        if ((body + '\n' + line).length > 3200) {
            body += `\n... وباقي ${item.codes.length - body.split('\n').length} أكواد أخرى.`;
            break;
        }
        body += (body ? '\n' : '') + line;
    }

    const embed = new EmbedBuilder()
        .setColor(COLOR_BRAND)
        .setTitle(`📦 تفاصيل المنتج: ${item.name}`)
        .setDescription([
            `السعر: **${formatPrice({ priceMinor: item.priceMinor, currency: item.currency || 'SAR' })}** · المخزون: **${item.codes.length}**`,
            '',
            '**الأكواد الموجودة حالياً:**',
            body,
        ].join('\n'))
        .setFooter({ text: config.FOOTER_TEXT || 'VOLA PAY' });

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${STOCK_ADD_BTN}${key}`).setLabel('إضافة أكواد').setEmoji('➕').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`${STOCK_PRICE_BTN}${key}`).setLabel('تعديل السعر').setEmoji('💰').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`${STOCK_DELCODE_BTN}${key}`).setLabel('حذف كود').setEmoji('🧹').setStyle(ButtonStyle.Secondary).setDisabled(item.codes.length === 0),
        new ButtonBuilder().setCustomId(`${STOCK_DELITEM_BTN}${key}`).setLabel('حذف المنتج').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
    );
    return { embeds: [embed], components: [row], flags: EPHEMERAL };
}

function buildStockMenuPayload(store, config) {
    const items = store.listItems().slice(0, 15);
    const lines = items.length
        ? items.map((i) => `• **${i.name}** — السعر: **${formatPrice(i)}** · المخزون: **${i.stock}**`)
        : ['المخزون فاضي حالياً. اضغط **منتج جديد** لإضافة أول منتج.'];

    const embed = new EmbedBuilder()
        .setColor(COLOR_BRAND)
        .setTitle('📦 إدارة المخزون والأسعار')
        .setDescription([
            ...lines,
            '',
            '• اضغط على اسم المنتج بالأسفل لإضافة أكواد مباشرة.',
            '• أو اختر المنتج من القائمة لعرض الأكواد / تعديل السعر / الحذف.',
        ].join('\n'))
        .setFooter({ text: config.FOOTER_TEXT || 'VOLA PAY' });

    const components = [];
    for (let i = 0; i < items.length; i += 5) {
        const row = new ActionRowBuilder();
        for (const item of items.slice(i, i + 5)) {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId(`${STOCK_ADD_BTN}${item.key}`)
                    .setLabel(`➕ ${item.name} (${item.stock})`.slice(0, 80))
                    .setStyle(ButtonStyle.Primary)
            );
        }
        components.push(row);
    }

    if (items.length > 0) {
        components.push(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(STOCK_MANAGE_SELECT)
                    .setPlaceholder('⚙️ عرض الأكواد / تعديل السعر / حذف منتج...')
                    .addOptions(
                        items.map((item) => ({
                            label: item.name.slice(0, 100),
                            description: `السعر: ${item.priceMinor ? price.formatMinor(item.priceMinor) : 'غير محدد'} · المخزون: ${item.stock}`.slice(0, 100),
                            value: item.key,
                        }))
                    )
            )
        );
    }

    components.push(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(STOCK_NEW_BTN)
                .setLabel('منتج جديد')
                .setEmoji({ id: BOX_ID })
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId(STOCK_REFRESH_BTN)
                .setLabel('تحديث القائمة')
                .setEmoji('🔄')
                .setStyle(ButtonStyle.Secondary)
        )
    );

    return { embeds: [embed], components };
}

async function syncAdminStockPanel(ctx, { channelId, forceNew = false } = {}) {
    const { config, store, client } = ctx;
    const targetId = channelId || config.ADMIN_CHANNEL_ID;
    if (!targetId || !client?.channels?.fetch) return null;

    let channel;
    try {
        channel = await client.channels.fetch(targetId);
    } catch {
        return null;
    }
    if (!channel?.isTextBased?.()) return null;

    const payload = buildStockMenuPayload(store, config);
    const saved = store.getAdminPanel();

    if (!forceNew && saved && saved.channelId === targetId && saved.messageId) {
        try {
            const existing = await channel.messages.fetch(saved.messageId);
            await existing.edit(payload);
            return existing;
        } catch { /* post fresh below */ }
    }

    const sent = await channel.send(payload);
    store.setAdminPanel(channel.id, sent.id);
    return sent;
}

async function refreshAllPanels(ctx) {
    const autoBuy = require('./autoBuy');
    await Promise.all([
        autoBuy.syncStorefront(ctx).catch(() => {}),
        syncAdminStockPanel(ctx).catch(() => {}),
    ]);
}

function isStockMenuInteraction(interaction) {
    const id = interaction.customId || '';
    if (interaction.isButton?.()) {
        return id.startsWith(STOCK_ADD_BTN)
            || id.startsWith(STOCK_PRICE_BTN)
            || id.startsWith(STOCK_DELCODE_BTN)
            || id.startsWith(STOCK_DELITEM_BTN)
            || id === STOCK_NEW_BTN
            || id === STOCK_REFRESH_BTN;
    }
    if (interaction.isStringSelectMenu?.()) return id === STOCK_MANAGE_SELECT;
    if (interaction.isModalSubmit?.()) {
        return id.startsWith(STOCK_ADD_MODAL)
            || id.startsWith(STOCK_PRICE_MODAL)
            || id.startsWith(STOCK_DELCODE_MODAL)
            || id === STOCK_NEW_MODAL;
    }
    return false;
}

function openPriceModal(interaction, key, item) {
    const modal = new ModalBuilder()
        .setCustomId(`${STOCK_PRICE_MODAL}${key}`)
        .setTitle(`تعديل سعر: ${item.name}`.slice(0, 45))
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('amount')
                    .setLabel('السعر الجديد بالريال')
                    .setStyle(TextInputStyle.Short)
                    .setValue(item.priceMinor ? price.plainMinor(item.priceMinor) : '')
                    .setRequired(true)
                    .setMaxLength(20)
            )
        );
    return interaction.showModal(modal);
}

async function handleStockMenuInteraction(interaction, ctx) {
    const { config, store } = ctx;
    if (!hasAdminAccess(interaction.member, interaction.user?.id, config)) {
        return interaction.reply({ content: '❌ هذا القسم للإدارة والملاك فقط.', flags: EPHEMERAL });
    }

    const id = interaction.customId || '';

    if (interaction.isButton?.()) {
        if (id === STOCK_REFRESH_BTN) {
            return interaction.update(buildStockMenuPayload(store, config));
        }

        if (id === STOCK_NEW_BTN) {
            const modal = new ModalBuilder()
                .setCustomId(STOCK_NEW_MODAL)
                .setTitle('إضافة منتج جديد')
                .addComponents(
                    new ActionRowBuilder().addComponents(
                        new TextInputBuilder().setCustomId('name').setLabel('اسم المنتج').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60)
                    ),
                    new ActionRowBuilder().addComponents(
                        new TextInputBuilder().setCustomId('price').setLabel('السعر بالريال (مثال: 18.99)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20)
                    ),
                    new ActionRowBuilder().addComponents(
                        new TextInputBuilder().setCustomId('codes').setLabel('الأكواد / الروابط (كل كود بسطر أو مسافة)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000)
                    ),
                );
            return interaction.showModal(modal);
        }

        if (id.startsWith(STOCK_ADD_BTN)) {
            const key = id.slice(STOCK_ADD_BTN.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            const modal = new ModalBuilder()
                .setCustomId(`${STOCK_ADD_MODAL}${key}`)
                .setTitle(`إضافة أكواد: ${item.name}`.slice(0, 45))
                .addComponents(
                    new ActionRowBuilder().addComponents(
                        new TextInputBuilder()
                            .setCustomId('codes')
                            .setLabel('الصق الأكواد / الروابط الجديدة (سطر أو مسافة)')
                            .setStyle(TextInputStyle.Paragraph)
                            .setPlaceholder('https://discord.gift/...\nhttps://discord.gift/...')
                            .setRequired(true)
                            .setMaxLength(4000)
                    )
                );
            return interaction.showModal(modal);
        }

        if (id.startsWith(STOCK_PRICE_BTN)) {
            const key = id.slice(STOCK_PRICE_BTN.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            return openPriceModal(interaction, key, item);
        }

        if (id.startsWith(STOCK_DELCODE_BTN)) {
            const key = id.slice(STOCK_DELCODE_BTN.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            const modal = new ModalBuilder()
                .setCustomId(`${STOCK_DELCODE_MODAL}${key}`)
                .setTitle(`حذف كود من: ${item.name}`.slice(0, 45))
                .addComponents(
                    new ActionRowBuilder().addComponents(
                        new TextInputBuilder()
                            .setCustomId('target')
                            .setLabel('اكتب رقم الكود (مثل 1) أو الصق الكود نفسه')
                            .setStyle(TextInputStyle.Short)
                            .setRequired(true)
                            .setMaxLength(500)
                    )
                );
            return interaction.showModal(modal);
        }

        if (id.startsWith(STOCK_DELITEM_BTN)) {
            const key = id.slice(STOCK_DELITEM_BTN.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            await interaction.deferReply({ flags: EPHEMERAL });
            const name = item.name;
            store.removeItem(key);
            await refreshAllPanels(ctx);
            return interaction.editReply({ content: `🗑️ تم حذف المنتج **${name}** بكل أكواده.` });
        }
    }

    if (interaction.isStringSelectMenu?.() && id === STOCK_MANAGE_SELECT) {
        const key = interaction.values?.[0];
        const item = store.getItem(key);
        if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
        return interaction.reply(buildItemDetailPayload(key, item, config));
    }

    if (interaction.isModalSubmit?.()) {
        if (id.startsWith(STOCK_ADD_MODAL)) {
            const key = id.slice(STOCK_ADD_MODAL.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            const codes = splitCodes(interaction.fields.getTextInputValue('codes'));
            if (codes.length === 0) return interaction.reply({ content: '❌ اكتب كود أو رابط واحد على الأقل.', flags: EPHEMERAL });

            await interaction.deferReply({ flags: EPHEMERAL });
            const res = store.addStock(key, codes);
            await refreshAllPanels(ctx);
            const dup = res.skipped ? ` (${res.skipped} مكرر تم تجاهله)` : '';
            return interaction.editReply({
                content: `✅ تم إضافة **${res.added}** لـ **${res.item.name}**${dup}.\n📦 المخزون الآن: **${res.item.codes.length}**`,
            });
        }

        if (id.startsWith(STOCK_DELCODE_MODAL)) {
            const key = id.slice(STOCK_DELCODE_MODAL.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            const target = interaction.fields.getTextInputValue('target').trim();
            let removed = null;
            if (/^\d+$/.test(target)) {
                const idx = Number(target) - 1;
                if (idx >= 0 && idx < item.codes.length) {
                    removed = item.codes.splice(idx, 1)[0];
                }
            } else {
                const idx = item.codes.indexOf(target);
                if (idx !== -1) removed = item.codes.splice(idx, 1)[0];
            }
            if (!removed) {
                return interaction.reply({ content: `❌ ما لقيت هذا الكود في **${item.name}**.`, flags: EPHEMERAL });
            }
            await interaction.deferReply({ flags: EPHEMERAL });
            store.save();
            await refreshAllPanels(ctx);
            return interaction.editReply({
                content: `🧹 تم حذف الكود \`${removed}\` من **${item.name}**.\n📦 المخزون المتبقي: **${item.codes.length}**`,
            });
        }

        if (id.startsWith(STOCK_PRICE_MODAL)) {
            const key = id.slice(STOCK_PRICE_MODAL.length);
            const item = store.getItem(key);
            if (!item) return interaction.reply({ content: '❌ هذا المنتج غير موجود.', flags: EPHEMERAL });
            const raw = interaction.fields.getTextInputValue('amount').trim();
            const parsed = price.findPrice(raw, { allowBare: true, defaultCurrency: config.DEFAULT_CURRENCY || 'SAR' });
            if (!parsed || !price.isValidAmount(parsed.minor, config.MAX_AMOUNT || 100000)) {
                return interaction.reply({ content: '❌ السعر غير صحيح.', flags: EPHEMERAL });
            }
            await interaction.deferReply({ flags: EPHEMERAL });
            store.setPrice(key, parsed.minor, parsed.currency);
            await refreshAllPanels(ctx);
            return interaction.editReply({
                content: `✅ صار سعر **${item.name}** الآن **${price.formatMinor(parsed.minor)} ${SAR_EMOJI}**`,
            });
        }

        if (id === STOCK_NEW_MODAL) {
            const name = interaction.fields.getTextInputValue('name').trim();
            const rawPrice = interaction.fields.getTextInputValue('price').trim();
            const rawCodes = interaction.fields.getTextInputValue('codes') || '';
            const parsed = price.findPrice(rawPrice, { allowBare: true, defaultCurrency: config.DEFAULT_CURRENCY || 'SAR' });
            if (!name || !parsed || !price.isValidAmount(parsed.minor, config.MAX_AMOUNT || 100000)) {
                return interaction.reply({ content: '❌ تأكد من كتابة اسم المنتج والسعر بشكل صحيح.', flags: EPHEMERAL });
            }
            await interaction.deferReply({ flags: EPHEMERAL });
            const codes = splitCodes(rawCodes);
            const { item, added } = store.addStock(name, codes);
            store.setPrice(item.name, parsed.minor, parsed.currency);
            await refreshAllPanels(ctx);
            return interaction.editReply({
                content: `✅ تم إضافة **${item.name}** بسعر **${price.formatMinor(parsed.minor)} ${SAR_EMOJI}** ومخزون **${added}**.`,
            });
        }
    }

    return undefined;
}

module.exports = {
    STOCK_ADD_BTN,
    STOCK_ADD_MODAL,
    STOCK_MANAGE_SELECT,
    STOCK_PRICE_BTN,
    STOCK_PRICE_MODAL,
    STOCK_DELCODE_BTN,
    STOCK_DELCODE_MODAL,
    STOCK_DELITEM_BTN,
    STOCK_NEW_BTN,
    STOCK_NEW_MODAL,
    STOCK_REFRESH_BTN,
    buildStockMenuPayload,
    buildItemDetailPayload,
    syncAdminStockPanel,
    isStockMenuInteraction,
    handleStockMenuInteraction,
};
