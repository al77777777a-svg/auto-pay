'use strict';
/**
 * What the bot does when something happens:
 *   - handleInteraction : /pay  /discount  /help
 *   - handleMessage     : staff writes a price in chat (#50, 50 AED, 100 SAR ...) -> invoice
 *
 * `ctx` = { config, buildInvoice }  (buildInvoice is passed in so tests can replace it)
 */
const { EmbedBuilder, MessageFlags } = require('discord.js');
const price = require('./price');
const { BRAND_COLOR } = require('./designs');
const { isOwner } = require('./config');
const storeBot = require('./storeBot');
const autoBuy = require('./autoBuy');
const stockMenu = require('./stockMenu');

const EPHEMERAL = MessageFlags.Ephemeral;
const CREDIT = 'Made by mste';

const hasStaffRole = (member, roleId) => Boolean(member?.roles?.cache?.has?.(roleId));

function badPriceText(raw, config) {
    const max = price.formatMinor(Math.round(config.MAX_AMOUNT * 100));
    return `❌ I can't use this price: \`${String(raw).slice(0, 40)}\`\n`
        + `Write it like \`50\`, \`50 AED\`, \`100 SAR\` or \`#50\` (from 0.01 up to ${max}).`;
}

function helpEmbed(config) {
    const max = price.formatMinor(Math.round(config.MAX_AMOUNT * 100));
    return new EmbedBuilder()
        .setColor(BRAND_COLOR)
        .setTitle('📖 Bot commands')
        .setDescription([
            '**/pay** `amount` `[discount]`',
            'Makes the payment invoice (photo with the price + **Pay Now** button).',
            'Examples: `/pay amount:50` · `/pay amount:100 SAR` · `/pay amount:200 AED discount:10`',
            '',
            '**/discount** `amount` `percent`',
            'Only calculates a discount. Example: `/discount amount:100 percent:15`',
            '',
            '**/help**',
            'Shows this message.',
            '',
            '**✍️ Or just write the price in any channel** (staff role only) and the bot makes the invoice:',
            '`#50` · `#50 AED` · `#50SAR` · `50 AED` · `100 SAR` · `SAR 100` · `٥٠ درهم`',
            `Any price works: 10, 100, 1,500, 12.50 ... (up to ${max}).`,
            '`#` alone or **AED** = dirham · **SR / SAR** = Saudi riyal.',
            config.SAR_TO_AED === 1
                ? 'The **Pay Now** link always opens Ziina with the same number you wrote (20.99 SAR → 20.99).'
                : `The **Pay Now** link opens Ziina in AED: **1 SAR = ${config.SAR_TO_AED} AED**.`,
        ].join('\n'))
        .setFooter({ text: CREDIT });
}

// ================= [ Slash commands ] =================
async function payCommand(interaction, ctx) {
    const { config } = ctx;
    const raw = interaction.options.getString('amount', true);
    const discount = interaction.options.getInteger('discount') ?? 0;

    const found = price.findPrice(raw, { allowBare: true, defaultCurrency: config.DEFAULT_CURRENCY || 'AED' });
    if (!found || !price.isValidAmount(found.minor, config.MAX_AMOUNT)) {
        return interaction.reply({ content: badPriceText(raw, config), flags: EPHEMERAL });
    }
    if (discount > 0 && price.applyDiscount(found.minor, discount) <= 0) {
        return interaction.reply({ content: '❌ With this discount the price becomes 0.', flags: EPHEMERAL });
    }

    // store part: which item is sold and to whom (only when the store is switched on)
    const itemName = interaction.options.getString('item');
    const buyer = interaction.options.getUser?.('buyer') ?? null;
    if (ctx.store && itemName && !ctx.store.getItem(itemName)) {
        return interaction.reply({
            content: `❌ ما فيه غرض اسمه **${itemName}**. شوف المخزون بـ \`/stock list\`.`,
            flags: EPHEMERAL,
        });
    }

    await interaction.deferReply(); // drawing the photo can take a moment
    const invoice = ctx.buildInvoice(
        { amountMinor: found.minor, currency: found.currency, discountPercent: discount }, config);
    if (ctx.store) {
        storeBot.attachOrder(invoice, ctx, {
            channelId: interaction.channelId,
            staffId: interaction.user?.id,
            amountMinor: invoice.summary.finalMinor,
            currency: found.currency,
            itemKey: itemName,
            buyerId: buyer?.id,
        });
    }
    return interaction.editReply(invoice);
}

async function discountCommand(interaction, ctx) {
    const { config } = ctx;
    const raw = interaction.options.getString('amount', true);
    const percent = interaction.options.getInteger('percent', true);

    const found = price.findPrice(raw, { allowBare: true, defaultCurrency: config.DEFAULT_CURRENCY || 'AED' });
    if (!found || !price.isValidAmount(found.minor, config.MAX_AMOUNT)) {
        return interaction.reply({ content: badPriceText(raw, config), flags: EPHEMERAL });
    }

    const fmt = price.formatMinor;
    const finalMinor = price.applyDiscount(found.minor, percent);
    const embed = new EmbedBuilder()
        .setColor(BRAND_COLOR)
        .setTitle('📊 Discount Details')
        .addFields(
            { name: 'Original Amount', value: `${fmt(found.minor)} ${found.currency}`, inline: true },
            { name: 'Discount Percentage', value: `${percent}%`, inline: true },
            { name: 'Final Amount', value: `${fmt(finalMinor)} ${found.currency}`, inline: false },
        )
        .setFooter({ text: config.FOOTER_TEXT || CREDIT });
    return interaction.reply({ embeds: [embed] });
}

async function handleInteraction(interaction, ctx) {
    if (ctx.store && interaction.isAutocomplete?.()) return storeBot.handleAutocomplete(interaction, ctx);
    if (ctx.store && stockMenu.isStockMenuInteraction(interaction)) return stockMenu.handleStockMenuInteraction(interaction, ctx);
    if (ctx.store && interaction.isModalSubmit?.() && String(interaction.customId).startsWith(storeBot.BUY_QTY_MODAL_PREFIX)) {
        return storeBot.handleBuyModal(interaction, ctx);
    }
    if (ctx.store && interaction.isModalSubmit?.()) return autoBuy.handleAutoBuyInteraction(interaction, ctx);
    if (ctx.store && interaction.isButton?.()) {
        const id = interaction.customId || '';
        if (id.startsWith(autoBuy.AUTOBUY_QTY_BADGE) || id.startsWith(autoBuy.AUTOBUY_PREFIX) || id.startsWith(autoBuy.ORDER_CANCEL_PREFIX) || id.startsWith(autoBuy.ORDER_CLOSE_PREFIX) || id.startsWith(autoBuy.ORDER_DELETE_PREFIX) || id.startsWith(autoBuy.ORDER_QTY_PREFIX)) {
            return autoBuy.handleAutoBuyInteraction(interaction, ctx);
        }
        return storeBot.handleButton(interaction, ctx);
    }
    if (!interaction.isChatInputCommand()) return undefined;

    if (!hasStaffRole(interaction.member, ctx.config.REQUIRED_ROLE_ID) && !isOwner(interaction.user?.id, ctx.config)) {
        return interaction.reply({
            content: '❌ Error: You do not have the required role to use this command.',
            flags: EPHEMERAL,
        });
    }

    switch (interaction.commandName) {
        case 'pay': return payCommand(interaction, ctx);
        case 'discount': return discountCommand(interaction, ctx);
        case 'stock': return ctx.store ? storeBot.stockCommand(interaction, ctx) : undefined;
        case 'checkproof': return ctx.store ? storeBot.checkProofCommand(interaction, ctx) : undefined;
        case 'panel': {
            if (!ctx.store) return undefined;
            const ch = interaction.options.getChannel?.('channel');
            const targetId = ch?.id || ctx.config.AUTO_BUY_CHANNEL_ID || interaction.channelId;
            await interaction.deferReply({ flags: EPHEMERAL });
            const msg = await autoBuy.syncStorefront(ctx, { channelId: targetId, forceNew: true });
            return interaction.editReply(msg ? `✅ تم تحديث ونشر لوحة المتجر التلقائي في <#${targetId}>.` : `❌ تعذر النشر في <#${targetId}>.`);
        }
        case 'help': return interaction.reply({ embeds: [helpEmbed(ctx.config)], flags: EPHEMERAL });
        default: return undefined;
    }
}

// ================= [ Price written in chat ] =================
async function handleMessage(message, ctx) {
    const { config } = ctx;
    if (message.author?.bot || !message.guildId || !message.content) return;
    if (config.GUILD_ID && message.guildId !== config.GUILD_ID) return;
    if (config.AUTO_BUY_CHANNEL_ID) {
        const order = ctx.store?.pendingOrderFor?.(message.channelId);
        const isAutoRoom = Boolean(order?.autoRoom || String(message.channel?.name || '').startsWith('طلب-شراء-'));
        if (!isAutoRoom) return;
    }

    const found = price.findPrice(message.content, { defaultCurrency: config.DEFAULT_CURRENCY || 'AED' });
    if (!found) return; // no price in this message - stay quiet

    // only the staff role or bot owners can make invoices
    let member = message.member;
    if (!member && message.guild) member = await message.guild.members.fetch(message.author.id).catch(() => null);
    if (!hasStaffRole(member, config.REQUIRED_ROLE_ID) && !isOwner(message.author?.id, config)) return;

    if (!price.isValidAmount(found.minor, config.MAX_AMOUNT)) {
        await message.react('⚠️').catch(() => {});
        return;
    }

    try {
        await message.channel?.sendTyping?.().catch(() => {});
        const invoice = ctx.buildInvoice({ amountMinor: found.minor, currency: found.currency }, config);
        if (ctx.store) {
            // "#50 nitro" -> the item is found in the text; "#50 @customer" -> the customer is the mentioned person
            const mentioned = message.mentions?.users?.filter?.((u) => !u.bot);
            storeBot.attachOrder(invoice, ctx, {
                channelId: message.channelId,
                staffId: message.author.id,
                amountMinor: invoice.summary.finalMinor,
                currency: found.currency,
                itemKey: ctx.store.findItemInText(message.content)?.key ?? null,
                buyerId: mentioned?.size === 1 ? mentioned.first().id : null,
            });
        }
        await message.reply({ ...invoice, allowedMentions: { repliedUser: false } });
    } catch (err) {
        console.error('❌ Could not send the invoice:', err);
        await message.react('❌').catch(() => {});
    }
}

module.exports = { handleInteraction, handleMessage, helpEmbed, CREDIT };
