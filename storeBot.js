'use strict';
/**
 * Store part of the bot (same bot, same process as the payment invoices).
 *
 * Fully automatic sale:
 *   1. a ticket opens            -> welcome message with one button per item ("Nitro - 18.99 AED")
 *   2. the customer presses one  -> an invoice with Pay Now is created for him
 *   3. he pays and sends a screenshot of the payment page in the ticket
 *   4. the AI reads the screenshot, verify.js checks it against the invoice
 *   5. all good -> the gift link is sent, the owner gets a private message (with the screenshot),
 *                  the buyer is mentioned in the admins' room
 *      not sure  -> staff are told (screenshot attached) and press "تأكيد الدفع" themselves
 *
 * Staff can still make invoices by hand (/pay or "#50 nitro") and always have the manual confirm button.
 *
 * `ctx` = { config, store, client, readProof? }   (readProof exists only when an AI key is set)
 */
const crypto = require('crypto');
const {
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, OverwriteType,
} = require('discord.js');
const price = require('./price');
const { splitCodes } = require('./store');
const { verifyProof, parseScreenTime, REASONS } = require('./verify');
const { ownerIdsOf, isOwner } = require('./config');
const autoBuy = require('./autoBuy');
const stockMenu = require('./stockMenu');
const { quantityModal, readQuantity } = require('./quantity');
const { giveBuyerRole } = require('./rewards');

const EPHEMERAL = MessageFlags.Ephemeral;
const CONFIRM_PREFIX = 'pay_confirm:';
const BUY_PREFIX = 'buy:';
const BUY_QTY_MODAL_PREFIX = 'buy_qty:';
const GREEN = '#2ECC71';
const MAX_ATTEMPTS = 5;                       // screenshots per invoice before staff must look
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// problems that look like cheating: the customer is not told exactly what was noticed, staff are told at once
const SUSPICIOUS = new Set(['tamper', 'duplicate', 'not_ziina', 'total']);

const hasStaffRole = (member, roleId) => Boolean(member?.roles?.cache?.has?.(roleId));
const isStaffOrOwner = (member, userId, config) => hasStaffRole(member, config?.REQUIRED_ROLE_ID) || isOwner(userId ?? member?.id ?? member?.user?.id, config);
const money = (order) => `${price.formatMinor(order.amountMinor)} ${order.currency}`;
const autoEnabled = (ctx) => Boolean(ctx.readProof && ctx.config.PAYMENT_RECEIVER);

/** the green "confirm" button that is added next to Pay Now (manual fallback for staff) */
function confirmButton(orderId) {
    return new ButtonBuilder()
        .setCustomId(`${CONFIRM_PREFIX}${orderId}`)
        .setLabel('تأكيد الدفع')
        .setEmoji('✅')
        .setStyle(ButtonStyle.Success);
}

/** adds the confirm button to the invoice row (the invoice has one row with Pay Now) */
function addConfirmButton(invoice, orderId) {
    const row = invoice.components?.[0];
    if (row?.addComponents) row.addComponents(confirmButton(orderId));
    else invoice.components = [new ActionRowBuilder().addComponents(confirmButton(orderId))];
    return invoice;
}

// ================= [ Ticket greeting ] =================
const prefixesOf = (config) => String(config.TICKET_PREFIX || 'ticket')
    .split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);

function isTicketName(name, config) {
    const lower = String(name || '').toLowerCase();
    return prefixesOf(config).some((prefix) => lower.startsWith(prefix));
}

/** the person who opened the ticket = the member that was given access to the new channel */
function findTicketOwner(channel, botId) {
    const overwrites = channel?.permissionOverwrites?.cache;
    if (!overwrites) return null;
    const found = overwrites.find((o) => o.type === OverwriteType.Member && o.id !== botId);
    return found ? found.id : null;
}

async function fetchMemberOrUser(id, channel, client) {
    const cachedMember = channel?.guild?.members?.cache?.get?.(id);
    if (cachedMember) return cachedMember;
    const cachedUser = client?.users?.cache?.get?.(id);
    if (cachedUser) return { user: cachedUser };
    try {
        const fetchedMember = await channel?.guild?.members?.fetch?.(id);
        if (fetchedMember) return fetchedMember;
    } catch { /* fall back to user fetch */ }
    try {
        const fetchedUser = await client?.users?.fetch?.(id);
        if (fetchedUser) return { user: fetchedUser };
    } catch { /* ignore */ }
    return null;
}

async function isBotAccount(id, channel, client) {
    if (!id) return false;
    if (id === client?.user?.id) return true;
    const entry = await fetchMemberOrUser(id, channel, client);
    return Boolean(entry?.user?.bot ?? entry?.bot);
}

/** Pick the human member who opened the ticket, skipping ticket/helper bots and preferring non-staff. */
async function resolveTicketOwner(channel, ctx) {
    const { config, client } = ctx;
    const botId = client?.user?.id;
    const cache = channel?.permissionOverwrites?.cache;

    let candidateIds = [];
    if (cache && typeof cache.values === 'function') {
        for (const o of cache.values()) {
            if (o.type === OverwriteType.Member && o.id !== botId) candidateIds.push(o.id);
        }
    } else {
        const id = findTicketOwner(channel, botId);
        if (id) candidateIds = [id];
    }

    let staffFallback = null;
    for (const id of candidateIds) {
        const entry = await fetchMemberOrUser(id, channel, client);
        if (entry?.user?.bot || entry?.bot) continue;
        if (config?.REQUIRED_ROLE_ID && hasStaffRole(entry, config.REQUIRED_ROLE_ID)) {
            staffFallback = staffFallback || id;
            continue;
        }
        return id;
    }
    if (staffFallback) return staffFallback;

    // Fallback: some ticket bots ping the opener in their initial welcome message instead of adding a member overwrite right away
    try {
        const msgs = await channel?.messages?.fetch?.({ limit: 5 });
        for (const msg of msgs?.values?.() ?? []) {
            for (const u of msg.mentions?.users?.values?.() ?? []) {
                if (!u.bot && u.id !== botId) return u.id;
            }
        }
    } catch { /* ignore */ }
    return null;
}

const priceText = (item) => (item.priceMinor ? `${price.formatMinor(item.priceMinor)} ${item.currency === 'SAR' ? 'ريال' : item.currency}` : null);

function stockText(store) {
    const items = store.listItems();
    if (!items.length) return 'المتجر ما فيه أغراض حالياً.';
    return items
        .map((item) => {
            const p = priceText(item);
            return item.stock > 0 ? `✅ **${item.name}**${p ? ` — ${p}` : ''}` : `❌ **${item.name}** — خلص`;
        })
        .join('\n');
}

/** one button per item that can be bought now (has a price and is in stock) */
function buyRows(store) {
    const buttons = store.listItems()
        .filter((item) => item.stock > 0 && item.priceMinor && `${BUY_PREFIX}${item.key}`.length <= 100)
        .slice(0, 10)
        .map((item) => new ButtonBuilder()
            .setCustomId(`${BUY_PREFIX}${item.key}`)
            .setLabel(`${item.name} — ${priceText(item)}`.slice(0, 80))
            .setEmoji('🛒')
            .setStyle(ButtonStyle.Primary));
    const rows = [];
    for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(...buttons.slice(i, i + 5)));
    return rows;
}

async function handleChannelCreate(channel, ctx, { delayMs = 1500, sleep } = {}) {
    const { config, store } = ctx;
    if (config.AUTO_BUY_CHANNEL_ID) return; // Auto-Buy uses dedicated storefront & order rooms instead of regular tickets
    if (!channel?.guildId || channel.guildId !== config.GUILD_ID) return;
    if (String(channel.name || '').startsWith('طلب-شراء-')) return;
    if (!channel.isTextBased?.() || !isTicketName(channel.name, config)) return;

    // give the ticket bot a moment to set the permissions and send its own message first
    const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    await wait(delayMs);

    let ownerId = await resolveTicketOwner(channel, ctx);
    if (!ownerId && delayMs > 0) {
        await wait(1500);
        ownerId = await resolveTicketOwner(channel, ctx);
    }
    store.setTicket(channel.id, ownerId);

    const rows = buyRows(store);
    const embed = new EmbedBuilder()
        .setColor('#506EBD')
        .setTitle('🛒 أهلاً فيك في Vola Store')
        .setDescription([
            ownerId ? `هلا والله <@${ownerId}>! نورت 👋` : 'هلا والله! نورتنا 👋',
            rows.length ? '> **1️⃣** اختر الغرض من الأزرار تحت\n> **2️⃣** حدد الكمية\n> **3️⃣** ادفع وارسل صورة الإيصال هنا' : 'قل لنا شو تبي تطلب، وواحد من الستاف بيرسل لك رابط الدفع.',
            '',
            '### 📦 المتوفر عندنا',
            stockText(store),
        ].join('\n'))
        .setFooter({ text: config.FOOTER_TEXT || '' });
    await channel.send({
        embeds: [embed],
        components: rows,
        allowedMentions: { users: ownerId ? [ownerId] : [] },
    });
}

// ================= [ Orders ] =================
/**
 * Saves the order for an invoice a staff member made by hand and puts the confirm button on it.
 * @returns the invoice (with the extra button)
 */
function attachOrder(invoice, ctx, { channelId, staffId, amountMinor, currency, itemKey = null, buyerId = null }) {
    const { store } = ctx;
    const ticket = store.getTicket(channelId);
    const order = store.createOrder({
        channelId,
        createdBy: staffId,
        amountMinor,
        currency,
        itemKey,
        buyerId: buyerId || ticket?.ownerId || null,
        source: 'staff',
    });
    return addConfirmButton(invoice, order.id);
}

/** the customer pressed "Nitro - 18.99 AED": make the invoice */
async function handleBuy(interaction, ctx, { key = interaction.customId.slice(BUY_PREFIX.length), qty = null } = {}) {
    const { config, store } = ctx;
    const item = store.getItem(key);
    const ticket = store.getTicket(interaction.channelId);
    const isStaff = isStaffOrOwner(interaction.member, interaction.user?.id, config);

    let ownerId = ticket?.ownerId || null;
    if (ownerId && await isBotAccount(ownerId, interaction.channel, ctx.client)) {
        ownerId = await resolveTicketOwner(interaction.channel, ctx);
        if (!ownerId && !isStaff && !interaction.user.bot) ownerId = interaction.user.id;
        store.setTicket(interaction.channelId, ownerId);
    }

    if (ownerId && interaction.user.id !== ownerId && !isStaff) {
        return interaction.reply({ content: '❌ هذا التكت مو لك.', flags: EPHEMERAL });
    }
    if (!ownerId && !isStaff && !interaction.user.bot) {
        ownerId = interaction.user.id;
        store.setTicket(interaction.channelId, ownerId);
    }
    if (!item || !item.priceMinor) {
        return interaction.reply({ content: '❌ هذا الغرض مو متوفر حالياً.', flags: EPHEMERAL });
    }
    if (item.codes.length === 0) {
        return interaction.reply({ content: `❌ **${item.name}** خلص من المخزون، جرب بعد شوي.`, flags: EPHEMERAL });
    }

    if (qty === null && item.codes.length > 1) {
        return interaction.showModal(quantityModal(`${BUY_QTY_MODAL_PREFIX}${key}`, item));
    }
    const count = qty ?? 1;
    if (count > item.codes.length) {
        return interaction.reply({ content: `❌ المتوفر حالياً **${item.codes.length}** بس.`, flags: EPHEMERAL });
    }

    const buyerId = (isStaff && ownerId) ? ownerId : interaction.user.id;
    store.cancelPending(interaction.channelId); // a new choice replaces the old unpaid invoice
    const order = store.createOrder({
        channelId: interaction.channelId,
        buyerId,
        itemKey: key,
        qty: count,
        unitMinor: item.priceMinor,
        amountMinor: item.priceMinor * count,
        currency: item.currency,
        createdBy: interaction.user.id,
        source: 'auto',
    });

    const invoice = ctx.buildInvoice({ amountMinor: order.amountMinor, currency: order.currency, discountPercent: 0 }, config);
    addConfirmButton(invoice, order.id);
    const steps = autoEnabled(ctx)
        ? ['1️⃣ اضغط **Pay Now** وادفع.', '2️⃣ بعد الدفع **صوّر الشاشة** (كاملة بدون قص) وارسلها هنا في التكت.', '3️⃣ بنتأكد من الدفع وتوصلك الحاجة أوتوماتيك ✅']
        : ['1️⃣ اضغط **Pay Now** وادفع.', '2️⃣ ارسل صورة الدفع هنا، والستاف بيأكد ويسلمك ✅'];
    await interaction.reply({
        ...invoice,
        content: [`<@${buyerId}> طلبك: **${item.name}**${count > 1 ? ` (×${count})` : ''} — **${money(order)}**`, ...steps].join('\n'),
        allowedMentions: { users: [buyerId] },
    });
    try {
        const sent = await interaction.fetchReply?.();
        if (sent?.id) store.setOrderMessage(order.id, sent.id);
    } catch { /* the invoice is sent; only the "turn green" step is lost */ }
    return undefined;
}

/** the customer answered "how many?" in a normal ticket */
async function handleBuyModal(interaction, ctx) {
    const key = interaction.customId.slice(BUY_QTY_MODAL_PREFIX.length);
    const stock = ctx.store.getItem(key)?.codes.length || 0;
    const qty = readQuantity(interaction, stock);
    if (stock > 0 && qty === null) {
        return interaction.reply({ content: `❌ اكتب رقم صحيح بين 1 و ${stock}.`, flags: EPHEMERAL });
    }
    return handleBuy(interaction, ctx, { key, qty: qty ?? 1 });
}

// ================= [ Delivery + notifications ] =================
async function dmOrNull(client, userId, payload) {
    try {
        const user = await client.users.fetch(userId);
        await user.send(payload);
        return true;
    } catch { return false; }
}

async function deliver(order, ctx, interaction) {
    const { store, client } = ctx;
    const result = { status: 'none', left: null, itemName: null };
    if (!order.itemKey) return result; // no item was chosen for this invoice

    const item = store.getItem(order.itemKey);
    result.itemName = item?.name || order.itemKey;
    const qty = Math.max(1, Math.floor(Number(order.qty) || 1));
    const taken = store.takeCodes(order.itemKey, qty);
    if (!taken) { result.status = 'out_of_stock'; return result; }
    result.left = taken.left;

    const codesBlock = taken.codes.length === 1
        ? taken.codes[0]
        : taken.codes.map((c, i) => `${i + 1}. ${c}`).join('\n');
    const isRegularNitro = /\bnitro\b/i.test(result.itemName) && !/promo|برومو/i.test(result.itemName);
    const warranty = isRegularNitro
        ? '\n\n' + [
            '**عزيزي العميل لكي يشملك ضمان النيترو الرجاء قم بالاتي :**',
            '1 - يرجى تصوير فيديو وانت تقوم بعمل كلايم للنيترو',
            '2 - تروح عند الايميل وتبين ايميلك',
            '3 - تذهب إلى محفظة النيترو [ Subscriptions ] قبل و بعد التفعيل',
            '4 - تقييم في روم التقييمات',
        ].join('\n')
        : '';
    const text = `🎁 **${result.itemName}**${qty > 1 ? ` (×${qty})` : ''}\n${codesBlock}${warranty}\n\nشكراً لك! 💙`;
    let dmSent = false;
    let ticketSent = false;
    if (order.buyerId) {
        dmSent = await dmOrNull(client, order.buyerId, { content: text });
        if (order.channelId) {
            try {
                const channel = await client.channels.fetch(order.channelId);
                await channel.send({ content: `<@${order.buyerId}>\n${text}`, allowedMentions: { users: [order.buyerId] } });
                ticketSent = true;
            } catch { /* handled below */ }
        }
        if (dmSent && ticketSent) result.status = 'delivered_both';
        else if (dmSent) result.status = 'delivered_dm';
        else if (ticketSent) result.status = 'delivered_in_ticket';
    }
    const sent = dmSent || ticketSent;
    if (!sent) {
        // nobody to send it to: give it to the staff member who pressed the button, only he can see it
        try {
            await interaction.followUp({ content: `ما عرفت مين العميل. هذا الغرض سلمه له يدوي:\n${text}`, flags: EPHEMERAL });
            result.status = 'given_to_staff';
        } catch {
            store.returnCodes(order.itemKey, taken.codes); // never lose gift links
            result.status = 'failed';
            result.left += qty;
        }
    }
    if (['delivered_both', 'delivered_dm', 'delivered_in_ticket'].includes(result.status)) store.markDelivered(order.id);
    return result;
}

const DELIVERY_TEXT = {
    delivered_both: '📬 انرسل للعميل في الخاص وفي التكت',
    delivered_dm: '📬 انرسل للعميل في الخاص',
    delivered_in_ticket: '📬 انرسل في التكت (الخاص مقفل)',
    given_to_staff: '⚠️ ما عرفنا العميل — انعطى للستاف يسلمه يدوي',
    out_of_stock: '❌ المخزون خلص — سلّمه يدوي',
    failed: '❌ ما قدرنا نسلمه — الرابط رجع للمخزون',
    none: 'ℹ️ ما انحدد غرض للفاتورة — ما تم تسليم تلقائي',
};

const who = (id) => (id === 'auto' ? '🤖 تحقق أوتوماتيك' : `<@${id}>`);

const clonePayload = (payload) => ({
    ...payload,
    ...(payload.files ? { files: payload.files.map((f) => ({ ...f })) } : {}),
});

async function notify(order, ctx, delivery, { proof = null, read = null } = {}) {
    const { config, client } = ctx;
    const buyer = order.buyerId ? `<@${order.buyerId}>` : 'غير معروف';
    const item = delivery.itemName ? `\n🛍️ الغرض: **${delivery.itemName}**` : '';
    await giveBuyerRole(order.buyerId, ctx);

    const owners = ownerIdsOf(config);
    if (owners.length) {
        const lines = [
            '✅ **تم الدفع**',
            `💰 المبلغ: **${money(order)}**`,
            `👤 العميل: ${buyer}${item}`,
            `🧑‍💼 أكّده: ${who(order.confirmedBy)}`,
            DELIVERY_TEXT[delivery.status],
            `🧾 رقم الطلب: \`${order.id}\``,
        ];
        if (read) {
            lines.push(`🔎 اللي قراه البوت: المستلم **${read.receiver}** · المبلغ **${read.amount}** · المجموع **${read.total}** · الوقت **${read.datetime ?? 'بدون (صورة التطبيق)'}**`);
        }
        if (delivery.left === 0) lines.push(`⚠️ **${delivery.itemName}** خلص من المخزون!`);
        const payload = { content: lines.join('\n') };
        if (proof) payload.files = [{ attachment: proof.buffer, name: proof.name }];
        for (const ownerId of owners) {
            const ok = await dmOrNull(client, ownerId, clonePayload(payload));
            if (!ok) console.warn(`⚠️  Could not send owner ${ownerId} a private message (is OWNER_ID right, and are his DMs open?)`);
        }
    }

    if (config.ADMIN_CHANNEL_ID) {
        try {
            const channel = await client.channels.fetch(config.ADMIN_CHANNEL_ID);
            const what = delivery.itemName ? ` اشترى **${delivery.itemName}**` : ' دفع';
            const users = [order.buyerId].filter(Boolean);
            await channel.send({
                content: `🛒 ${buyer}${what} — **${money(order)}** ✅ تم الدفع (${order.confirmedBy === 'auto' ? '🤖 أوتوماتيك' : `أكّده <@${order.confirmedBy}>`})`,
                allowedMentions: { users },
            });
        } catch (err) {
            console.warn(`⚠️  Could not post in the admins' room: ${err.message}`);
        }
    }
}

/** staff must look at this payment (screenshot attached). They press "تأكيد الدفع" under the invoice if the money arrived. */
async function notifyReview(order, ctx, { reasons, proof, read, title }) {
    const { config, client } = ctx;
    const link = order.messageId ? `https://discord.com/channels/${config.GUILD_ID}/${order.channelId}/${order.messageId}` : `<#${order.channelId}>`;
    const lines = [
        `🔎 **${title}**`,
        `👤 العميل: ${order.buyerId ? `<@${order.buyerId}>` : 'غير معروف'}`,
        `💰 الفاتورة: **${money(order)}**${order.itemKey ? ` — ${order.itemKey}` : ''}`,
        reasons.length ? `⚠️ السبب: ${reasons.map((r) => REASONS[r] || r).join('، ')}` : null,
        read ? `🔎 قراه البوت: المستلم **${read.receiver}** · المبلغ **${read.amount}** · المجموع **${read.total}** · الوقت **${read.datetime}**` : null,
        `إذا الفلوس وصلت في زينة، اضغط **✅ تأكيد الدفع** تحت الفاتورة: ${link}`,
    ].filter(Boolean);
    const payload = { content: lines.join('\n') };
    if (proof) payload.files = [{ attachment: proof.buffer, name: proof.name }];

    if (config.ADMIN_CHANNEL_ID) {
        try {
            const channel = await client.channels.fetch(config.ADMIN_CHANNEL_ID);
            await channel.send({ ...payload, allowedMentions: { parse: [] } });
        } catch (err) { console.warn(`⚠️  Could not post in the admins' room: ${err.message}`); }
    }
    for (const ownerId of ownerIdsOf(config)) {
        const ok = await dmOrNull(client, ownerId, clonePayload(payload));
        if (!ok) console.warn(`⚠️  Could not send review DM to owner ${ownerId} (are his DMs open?)`);
    }
}

/** the invoice after payment: green, short, no picture and no buttons */
function paidView(message, order) {
    const embed = EmbedBuilder.from(message.embeds[0])
        .setColor(GREEN)
        .setTitle('✅ تم الدفع')
        .setDescription(`المبلغ المدفوع : **${money(order)}**\nشكراً لك 💙`)
        .setImage(null);
    // without attachments: [] Discord shows the old price picture above the message
    return { embeds: [embed], components: [], attachments: [] };
}

/** the invoice message turns green (best effort: if it was deleted nothing breaks) */
async function markInvoicePaid(order, ctx) {
    if (!order.messageId) return;
    try {
        const channel = await ctx.client.channels.fetch(order.channelId);
        const msg = await channel.messages.fetch(order.messageId);
        await msg.edit(paidView(msg, order));
    } catch { /* ignore */ }
}

// ================= [ Buttons: confirm (staff) and buy (customer) ] =================
async function handleButton(interaction, ctx) {
    const id = interaction.customId || '';
    if (id.startsWith(BUY_PREFIX)) return handleBuy(interaction, ctx);
    if (!id.startsWith(CONFIRM_PREFIX)) return undefined;
    const { config, store } = ctx;

    if (!isStaffOrOwner(interaction.member, interaction.user?.id, config)) {
        return interaction.reply({ content: '❌ بس الستاف يقدرون يأكدون الدفع.', flags: EPHEMERAL });
    }

    const result = store.confirmOrder(id.slice(CONFIRM_PREFIX.length), interaction.user.id);
    if (!result.ok) {
        const content = result.reason === 'already'
            ? '⚠️ هذي الفاتورة انأكد دفعها من قبل.'
            : '❌ ما لقيت هذا الطلب (يمكن انمسحت بيانات البوت).';
        return interaction.reply({ content, flags: EPHEMERAL });
    }
    const { order } = result;
    for (const used of order.proofs || []) store.recordProof(used); // a confirmed picture can never pay again

    // 1) the invoice turns green and the buttons go away (answers Discord at once)
    await interaction.update(paidView(interaction.message, order));

    // 2) give the item, 3) tell the owner and the admins, 4) close auto-buy room if applicable
    const delivery = await deliver(order, ctx, interaction);
    await notify(order, ctx, delivery);
    if (order.autoRoom) await autoBuy.onAutoOrderPaid(order, ctx);
    else await autoBuy.syncStorefront(ctx).catch(() => {});
    return undefined;
}

// ================= [ The payment screenshot ] =================
const isImage = (a) => /^image\/(png|jpe?g|webp)$/i.test(String(a?.contentType || '').split(';')[0]);

async function download(url, maxBytes = MAX_IMAGE_BYTES, fetchImpl = globalThis.fetch) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('image too big');
    return buffer;
}

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** customer-friendly text for the reasons that are safe to tell him */
function customerReasons(reasons) {
    return reasons.filter((r) => !SUSPICIOUS.has(r)).map((r) => `• ${REASONS[r] || r}`).join('\n');
}

async function handleProof(message, ctx, { fetchImpl } = {}) {
    const { config, store } = ctx;
    if (message.author?.bot || !message.guildId || message.guildId !== config.GUILD_ID) return;
    if (!autoEnabled(ctx)) return;
    const attachment = [...(message.attachments?.values?.() ?? [])].find(isImage);
    if (!attachment) return;
    if (!store.getTicket(message.channelId)) return;
    const order = store.pendingOrderFor(message.channelId, message.author.id);
    if (!order) return;
    if (config.AUTO_BUY_CHANNEL_ID && !order.autoRoom) return; // regular tickets are separate from Auto-Pay

    ctx.inFlight = ctx.inFlight || new Set();
    if (ctx.inFlight.has(order.id)) return; // the previous picture of this invoice is still being checked
    ctx.inFlight.add(order.id);
    try {
        await processProof(message, attachment, order, ctx, fetchImpl);
    } finally {
        ctx.inFlight.delete(order.id);
    }
}

async function processProof(message, attachment, order, ctx, fetchImpl) {
    const { config, store } = ctx;
    const reply = (content) => message.reply({ content, allowedMentions: { repliedUser: false } }).catch(() => {});

    const attempts = store.bumpAttempts(order.id);
    if (attempts > MAX_ATTEMPTS) {
        await reply('وصلت الحد الأقصى من المحاولات. الستاف بيراجع طلبك 🙏');
        return;
    }
    await message.react?.('👀').catch(() => {});

    let buffer;
    try {
        buffer = await download(attachment.url, MAX_IMAGE_BYTES, fetchImpl);
    } catch (err) {
        await reply('ما قدرت أحمّل الصورة، جرب ترسلها مرة ثانية (أقل من 8MB).');
        return;
    }
    const proof = { buffer, name: attachment.name || 'payment.png' };
    const hash = sha256(buffer);

    if (config.DUPLICATE_CHECK !== false && store.isProofUsed({ hash })) {
        await reply('ما قدرت أتحقق من هذي الصورة.\nيتم مراجعة الصورة من قبل الإدارة.');
        await notifyReview(order, ctx, { reasons: ['duplicate'], proof, title: 'صورة دفع مكررة' });
        return;
    }

    let read;
    try {
        read = await ctx.readProof(buffer, String(attachment.contentType || 'image/png').split(';')[0]);
    } catch (err) {
        console.error(`❌ Payment screenshot could not be read: ${err.message}`);
        await reply('ما قدرت أفحص الصورة الحين، الستاف بيراجعها ويسلمك 🙏');
        await notifyReview(order, ctx, { reasons: [], proof, title: 'ما قدر البوت يقرا الصورة (الذكاء الاصطناعي ما رد)' });
        return;
    }

    const verdict = verifyProof(read.data, order, config, {
        isDuplicate: (fingerprint) => store.isProofUsed({ fingerprint }),
    });
    store.addOrderProof(order.id, { hash, fingerprint: verdict.fingerprint });
    const overLimit = config.AUTO_MAX_AMOUNT > 0 && order.amountMinor / 100 > config.AUTO_MAX_AMOUNT;

    if (verdict.ok && !overLimit) {
        if (config.AUTO_CONFIRM === false) {
            await reply('استلمت صورتك ✅ الـ AI تحقق من البيانات بنجاح — بانتظار تأكيد الإدارة للتسليم 🙏');
            await notifyReview(order, ctx, { reasons: [], proof, read: read.data, title: '✅ الـ AI تحقق من الدفع — بانتظار تأكيدك' });
            return;
        }
        const confirmed = store.confirmOrder(order.id, 'auto');
        if (!confirmed.ok) return; // staff pressed the button at the same moment
        store.recordProof({ fingerprint: verdict.fingerprint, hash }); // before the delivery, so it can never be used twice
        await markInvoicePaid(confirmed.order, ctx);
        const delivery = await deliver(confirmed.order, ctx, { followUp: async () => { throw new Error('no staff here'); } });
        await reply(deliveryMessage(delivery, read.data));
        await notify(confirmed.order, ctx, delivery, { proof, read: read.data });
        if (confirmed.order.autoRoom) await autoBuy.onAutoOrderPaid(confirmed.order, ctx);
        else await autoBuy.syncStorefront(ctx).catch(() => {});
        return;
    }

    if (verdict.ok && overLimit) {
        await reply('استلمت صورتك ✅ المبلغ كبير، فالستاف بيراجعه ويسلمك قريب 🙏');
        await notifyReview(order, ctx, { reasons: [], proof, read: read.data, title: 'مبلغ فوق حد التسليم الأوتوماتيك' });
        return;
    }

    if (verdict.manual) {
        const fromApp = verdict.reasons.includes('app_screen');
        await reply(fromApp
            ? 'استلمت صورتك ✅ الستاف بيراجعها ويسلمك قريب 🙏\n(للمرة الجاية: ادفع من زر **Pay Now** وصوّر صفحة الدفع، عشان يتأكد أوتوماتيك).'
            : 'استلمت صورتك ✅ نحتاج تأكيد بسيط من الإدارة، وبنسلمك قريب 🙏');
        await notifyReview(order, ctx, {
            reasons: verdict.reasons, proof, read: read.data,
            title: fromApp ? 'صورة دفع من التطبيق (بدون وقت) — تحتاج مراجعة' : 'المبلغ مطابق — تأكد من الدفع في زينة قبل التأكيد',
        });
        return;
    }

    // not accepted
    const suspicious = verdict.reasons.some((r) => SUSPICIOUS.has(r));
    const shown = customerReasons(verdict.reasons);
    await reply([
        'ما قدرت أتحقق من الدفع من هذي الصورة.',
        shown || null,
        suspicious
            ? 'يتم مراجعة الصورة من قبل الإدارة.'
            : 'إذا دفعت فعلاً، تأكد إن الصورة كاملة وواضحة وفيها التاريخ والوقت، وارسلها مرة ثانية. أو انتظر الستاف.',
    ].filter(Boolean).join('\n'));
    await notifyReview(order, ctx, {
        reasons: verdict.reasons, proof, read: read.data,
        title: suspicious ? 'صورة دفع مشبوهة' : (attempts >= 3 ? `فشل التحقق ${attempts} مرات` : 'وصلت صورة دفع وما تأكدت أوتوماتيك'),
    });
}

function deliveryMessage(delivery, read = null) {
    const aiLine = read
        ? `\n🔎 قراه الـ AI: المستلم **${read.receiver}** · المبلغ **${read.amount}** · المجموع **${read.total ?? read.amount}**${read.datetime ? ` · الوقت **${read.datetime}**` : ''}`
        : '';
    switch (delivery.status) {
        case 'delivered_both': return `✅ تم التحقق من دفعك! انرسل لك **${delivery.itemName}** في الخاص 📬 وهنا في التكت ⬆️${aiLine}`;
        case 'delivered_dm': return `✅ تم التحقق من دفعك! انرسل لك **${delivery.itemName}** في الخاص 📬 (تأكد إن خاصك مفتوح).${aiLine}`;
        case 'delivered_in_ticket': return `✅ تم التحقق من دفعك! **${delivery.itemName}** انرسل لك هنا فوق ⬆️${aiLine}`;
        case 'none': return `✅ تم التحقق من دفعك! الستاف بيسلمك طلبك الحين.${aiLine}`;
        default: return `✅ تم التحقق من دفعك! في تأخير بسيط بالتسليم، والستاف بيسلمك يدوي الحين 🙏${aiLine}`;
    }
}

// ================= [ /checkproof (test, nothing is delivered) ] =================
async function checkProofCommand(interaction, ctx, { fetchImpl } = {}) {
    const { config } = ctx;
    if (!ctx.readProof) {
        return interaction.reply({ content: '❌ ما فيه مفتاح ذكاء اصطناعي. أضف `GEMINI_API_KEYS` أو `GROQ_API_KEYS` في Variables.', flags: EPHEMERAL });
    }
    const attachment = interaction.options.getAttachment('image', true);
    if (!isImage(attachment)) return interaction.reply({ content: '❌ هذا مو ملف صورة (png / jpg / webp).', flags: EPHEMERAL });
    await interaction.deferReply({ flags: EPHEMERAL });

    let read;
    try {
        const buffer = await download(attachment.url, MAX_IMAGE_BYTES, fetchImpl);
        read = await ctx.readProof(buffer, String(attachment.contentType).split(';')[0]);
    } catch (err) {
        return interaction.editReply(`❌ ما قدرت أقرا الصورة: ${err.message}`);
    }
    const d = read.data;
    const lines = [
        `🤖 قرأتها بـ ${read.provider} (${read.model})`,
        `النوع: **${d.screen_type}** · دفع ناجح: **${d.is_payment_screen && d.status_success ? 'نعم' : 'لا'}** · الثقة: **${d.confidence}**`,
        `المستلم: **${d.receiver}** · المبلغ: **${d.amount}** · الرسوم: **${d.fees}** · المجموع: **${d.total}** · العملة: **${d.currency}**`,
        `التاريخ والوقت: **${d.datetime}** · الموقع: **${d.domain}**`,
    ];
    if (d.tamper_signs.length) lines.push(`⚠️ علامات تعديل: ${d.tamper_signs.join('، ')}`);

    const expected = interaction.options.getNumber('amount');
    if (expected) {
        // time is not judged here (an old screenshot is fine for a test): the clock is set to just after the payment
        const paidAt = parseScreenTime(d.datetime, config.PAYMENT_TZ_OFFSET);
        const probe = verifyProof(d, { amountMinor: Math.round(expected * 100), currency: d.currency || 'AED', createdAt: new Date(0).toISOString() }, config, {
            now: paidAt ? paidAt + 60000 : Date.now(),
        });
        lines.push(probe.ok ? `✅ كل الفحوصات تمر لفاتورة ${expected}` : `❌ ما تمر لفاتورة ${expected}: ${probe.reasons.map((r) => REASONS[r] || r).join('، ')}`);
    }
    return interaction.editReply(lines.join('\n'));
}

// ================= [ /stock ] =================
async function stockCommand(interaction, ctx) {
    const { store } = ctx;
    const sub = interaction.options.getSubcommand();
    const name = interaction.options.getString('item');

    if (sub === 'manage') {
        const ch = interaction.options.getChannel?.('channel');
        if (ch?.id) {
            await interaction.deferReply({ flags: EPHEMERAL });
            const msg = await stockMenu.syncAdminStockPanel(ctx, { channelId: ch.id, forceNew: true });
            return interaction.editReply(msg ? `✅ تم نشر قائمة إدارة المخزون في <#${ch.id}>.` : `❌ تعذر النشر في <#${ch.id}>.`);
        }
        return interaction.reply({ ...stockMenu.buildStockMenuPayload(store, ctx.config), flags: EPHEMERAL });
    }

    if (sub === 'list') {
        const items = store.listItems();
        const content = items.length
            ? items.map((i) => `• **${i.name}** — ${i.stock} في المخزون — ${priceText(i) || '⚠️ بدون سعر (`/stock price`)'}`).join('\n')
            : 'المخزون فاضي. استخدم `/stock add`.';
        return interaction.reply({ content, flags: EPHEMERAL });
    }

    if (sub === 'price') {
        const amount = interaction.options.getNumber('amount', true);
        const minor = Math.round(amount * 100);
        if (!price.isValidAmount(minor, ctx.config.MAX_AMOUNT)) {
            return interaction.reply({ content: '❌ السعر مو صحيح.', flags: EPHEMERAL });
        }
        const item = store.setPrice(name, minor, 'SAR');
        if (item) {
            await autoBuy.syncStorefront(ctx).catch(() => {});
            await stockMenu.syncAdminStockPanel(ctx).catch(() => {});
        }
        return interaction.reply({
            content: item ? `✅ سعر **${item.name}** الحين **${price.formatMinor(minor)} ريال**.` : `❌ ما لقيت غرض اسمه **${name}**. أضفه أول بـ \`/stock add\`.`,
            flags: EPHEMERAL,
        });
    }

    if (sub === 'add') {
        const codes = splitCodes(interaction.options.getString('codes', true));
        if (!name || codes.length === 0) {
            return interaction.reply({ content: '❌ اكتب اسم الغرض ومعاه رابط واحد على الأقل.', flags: EPHEMERAL });
        }
        const { item, added, skipped } = store.addStock(name, codes);
        await autoBuy.syncStorefront(ctx).catch(() => {});
        await stockMenu.syncAdminStockPanel(ctx).catch(() => {});
        const dup = skipped ? ` (${skipped} مكرر انتجاهل)` : '';
        const noPrice = item.priceMinor ? '' : '\n⚠️ حط له سعر بـ `/stock price` عشان يطلع زر الشراء للعملاء.';
        return interaction.reply({
            content: `✅ انضاف **${added}** لـ **${item.name}**${dup}. المخزون الحين: **${item.codes.length}**${noPrice}`,
            flags: EPHEMERAL,
        });
    }

    if (sub === 'remove') {
        const existed = store.removeItem(name);
        if (existed) {
            await autoBuy.syncStorefront(ctx).catch(() => {});
            await stockMenu.syncAdminStockPanel(ctx).catch(() => {});
        }
        return interaction.reply({
            content: existed ? `🗑️ انمسح **${name}** مع كل روابطه.` : `❌ ما لقيت غرض اسمه **${name}**.`,
            flags: EPHEMERAL,
        });
    }
    return undefined;
}

async function handleAutocomplete(interaction, ctx) {
    if (!isStaffOrOwner(interaction.member, interaction.user?.id, ctx.config)) return interaction.respond([]);
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    const choices = ctx.store.listItems()
        .filter((item) => item.key.includes(typed))
        .slice(0, 25)
        .map((item) => ({ name: `${item.name} (${item.stock})`.slice(0, 100), value: item.name.slice(0, 100) }));
    return interaction.respond(choices);
}

module.exports = {
    handleChannelCreate, handleButton, handleProof, handleAutocomplete, stockCommand, checkProofCommand,
    handleBuyModal, BUY_QTY_MODAL_PREFIX, attachOrder, addConfirmButton, isTicketName, findTicketOwner, resolveTicketOwner, CONFIRM_PREFIX, BUY_PREFIX,
};
