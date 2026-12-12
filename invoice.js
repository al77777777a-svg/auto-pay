'use strict';
/**
 * Builds the invoice message: embed + price photo + "Pay Now" button.
 * Used by both the /pay command and the "write a price in chat" feature.
 */
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const price = require('./price');
const { renderInvoiceImage } = require('./invoiceImage');
const { BRAND_COLOR } = require('./designs');

const IMAGE_NAME = 'invoice.png';
const PAY_HINT = '🔒 Press **Pay Now** to pay with Ziina.'; // short, so it stays on one line next to the picture in the corner

/** Ziina link + the amount to pay, always in AED. */
function buildPayUrl(ziinaLink, aedMinor) {
    const url = new URL(ziinaLink);
    url.searchParams.set('amount', price.plainMinor(aedMinor));
    return url.toString();
}

/**
 * @param {{amountMinor:number, currency:'AED'|'SAR', discountPercent?:number}} order
 * @param {object} config
 * @param {Function} [render]  picture maker (replaceable in tests)
 */
function buildInvoice({ amountMinor, currency, discountPercent = 0 }, config, render = renderInvoiceImage) {
    const finalMinor = discountPercent > 0 ? price.applyDiscount(amountMinor, discountPercent) : amountMinor;
    const payAedMinor = price.toAedMinor(finalMinor, currency, config.SAR_TO_AED);
    const fmt = price.formatMinor;

    const embed = new EmbedBuilder()
        .setColor(BRAND_COLOR)
        .setTitle('💳 Payment Invoice')
        .setTimestamp(); // shows "Today at 6:26 PM" next to the footer
    if (config.THUMBNAIL_URL) embed.setThumbnail(config.THUMBNAIL_URL);
    if (config.FOOTER_TEXT) embed.setFooter({ text: config.FOOTER_TEXT });

    // Text above the photo: the price in the SAME currency the staff member wrote (SAR stays SAR, AED stays AED).
    // The AED conversion for Ziina happens only inside the Pay Now link - it is NOT written in the message.
    const lines = [`💰 **Final Amount:** **${fmt(finalMinor)} ${currency}**`];
    if (discountPercent > 0) {
        lines.push(`📉 **Discount:** ${discountPercent}%`);
        lines.push(`💰 **Original Amount:** ${fmt(amountMinor)} ${currency}`);
    }
    lines.push(PAY_HINT);

    // the Payment photo with the price written on it (if it fails the invoice is still sent, without the photo)
    const files = [];
    try {
        const png = render({ amountText: fmt(finalMinor), currency, design: config.INVOICE_DESIGN });
        files.push(new AttachmentBuilder(png, { name: IMAGE_NAME, description: `${fmt(finalMinor)} ${currency}` }));
        embed.setImage(`attachment://${IMAGE_NAME}`);
    } catch (err) {
        console.error('⚠️  Could not draw the invoice photo:', err.message);
    }
    embed.setDescription(lines.join('\n'));

    const payButton = new ButtonBuilder()
        .setLabel('Pay Now')
        .setEmoji('💳')
        .setURL(buildPayUrl(config.ZIINA_LINK, payAedMinor))
        .setStyle(ButtonStyle.Link);

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(payButton)],
        files,
        // handy for logs / tests
        summary: { finalMinor, payAedMinor, currency },
    };
}

module.exports = { buildInvoice, buildPayUrl, IMAGE_NAME, PAY_HINT };
