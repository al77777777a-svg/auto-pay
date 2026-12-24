'use strict';
/** the "how many do you want?" window, used by the storefront and by normal tickets */
const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { normalize } = require('./price');

function quantityModal(customId, item) {
    return new ModalBuilder()
        .setCustomId(customId)
        .setTitle(`${item.name} — المتوفر: ${item.codes.length}`.slice(0, 45))
        .addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('qty')
                .setLabel(`كم حبة تبي؟ (من 1 إلى ${item.codes.length})`.slice(0, 45))
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setValue('1')
                .setMaxLength(4),
        ));
}

/** the number the customer wrote (Arabic digits work), or null if it is not between 1 and max */
function readQuantity(interaction, max) {
    const qty = Number(normalize(interaction.fields.getTextInputValue('qty')).trim());
    return Number.isInteger(qty) && qty >= 1 && qty <= max ? qty : null;
}

module.exports = { quantityModal, readQuantity };
