'use strict';
const { SlashCommandBuilder } = require('discord.js');

const amountOption = (description) => (option) =>
    option.setName('amount').setDescription(description).setRequired(true).setMaxLength(40);

// ================= [ Slash commands ] =================
const commandsData = [
    new SlashCommandBuilder()
        .setName('pay')
        .setDescription('Create payment invoice')
        .addStringOption(amountOption('Price, e.g. 50 or 50 AED or 100 SAR or #50'))
        .addIntegerOption((option) =>
            option.setName('discount')
                .setDescription('Discount percentage (e.g. 10 for 10%)')
                .setMinValue(0)
                .setMaxValue(100)
                .setRequired(false))
        .addStringOption((option) =>
            option.setName('item')
                .setDescription('The item the customer is buying (it is sent after you confirm the payment)')
                .setAutocomplete(true)
                .setRequired(false))
        .addUserOption((option) =>
            option.setName('buyer')
                .setDescription('The customer (if empty: the person who opened the ticket)')
                .setRequired(false)),

    new SlashCommandBuilder()
        .setName('discount')
        .setDescription('Calculate discount')
        .addStringOption(amountOption('Original price, e.g. 100 or 100 AED or 100 SAR'))
        .addIntegerOption((option) =>
            option.setName('percent')
                .setDescription('Discount percentage')
                .setMinValue(0)
                .setMaxValue(100)
                .setRequired(true)),

    new SlashCommandBuilder()
        .setName('stock')
        .setDescription('Manage the store inventory (gift links)')
        .addSubcommand((sub) => sub.setName('add')
            .setDescription('Add gift links to an item')
            .addStringOption((o) => o.setName('item').setDescription('Item name, e.g. Nitro').setRequired(true).setMaxLength(60))
            .addStringOption((o) => o.setName('codes').setDescription('One or more links, separated by a space').setRequired(true).setMaxLength(4000)))
        .addSubcommand((sub) => sub.setName('price')
            .setDescription('Set the price of an item (what the customer pays)')
            .addStringOption((o) => o.setName('item').setDescription('Item name').setRequired(true).setMaxLength(60).setAutocomplete(true))
            .addNumberOption((o) => o.setName('amount').setDescription('Price, e.g. 18.99').setRequired(true).setMinValue(0.01).setMaxValue(100000)))
        .addSubcommand((sub) => sub.setName('list').setDescription('Show the items, prices and how many are left'))
        .addSubcommand((sub) => sub.setName('manage')
            .setDescription('Open interactive menu to add stock codes or change prices')
            .addChannelOption((o) => o.setName('channel').setDescription('Optional channel to post the admin menu in').setRequired(false)))
        .addSubcommand((sub) => sub.setName('remove')
            .setDescription('Delete an item with all its links')
            .addStringOption((o) => o.setName('item').setDescription('Item name').setRequired(true).setMaxLength(60))),

    new SlashCommandBuilder()
        .setName('checkproof')
        .setDescription('Test: see what the bot reads from a payment screenshot (nothing is delivered)')
        .addAttachmentOption((o) => o.setName('image').setDescription('The payment screenshot').setRequired(true))
        .addNumberOption((o) => o.setName('amount').setDescription('The price it should match, e.g. 18.99').setRequired(false).setMinValue(0.01)),

    new SlashCommandBuilder()
        .setName('panel')
        .setDescription('Post or refresh the Auto-Buy storefront panel')
        .addChannelOption((o) => o.setName('channel').setDescription('Channel to post in (default: AUTO_BUY_CHANNEL_ID)').setRequired(false)),

    new SlashCommandBuilder()
        .setName('help')
        .setDescription('Show all bot commands and how to write a price'),
].map((command) => command.toJSON());

module.exports = { commandsData };
