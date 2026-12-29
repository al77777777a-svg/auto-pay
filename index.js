'use strict';
/**
 * Vola Store || Payment - payment invoices with Ziina.
 * Made by mste.
 *
 * Start:  npm start      (Railway runs this by itself)
 */
const { Client, GatewayIntentBits, Events, REST, Routes } = require('discord.js');
const { loadConfig, validateConfig } = require('./config');
const { commandsData } = require('./commands');
const { handleInteraction, handleMessage } = require('./handlers');
const { buildInvoice } = require('./invoice');
const { preload } = require('./invoiceImage');
const { registerCommands } = require('./register');
const path = require('path');
const { Store } = require('./store');
const storeBot = require('./storeBot');
const autoBuy = require('./autoBuy');
const stockMenu = require('./stockMenu');
const { createReader } = require('./proofReader');
const { sendDailyReport } = require('./rewards');

const paint = (code, text) => `\x1b[${code}m${text}\x1b[0m`;

function main() {
    const config = loadConfig();
    const { errors, warnings } = validateConfig(config);

    for (const warning of warnings) console.warn(paint(33, `⚠️  ${warning}`));
    if (errors.length) {
        console.error(paint(31, '❌ The bot cannot start:'));
        for (const error of errors) console.error(paint(31, `   - ${error}`));
        console.error(paint(33, 'Add these values as Variables on Railway (or in config.txt next to index.js).'));
        console.error(paint(33, 'أضف هذه القيم في Variables على Railway أو في ملف config.txt'));
        process.exit(1);
    }

    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.MessageContent, // needed to read the prices written in chat
        ],
    });
    const store = new Store(path.join(config.DATA_DIR, 'store.json'), { startNumber: config.ORDER_START_NUMBER });
    // automatic payment check: needs PAYMENT_RECEIVER and at least one AI key
    const hasAiKey = Boolean(config.GEMINI_API_KEYS || config.GROQ_API_KEYS);
    const readProof = (config.PAYMENT_RECEIVER && hasAiKey) ? createReader(config) : null;
    console.log(readProof
        ? `🤖 Automatic payment check: ON (${readProof.providers.join(' -> ')})`
        : '🤖 Automatic payment check: OFF (staff confirm with the button)');
    const ctx = { config, buildInvoice, store, client, readProof };
    console.log(`📦 Store data: ${path.join(config.DATA_DIR, 'store.json')}  (${store.listItems().length} items)`);

    // sends /pay /discount /help to the server (see register.js)
    const rest = new REST({ version: '10' }).setToken(config.TOKEN);
    const putCommands = () => rest.put(
        Routes.applicationGuildCommands(config.CLIENT_ID, config.GUILD_ID), { body: commandsData });

    // ================= [ Ready Event ] =================
    client.once(Events.ClientReady, async (readyClient) => {
        if (process.stdout.isTTY) console.clear();
        const line = '-'.repeat(100);
        console.log(paint(36, '\n            💳  PAYMENT BOT  ·  Ziina\n'));
        console.log(paint(32, line));
        console.log(paint(35, `🚀 Success: ${readyClient.user.tag} Is Now Online!`));
        console.log(paint(33, `🔒 ${config.FOOTER_TEXT} ${new Date().getFullYear()}  ·  Made by mste`));
        console.log(paint(32, line));

        try {
            preload(config.INVOICE_DESIGN);
            console.log(`🖼️  Invoice photo is ready (design: ${config.INVOICE_DESIGN})`);
        } catch (err) {
            console.error(`⚠️  Invoice photo problem: ${err.message} - invoices will be sent without the photo`);
        }

        if (!readyClient.guilds.cache.has(config.GUILD_ID)) {
            console.warn(paint(33, '⚠️  The bot is not inside the server GUILD_ID yet - invite it first (the commands load by themselves when it joins).'));
        }

        await registerCommands(putCommands);
        await autoBuy.recoverOrderNumber(ctx).catch((err) => console.warn(`⚠️  Could not read the ticket numbers: ${err.message}`));
        autoBuy.restoreTimers(ctx);
        const report = () => sendDailyReport(ctx).catch((err) => console.warn(`⚠️  Daily report failed: ${err.message}`));
        report();
        setInterval(report, 60 * 1000).unref?.();
        if (config.AUTO_BUY_CHANNEL_ID) {
            await autoBuy.syncStorefront(ctx).catch((err) => console.warn(`⚠️  Storefront sync failed: ${err.message}`));
        }
        if (config.ADMIN_CHANNEL_ID) {
            await stockMenu.syncAdminStockPanel(ctx).catch((err) => console.warn(`⚠️  Admin stock menu sync failed: ${err.message}`));
        }
    });

    // the bot was just invited to the server -> load the slash commands straight away
    client.on(Events.GuildCreate, (guild) => {
        if (guild.id !== config.GUILD_ID) return;
        console.log(paint(32, `➕ Joined the server "${guild.name}"`));
        registerCommands(putCommands, { retries: 5, delayMs: 5000 });
    });

    // a new ticket channel -> welcome message + what is in stock
    client.on(Events.ChannelCreate, (channel) => {
        storeBot.handleChannelCreate(channel, ctx).catch((error) => console.error('❌ Ticket greeting error:', error));
    });

    // a customer sends a payment screenshot in his ticket
    client.on(Events.MessageCreate, (message) => {
        storeBot.handleProof(message, ctx).catch((error) => console.error('❌ Payment check error:', error));
    });

    client.on(Events.InteractionCreate, (interaction) => {
        handleInteraction(interaction, ctx).catch(async (error) => {
            console.error('❌ Command error:', error);
            try {
                const reply = { content: '❌ Something went wrong. Please try again.', flags: 64 };
                if (interaction.deferred || interaction.replied) await interaction.followUp(reply);
                else await interaction.reply(reply);
            } catch { /* nothing more we can do */ }
        });
    });

    client.on(Events.MessageCreate, (message) => {
        handleMessage(message, ctx).catch((error) => console.error('❌ Message error:', error));
    });

    client.on(Events.Error, (error) => console.error('❌ Discord client error:', error));
    process.on('unhandledRejection', (error) => console.error('❌ Unhandled error:', error));

    // Railway sends SIGTERM when a new version is deployed - leave Discord politely
    const shutdown = () => { client.destroy().finally(() => process.exit(0)); };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);

    client.login(config.TOKEN).catch((error) => {
        console.error(paint(31, `❌ Login failed: ${error.message}`));
        if (error.code === 'DisallowedIntents') {
            console.error(paint(33, 'Turn ON "Message Content Intent": Developer Portal -> your app -> Bot -> Privileged Gateway Intents -> Save.'));
            console.error(paint(33, 'فعّل Message Content Intent من Developer Portal ثم Bot ثم Save'));
        } else if (error.code === 'TokenInvalid') {
            console.error(paint(33, 'The TOKEN is wrong. Developer Portal -> Bot -> Reset Token, then paste the new one in Railway Variables.'));
        }
        process.exit(1);
    });
}

if (require.main === module) main();

module.exports = { main };
