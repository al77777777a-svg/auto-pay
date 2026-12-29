'use strict';
/**
 * Auto-Buy Storefront Panel & Private Order Rooms.
 *
 * Flow:
 *   1. Live storefront message in AUTO_BUY_CHANNEL_ID (Components V2) showing every priced item + stock count.
 *   2. Customer clicks "شراء" -> opens a private room `طلب-شراء-<number>` under AUTO_BUY_CATEGORY_ID.
 *   3. Room shows order summary + Ziina Pay Now link + expiry countdown + manual confirm & cancel buttons.
 *   4. Customer pays and posts screenshot in the room -> AI verifies & notifies owners (and auto-confirms if AUTO_CONFIRM=true),
 *      or owner/staff confirms manually with "✅ تأكيد الدفع".
 *   5. Product is delivered to DM + room, storefront refreshes, and room closes cleanly.
 */
const {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    EmbedBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    ModalBuilder,
    OverwriteType,
    PermissionFlagsBits,
    SeparatorBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle,
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const { dualTimeLine } = require('./dualTime');
const price = require('./price');
const { buildPayUrl, IMAGE_NAME } = require('./invoice');
const { renderInvoiceImage } = require('./invoiceImage');
const { quantityModal, readQuantity } = require('./quantity');
const { ownerIdsOf, isOwner } = require('./config');
const stockMenu = require('./stockMenu');

const EPHEMERAL = MessageFlags.Ephemeral;
const AUTOBUY_PREFIX = 'autobuy:';
const AUTOBUY_QTY_BADGE = 'autobuy_qty:';
const ORDER_CANCEL_PREFIX = 'order_cancel:';
const ORDER_CLOSE_PREFIX = 'order_close:';
const ORDER_DELETE_PREFIX = 'order_delete:';
const ORDER_QTY_PREFIX = 'order_qty:';
const ORDER_QTY_MODAL_PREFIX = 'order_qty_modal:';
const CONFIRM_PREFIX = 'pay_confirm:';
const BUY_QTY_MODAL_PREFIX = 'autobuy_new:';

const PANEL_ACCENT = 0x506EBD;
const BANNER_NAME = 'store-banner.png';
const BANNER_FILE = path.join(__dirname, BANNER_NAME); // replace this picture to change the store banner
const COLOR_PENDING = '#506EBD';
const COLOR_PAID = '#2ECC71';
const COLOR_CANCELLED = '#F39C12';

const EMOJI = {
    CART: '<:__:1556715308423847997>',
    CART_ID: '1556715308423847997',
    BOX: '<:__:1556714888330747925>',
    BOX_ID: '1556714888330747925',
    SAR: '<:__:1556715244267634728>',
    BAG: '<:__:1556714262565617744>',
    NITRO: '<:__:1556714010366181426>',
    BOOST: '<:__:1556714814347280404>',
    CHECK: '<:__:1556714076619673600>',
    CHECK_ID: '1556714076619673600',
    CROSS: '<:__:1556715529836957777>',
    CROSS_ID: '1556715529836957777',
    PAY: '<:__:1556715470437089461>',
    PAY_ID: '1556715470437089461',
    LINK_ID: '1556715211237363762',
};

const timers = new Map();

const hasStaffAccess = (member, userId, config) =>
    Boolean(member?.roles?.cache?.has?.(config?.REQUIRED_ROLE_ID)) || isOwner(userId ?? member?.id ?? member?.user?.id, config);

const itemEmoji = (name) => {
    const n = String(name || '').toLowerCase();
    if (n.includes('nitro') || n.includes('نيترو')) return EMOJI.NITRO;
    if (n.includes('boost') || n.includes('بوست')) return EMOJI.BOOST;
    return EMOJI.BOX;
};

const formatMoney = (minor, currency = 'SAR') => {
    const num = price.formatMinor(minor);
    return String(currency || 'SAR').toUpperCase() === 'SAR'
        ? `${num} ${EMOJI.SAR}`
        : `${num} ${currency}`;
};

/** Build the live storefront panel message in #auto-buy (Components V2). */
function buildStorefrontPayload(store, config) {
    const items = store.listItems().filter((i) => i.priceMinor > 0).slice(0, 12);
    const container = new ContainerBuilder().setAccentColor(PANEL_ACCENT);
    const files = [];
    if (fs.existsSync(BANNER_FILE)) {
        files.push(new AttachmentBuilder(BANNER_FILE, { name: BANNER_NAME }));
        container.addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL(`attachment://${BANNER_NAME}`)));
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## ${EMOJI.CART} المتجر التلقائي\nاختر المنتج و اضغط **شراء** — يوصلك طلبك بالخاص بعد تأكيد الدفع`));

    container.addSeparatorComponents(new SeparatorBuilder());

    if (items.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent('⏳ لا توجد منتجات متاحة حالياً. أضف منتجات عبر `/stock add` و`/stock price`.')
        );
    } else {
        items.forEach((item, idx) => {
            const icon = itemEmoji(item.name);
            container.addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`### ${icon} ${item.name}\nالسعر : **${formatMoney(item.priceMinor, item.currency)}**`)
            );
            container.addActionRowComponents(
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`${AUTOBUY_PREFIX}${item.key}`)
                        .setLabel(item.stock > 0 ? 'شراء' : 'نفدت الكمية')
                        .setEmoji({ id: EMOJI.CART_ID })
                        .setStyle(item.stock > 0 ? ButtonStyle.Primary : ButtonStyle.Secondary)
                        .setDisabled(item.stock <= 0),
                    new ButtonBuilder()
                        .setCustomId(`${AUTOBUY_QTY_BADGE}${item.key}`)
                        .setLabel(`الكمية : ${item.stock}`)
                        .setEmoji({ id: EMOJI.BOX_ID })
                        // not disabled: Discord greys disabled buttons out and the number is hard to see
                        .setStyle(ButtonStyle.Secondary),
                )
            );
            if (idx < items.length - 1) container.addSeparatorComponents(new SeparatorBuilder());
        });
    }

    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# الاستلام بالخاص وفي الروم بعد تأكيد الدفع • ${config.FOOTER_TEXT || 'VOLA PAY'}`)
    );

    if (/^https:\/\//i.test(config.STORE_URL || '')) {
        container.addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('المتجر بالموقع').setEmoji({ id: EMOJI.LINK_ID }).setStyle(ButtonStyle.Link).setURL(config.STORE_URL)));
    }

    return {
        components: [container],
        files,
        flags: MessageFlags.IsComponentsV2,
    };
}

/** Post or update the storefront panel in AUTO_BUY_CHANNEL_ID. */
async function syncStorefront(ctx, { channelId, forceNew = false } = {}) {
    const { config, store, client } = ctx;
    const targetId = channelId || config.AUTO_BUY_CHANNEL_ID;
    if (!targetId || !client?.channels?.fetch) return null;

    let channel;
    try {
        channel = await client.channels.fetch(targetId);
    } catch (err) {
        console.warn(`⚠️  Could not fetch Auto-Buy channel ${targetId}: ${err.message}`);
        return null;
    }
    if (!channel?.isTextBased?.()) return null;

    const payload = buildStorefrontPayload(store, config);
    const saved = store.getPanel();

    if (!forceNew && saved && saved.channelId === targetId && saved.messageId) {
        try {
            const existing = await channel.messages.fetch(saved.messageId);
            await existing.edit({ ...payload, attachments: [] }); // replace the banner, don't add a second one
            return existing;
        } catch { /* message was deleted -> post a fresh one */ }
    }

    const sent = await channel.send(payload);
    store.setPanel(channel.id, sent.id);
    return sent;
}

function buildOrderCardEmbed(order, itemName, config, state = 'pending') {
    const unitMinor = order.unitMinor ?? order.amountMinor;
    const qty = order.qty || 1;
    const color = state === 'paid' ? COLOR_PAID : state === 'cancelled' ? COLOR_CANCELLED : COLOR_PENDING;
    const statusLine = state === 'paid'
        ? `${EMOJI.CHECK} **تم تأكيد الطلب والدفع**`
        : state === 'cancelled'
            ? `${EMOJI.CROSS} **الطلب ملغي**`
            : '';
    const footerLabel = state === 'paid' ? 'مكتمل' : state === 'cancelled' ? 'ملغي' : 'قيد الانتظار';

    const stateText = state === 'paid' ? `${EMOJI.CHECK} مدفوع` : state === 'cancelled' ? `${EMOJI.CROSS} ملغي` : '🟡 بانتظار الدفع';

    const embed = new EmbedBuilder()
        .setColor(color)
        .setTitle(`${EMOJI.BAG} طلب شراء #${order.orderNumber || order.id}`)
        .setDescription([
            `العميل : <@${order.buyerId}>`,
            `### ${itemEmoji(itemName || order.itemKey)} ${itemName || order.itemKey}`,
            statusLine,
        ].filter(Boolean).join('\n'))
        .addFields(
            { name: 'الكمية', value: `**${qty}**`, inline: true },
            { name: 'سعر الوحدة', value: `**${formatMoney(unitMinor, order.currency)}**`, inline: true },
            { name: 'الإجمالي', value: `**${formatMoney(order.amountMinor, order.currency)}**`, inline: true },
            { name: 'الحالة', value: stateText, inline: true },
            { name: 'طريقة الدفع', value: `${EMOJI.PAY} Ziina`, inline: true },
            { name: '🕒 وقت الطلب', value: dualTimeLine(order.createdAt || Date.now(), { separator: '\n' }) },
        )
        .setFooter({ text: `${footerLabel} • ${config.FOOTER_TEXT || 'VOLA PAY'}` });
    if (config.THUMBNAIL_URL) embed.setThumbnail(config.THUMBNAIL_URL);
    return embed;
}

function mentionUsersOf(config) {
    return [...new Set(
        String(config?.AUTO_BUY_MENTION_USERS || '')
            .split(/[\s,;]+/)
            .map((s) => s.trim())
            .filter(Boolean)
    )];
}

function buildPaymentMessagePayload(order, config, itemStock = 1, { includeStaffMentions = true } = {}) {
    const payAedMinor = price.toAedMinor(order.amountMinor, order.currency, config.SAR_TO_AED);
    const payUrl = buildPayUrl(config.ZIINA_LINK, payAedMinor);
    const expSec = Math.floor((Date.parse(order.expiresAt) || (Date.now() + 15 * 60000)) / 1000);

    const embed = new EmbedBuilder()
        .setColor(COLOR_PENDING)
        .setTitle(`${EMOJI.PAY} الدفع عبر Ziina`)
        .setDescription([
            `## المطلوب : ${formatMoney(order.amountMinor, order.currency)}`,
            '**1️⃣** اضغط **Pay Now** وادفع المبلغ نفسه',
            '**2️⃣** صوّر شاشة الدفع **كاملة بدون قص**',
            '**3️⃣** ارسل الصورة **هنا** في نفس الروم',
            '',
            `⏱️ ينتهي الطلب <t:${expSec}:R> إذا ما وصلت صورة.`,
        ].join('\n'))
        .setFooter({ text: config.FOOTER_TEXT || 'VOLA PAY' });

    const files = [];
    try {
        const png = renderInvoiceImage({ amountText: price.formatMinor(order.amountMinor), currency: order.currency, design: config.INVOICE_DESIGN });
        files.push(new AttachmentBuilder(png, { name: IMAGE_NAME }));
        embed.setImage(`attachment://${IMAGE_NAME}`);
    } catch (err) {
        console.error('⚠️  Could not draw the invoice photo:', err.message);
    }

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Pay Now').setEmoji({ id: EMOJI.LINK_ID }).setURL(payUrl).setStyle(ButtonStyle.Link),
        new ButtonBuilder().setCustomId(`${CONFIRM_PREFIX}${order.id}`).setLabel('تأكيد الدفع').setEmoji({ id: EMOJI.CHECK_ID }).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`${ORDER_CANCEL_PREFIX}${order.id}`).setLabel('إلغاء الطلب').setEmoji({ id: EMOJI.CROSS_ID }).setStyle(ButtonStyle.Danger),
    );
    if (itemStock > 1) {
        row.addComponents(
            new ButtonBuilder().setCustomId(`${ORDER_QTY_PREFIX}${order.id}`).setLabel('تعديل الكمية').setEmoji({ id: EMOJI.BOX_ID }).setStyle(ButtonStyle.Secondary)
        );
    }

    const extraUsers = includeStaffMentions ? mentionUsersOf(config).filter((id) => id !== order.buyerId) : [];
    const roleId = includeStaffMentions ? config?.AUTO_BUY_MENTION_ROLE_ID : null;
    const mentionParts = [
        `<@${order.buyerId}>`,
        ...extraUsers.map((id) => `<@${id}>`),
        roleId ? `<@&${roleId}>` : null,
    ].filter(Boolean);

    return {
        content: mentionParts.join(' '),
        embeds: [embed],
        components: [row],
        files,
        allowedMentions: {
            users: [order.buyerId, ...extraUsers],
            roles: roleId ? [roleId] : [],
        },
    };
}

function clearOrderTimer(orderId) {
    const t = timers.get(orderId);
    if (t) {
        clearTimeout(t);
        timers.delete(orderId);
    }
}

function scheduleHideFromBuyer(channel, buyerId, delayMs = 8000) {
    if (!buyerId || !channel?.permissionOverwrites?.edit) return;
    const hide = () => {
        channel.permissionOverwrites.edit(buyerId, { ViewChannel: false, SendMessages: false }).catch(() => {});
    };
    if (delayMs <= 0) {
        hide();
        return;
    }
    const timer = setTimeout(hide, delayMs);
    timer.unref?.();
}

function adminPaidRow(orderId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${ORDER_CLOSE_PREFIX}${orderId}`)
            .setLabel('تأكيد وإغلاق التكت')
            .setEmoji('🔒')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`${ORDER_DELETE_PREFIX}${orderId}`)
            .setLabel('حذف التكت')
            .setEmoji('🗑️')
            .setStyle(ButtonStyle.Danger)
    );
}

function adminDeleteRow(orderId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${ORDER_DELETE_PREFIX}${orderId}`)
            .setLabel('حذف التكت')
            .setEmoji('🗑️')
            .setStyle(ButtonStyle.Danger)
    );
}

async function closeAutoOrderRoom(order, ctx, { reason = 'cancelled', byUserId = null, hideDelayMs = 8000 } = {}) {
    clearOrderTimer(order.id);
    const { store, config, client } = ctx;
    const item = order.itemKey ? store.getItem(order.itemKey) : null;
    const itemName = item?.name || order.itemKey;

    if (order.status === 'pending') store.cancelOrder(order.id, byUserId);
    await syncStorefront(ctx).catch(() => {});
    await stockMenu.syncAdminStockPanel(ctx).catch(() => {});

    let channel = null;
    try {
        channel = await client.channels.fetch(order.channelId);
    } catch { return; }
    if (!channel) return;

    const orderNum = order.orderNumber || order.id;
    await channel.setName?.(`🔒-طلب-شراء-${orderNum}`).catch(() => {});
    if (order.buyerId && channel.permissionOverwrites?.edit) {
        await channel.permissionOverwrites.edit(order.buyerId, { SendMessages: false }).catch(() => {});
    }

    if (order.cardMessageId) {
        try {
            const cardMsg = await channel.messages.fetch(order.cardMessageId);
            await cardMsg.edit({ embeds: [buildOrderCardEmbed(order, itemName, config, 'cancelled')] });
        } catch { /* ignore */ }
    }
    if (order.messageId) {
        try {
            const payMsg = await channel.messages.fetch(order.messageId);
            await payMsg.edit({ components: [] });
        } catch { /* ignore */ }
    }

    const cancelEmbed = new EmbedBuilder()
        .setColor(COLOR_CANCELLED)
        .setTitle(`${EMOJI.CROSS} انلغى الطلب`)
        .setDescription([
            reason === 'timeout'
                ? 'انتهى الوقت المحدد للدفع.'
                : `بواسطة : ${byUserId ? `<@${byUserId}>` : 'النظام'}`,
            'تم إغلاق التكت — سيختفي عن العميل ويبقى محفوظاً لدى الإدارة.',
        ].join('\n'));
    await channel.send({ embeds: [cancelEmbed], components: [adminDeleteRow(order.id)] }).catch(() => {});
    scheduleHideFromBuyer(channel, order.buyerId, hideDelayMs);
}

async function onAutoOrderPaid(order, ctx) {
    clearOrderTimer(order.id);
    if (!order?.autoRoom) return;
    const { store, config, client } = ctx;
    const item = order.itemKey ? store.getItem(order.itemKey) : null;
    const itemName = item?.name || order.itemKey;

    await syncStorefront(ctx).catch(() => {});
    await stockMenu.syncAdminStockPanel(ctx).catch(() => {});

    let channel = null;
    try {
        channel = await client.channels.fetch(order.channelId);
    } catch { return; }
    if (!channel) return;

    const orderNum = order.orderNumber || order.id;
    await channel.setName?.(`✅-طلب-شراء-${orderNum}`).catch(() => {});

    if (order.cardMessageId) {
        try {
            const cardMsg = await channel.messages.fetch(order.cardMessageId);
            await cardMsg.edit({ embeds: [buildOrderCardEmbed(order, itemName, config, 'paid')] });
        } catch { /* ignore */ }
    }
    if (order.messageId) {
        try {
            const payMsg = await channel.messages.fetch(order.messageId);
            await payMsg.edit({ components: [] });
        } catch { /* ignore */ }
    }

    // Paid tickets stay open until an owner/staff clicks "تأكيد وإغلاق التكت"
    await channel.send({
        content: '✅ تم تأكيد الدفع وتسليم الطلب! التكت سيبقى مفتوحاً حتى تضغط الإدارة **🔒 تأكيد وإغلاق التكت**.',
        components: [adminPaidRow(order.id)],
    }).catch(() => {});
}

function scheduleOrderExpiry(order, ctx) {
    clearOrderTimer(order.id);
    if (!order.expiresAt) return;
    const ms = Math.max(0, Date.parse(order.expiresAt) - Date.now());
    const timer = setTimeout(() => {
        timers.delete(order.id);
        const latest = ctx.store.getOrder(order.id);
        // a payment picture was already sent (even an unclear one) -> only staff may close this ticket
        if (latest && latest.status === 'pending' && !(latest.attempts > 0)) {
            closeAutoOrderRoom(latest, ctx, { reason: 'timeout' }).catch(() => {});
        }
    }, ms);
    timer.unref?.();
    timers.set(order.id, timer);
}

function restoreTimers(ctx) {
    for (const order of ctx.store.pendingAutoOrders()) {
        scheduleOrderExpiry(order, ctx);
    }
}

/** after a restart or a lost data file: never reuse the number of a ticket that is still on the server */
async function recoverOrderNumber(ctx) {
    const guild = await ctx.client.guilds?.fetch?.(ctx.config.GUILD_ID);
    const channels = await guild?.channels?.fetch?.();
    for (const channel of channels?.values?.() ?? []) {
        const match = /طلب-شراء-(\d+)$/.exec(channel?.name || '');
        if (match) ctx.store.continueAfter(Number(match[1]));
    }
}

// ================= [ Interaction handlers ] =================
async function handleStockBadge(interaction, ctx) {
    const item = ctx.store.getItem(interaction.customId.slice(AUTOBUY_QTY_BADGE.length));
    const stock = item?.codes.length || 0;
    return interaction.reply({
        content: stock > 0 ? `📦 المتوفر من **${item.name}** : **${stock}**\nاضغط **شراء** عشان تطلب.` : '❌ هذا المنتج خلص حالياً.',
        flags: EPHEMERAL,
    });
}

async function handleBuyButton(interaction, ctx) {
    const key = interaction.customId.slice(AUTOBUY_PREFIX.length);
    const item = ctx.store.getItem(key);
    // more than one in stock: ask how many first (a window must be the first answer to the click)
    if (item?.priceMinor && item.codes.length > 1 && !ctx.store.pendingAutoOrderForBuyer(interaction.user.id)) {
        return interaction.showModal(quantityModal(`${BUY_QTY_MODAL_PREFIX}${key}`, item));
    }
    return openOrderRoom(interaction, ctx, key, 1);
}

async function handleBuyQtyModal(interaction, ctx) {
    const key = interaction.customId.slice(BUY_QTY_MODAL_PREFIX.length);
    const stock = ctx.store.getItem(key)?.codes.length || 0;
    const qty = readQuantity(interaction, stock);
    if (stock > 0 && qty === null) {
        return interaction.reply({ content: `❌ اكتب رقم صحيح بين 1 و ${stock}، واضغط **شراء** مرة ثانية.`, flags: EPHEMERAL });
    }
    return openOrderRoom(interaction, ctx, key, qty || 1);
}

async function openOrderRoom(interaction, ctx, key, qty) {
    await interaction.deferReply({ flags: EPHEMERAL });
    const { config, store, client } = ctx;
    const item = store.getItem(key);
    if (!item || !item.priceMinor) {
        return interaction.editReply({ content: '❌ هذا المنتج غير متوفر حالياً.' });
    }
    if (item.codes.length === 0) {
        return interaction.editReply({ content: `❌ **${item.name}** خلص من المخزون حالياً.` });
    }
    if (qty > item.codes.length) {
        return interaction.editReply({ content: `❌ المتوفر حالياً **${item.codes.length}** بس.` });
    }

    const existing = store.pendingAutoOrderForBuyer(interaction.user.id);
    if (existing) {
        const ch = await interaction.guild?.channels?.fetch?.(existing.channelId).catch(() => null);
        if (ch) {
            return interaction.editReply({
                content: `⚠️ عندك طلب مفتوح حالياً هنا: <#${ch.id}>\nكمل الدفع فيه أو الغه أول قبل ما تفتح طلب جديد.`,
            });
        }
        store.cancelOrder(existing.id, 'system');
    }

    const orderNumber = store.nextOrderSeq();
    const timeoutMin = Number(config.ORDER_TIMEOUT_MIN);
    const safeMin = Number.isFinite(timeoutMin) && timeoutMin > 0 && timeoutMin <= 1440 ? timeoutMin : 15;
    const timeoutMs = safeMin * 60 * 1000;
    const expiresAt = new Date(Date.now() + timeoutMs).toISOString();
    const parentId = config.AUTO_BUY_CATEGORY_ID || interaction.channel?.parentId || null;

    const memberAllow = [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
    ];
    const overwrites = [
        { id: interaction.guild.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, type: OverwriteType.Member, allow: memberAllow },
        {
            id: client.user.id,
            type: OverwriteType.Member,
            allow: [...memberAllow, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageChannels],
        },
    ];
    if (config.REQUIRED_ROLE_ID) {
        const role = await interaction.guild.roles?.fetch?.(config.REQUIRED_ROLE_ID).catch(() => null);
        if (role || !interaction.guild.roles?.fetch) {
            overwrites.push({ id: config.REQUIRED_ROLE_ID, type: OverwriteType.Role, allow: memberAllow });
        }
    }
    for (const ownerId of ownerIdsOf(config)) {
        if (ownerId !== interaction.user.id && ownerId !== client.user.id) {
            const member = await interaction.guild.members?.fetch?.(ownerId).catch(() => null);
            if (member || !interaction.guild.members?.fetch) {
                overwrites.push({ id: ownerId, type: OverwriteType.Member, allow: memberAllow });
            }
        }
    }

    let orderChannel;
    try {
        orderChannel = await interaction.guild.channels.create({
            name: `طلب-شراء-${orderNumber}`,
            type: ChannelType.GuildText,
            parent: parentId || undefined,
            permissionOverwrites: overwrites,
        });
    } catch (err) {
        console.error('❌ Failed to create Auto-Buy channel:', err);
        return interaction.editReply('❌ ما قدرت أفتح روم الطلب (تأكد إن البوت عنده صلاحية Manage Channels).');
    }

    const order = store.createOrder({
        channelId: orderChannel.id,
        buyerId: interaction.user.id,
        itemKey: key,
        qty,
        unitMinor: item.priceMinor,
        amountMinor: item.priceMinor * qty,
        currency: item.currency,
        createdBy: interaction.user.id,
        source: 'auto',
        autoRoom: true,
        orderNumber,
        expiresAt,
    });
    store.setTicket(orderChannel.id, interaction.user.id);

    const cardMsg = await orderChannel.send({ embeds: [buildOrderCardEmbed(order, item.name, config, 'pending')] });
    store.setOrderCardMessage(order.id, cardMsg.id);

    const payMsg = await orderChannel.send(buildPaymentMessagePayload(order, config, item.codes.length));
    store.setOrderMessage(order.id, payMsg.id);

    scheduleOrderExpiry(order, ctx);
    return interaction.editReply(`✅ تم فتح روم الشراء الخاص بك: <#${orderChannel.id}>`);
}

async function handleCancelButton(interaction, ctx) {
    const orderId = interaction.customId.slice(ORDER_CANCEL_PREFIX.length);
    const order = ctx.store.getOrder(orderId);
    if (!order || order.status !== 'pending') {
        return interaction.reply({ content: '⚠️ هذا الطلب منتهي أو ملغي بالفعل.', flags: EPHEMERAL });
    }
    const allowed = interaction.user.id === order.buyerId || hasStaffAccess(interaction.member, interaction.user?.id, ctx.config);
    if (!allowed) {
        return interaction.reply({ content: '❌ ما تقدر تلغي طلب غيرك.', flags: EPHEMERAL });
    }
    if (order.attempts > 0 && !hasStaffAccess(interaction.member, interaction.user?.id, ctx.config)) {
        return interaction.reply({
            content: '⚠️ أرسلت صورة الدفع، الإدارة بتراجعها — ما يقدر أحد يقفل التكت غير الإدارة.',
            flags: EPHEMERAL,
        });
    }
    await interaction.reply({ content: '🔒 جاري إغلاق التكت وحفظه للإدارة...', flags: EPHEMERAL });
    await closeAutoOrderRoom(order, ctx, { reason: 'user', byUserId: interaction.user.id, hideDelayMs: 0 });
    return undefined;
}

async function handleCloseButton(interaction, ctx) {
    if (!hasStaffAccess(interaction.member, interaction.user?.id, ctx.config)) {
        return interaction.reply({ content: '❌ بس الإدارة والملاك يقدرون يقفلون التكت بعد الدفع.', flags: EPHEMERAL });
    }
    const orderId = interaction.customId.slice(ORDER_CLOSE_PREFIX.length);
    const order = ctx.store.getOrder(orderId);
    const channel = interaction.channel || (order?.channelId ? await ctx.client.channels.fetch(order.channelId).catch(() => null) : null);
    if (order?.buyerId && channel?.permissionOverwrites?.edit) {
        await channel.permissionOverwrites.edit(order.buyerId, { ViewChannel: false, SendMessages: false }).catch(() => {});
    }
    await interaction.update({
        content: `🔒 تم قفل التكت بواسطة <@${interaction.user.id}> — اختفى عن العميل وبقي محفوظاً لدى الإدارة.`,
        components: [adminDeleteRow(orderId)],
    });
    return undefined;
}

async function handleDeleteButton(interaction, ctx) {
    if (!hasStaffAccess(interaction.member, interaction.user?.id, ctx.config)) {
        return interaction.reply({ content: '❌ بس الإدارة والملاك يقدرون يحذفون التكت.', flags: EPHEMERAL });
    }
    await interaction.reply({ content: '🗑️ جاري حذف التكت نهائياً...', flags: EPHEMERAL });
    await interaction.channel?.delete?.('Deleted by staff/owner').catch(() => {});
    return undefined;
}

async function handleQtyButton(interaction, ctx) {
    const orderId = interaction.customId.slice(ORDER_QTY_PREFIX.length);
    const order = ctx.store.getOrder(orderId);
    if (!order || order.status !== 'pending') {
        return interaction.reply({ content: '⚠️ هذا الطلب منتهي أو ملغي.', flags: EPHEMERAL });
    }
    const allowed = interaction.user.id === order.buyerId || hasStaffAccess(interaction.member, interaction.user?.id, ctx.config);
    if (!allowed) {
        return interaction.reply({ content: '❌ هذا الطلب مو لك.', flags: EPHEMERAL });
    }
    const item = ctx.store.getItem(order.itemKey);
    const maxQty = item?.codes?.length || 1;
    const modal = new ModalBuilder()
        .setCustomId(`${ORDER_QTY_MODAL_PREFIX}${order.id}`)
        .setTitle(`تعديل الكمية (المتوفر: ${maxQty})`)
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('qty')
                    .setLabel(`اكتب الكمية المطلوبة (من 1 إلى ${maxQty})`)
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setValue(String(order.qty || 1))
                    .setMaxLength(4)
            )
        );
    return interaction.showModal(modal);
}

async function handleQtyModal(interaction, ctx) {
    const orderId = interaction.customId.slice(ORDER_QTY_MODAL_PREFIX.length);
    const order = ctx.store.getOrder(orderId);
    if (!order || order.status !== 'pending') {
        return interaction.reply({ content: '⚠️ هذا الطلب منتهي أو ملغي.', flags: EPHEMERAL });
    }
    const item = ctx.store.getItem(order.itemKey);
    const maxQty = item?.codes?.length || 0;
    const raw = interaction.fields.getTextInputValue('qty').trim();
    const qty = Number(raw);
    if (!Number.isInteger(qty) || qty < 1 || qty > maxQty) {
        return interaction.reply({ content: `❌ اكتب رقم صحيح بين 1 و ${maxQty}.`, flags: EPHEMERAL });
    }

    const updated = ctx.store.updateOrderQty(order.id, qty);
    if (!updated) return interaction.reply({ content: '⚠️ تعذر تحديث الكمية.', flags: EPHEMERAL });

    try {
        const channel = interaction.channel || await ctx.client.channels.fetch(updated.channelId);
        if (updated.cardMessageId) {
            const cardMsg = await channel.messages.fetch(updated.cardMessageId);
            await cardMsg.edit({ embeds: [buildOrderCardEmbed(updated, item.name, ctx.config, 'pending')] });
        }
        if (updated.messageId) {
            const payMsg = await channel.messages.fetch(updated.messageId);
            await payMsg.edit({ ...buildPaymentMessagePayload(updated, ctx.config, maxQty, { includeStaffMentions: false }), attachments: [] });
        }
    } catch { /* ignore */ }

    return interaction.reply({
        content: `✅ تم تحديث الكمية إلى **${qty}** — الإجمالي الجديد: **${formatMoney(updated.amountMinor, updated.currency)}**`,
        flags: EPHEMERAL,
    });
}

async function handleAutoBuyInteraction(interaction, ctx) {
    if (interaction.isButton?.()) {
        const id = interaction.customId || '';
        if (id.startsWith(AUTOBUY_QTY_BADGE)) return handleStockBadge(interaction, ctx);
        if (id.startsWith(AUTOBUY_PREFIX)) return handleBuyButton(interaction, ctx);
        if (id.startsWith(ORDER_CANCEL_PREFIX)) return handleCancelButton(interaction, ctx);
        if (id.startsWith(ORDER_CLOSE_PREFIX)) return handleCloseButton(interaction, ctx);
        if (id.startsWith(ORDER_DELETE_PREFIX)) return handleDeleteButton(interaction, ctx);
        if (id.startsWith(ORDER_QTY_PREFIX)) return handleQtyButton(interaction, ctx);
    }
    if (interaction.isModalSubmit?.()) {
        const id = interaction.customId || '';
        if (id.startsWith(BUY_QTY_MODAL_PREFIX)) return handleBuyQtyModal(interaction, ctx);
        if (id.startsWith(ORDER_QTY_MODAL_PREFIX)) return handleQtyModal(interaction, ctx);
    }
    return undefined;
}

module.exports = {
    AUTOBUY_PREFIX,
    AUTOBUY_QTY_BADGE,
    ORDER_CANCEL_PREFIX,
    ORDER_CLOSE_PREFIX,
    ORDER_DELETE_PREFIX,
    ORDER_QTY_PREFIX,
    ORDER_QTY_MODAL_PREFIX,
    buildStorefrontPayload,
    buildOrderCardEmbed,
    buildPaymentMessagePayload,
    syncStorefront,
    closeAutoOrderRoom,
    onAutoOrderPaid,
    restoreTimers,
    recoverOrderNumber,
    BUY_QTY_MODAL_PREFIX,
    handleAutoBuyInteraction,
};
