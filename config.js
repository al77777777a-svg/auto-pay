'use strict';
/**
 * Settings.
 *
 * Priority:  Railway / system variables  >  config.txt (or config.json)  >  defaults
 *
 *   TOKEN              bot token  (Developer Portal -> Bot -> Reset Token)   [also accepted: DISCORD_TOKEN]
 *   CLIENT_ID          Application ID (Developer Portal -> General Information)
 *   GUILD_ID           your server ID
 *   REQUIRED_ROLE_ID   the staff role that may use the bot
 *   ZIINA_LINK         your Ziina payment link, e.g. https://pay.ziina.com/yourname
 *   THUMBNAIL_URL      small picture in the corner of the invoice (optional)
 *   FOOTER_TEXT        text at the bottom of the invoice   (default "© VOLA PAY")
 *   INVOICE_DESIGN     look of the Payment photo: banner (default) | glass | classic   (see designs.js)
 *   SAR_TO_AED         how many AED are 1 SAR   (default 1 = the Ziina link carries the SAME number you wrote:
 *                      20.99 SAR -> 20.99.  Use 0.9793 if you want the official exchange rate instead)
 *   MAX_AMOUNT         biggest price the bot accepts   (default 100000)
 *
 * Store part (gift links, tickets, notifications):
 *   OWNER_ID           your Discord user ID - the bot sends you a private message after every payment
 *   ADMIN_CHANNEL_ID   the admins' room - the bot mentions the buyer there after every sale
 *   TICKET_PREFIX      ticket channels start with this word (default "ticket"; several: ticket,store,order)
 *   DATA_DIR           folder for the inventory file (default ./data). On Railway use a Volume, e.g. /data
 *
 * Automatic payment check (the AI reads the customer's payment screenshot):
 *   PAYMENT_RECEIVER   the name shown on the Ziina page after paying you, exactly (e.g. Mn9or)
 *   GEMINI_API_KEYS    one or more Gemini keys, separated by commas (more keys = fewer "limit reached" problems)
 *   GROQ_API_KEYS      one or more Groq keys (used when Gemini is busy)
 *   GEMINI_MODELS      default gemini-2.5-flash,gemini-2.5-flash-lite
 *   GROQ_MODELS        default meta-llama/llama-4-scout-17b-16e-instruct (check Groq's list of vision models)
 *   PROOF_PROVIDERS    order to try, default gemini,groq
 *   PAYMENT_TZ_OFFSET  hours the clock on the Ziina page is ahead of UTC (default 4 = UAE)
 *   PROOF_MAX_AGE_MIN  how old (minutes) a payment screenshot may be (default 30)
 *   PAYMENT_EXTRA_TZ_OFFSETS  other clocks customers may have (default 3 = Saudi)
 *   ORDER_START_NUMBER ticket numbers never go below this (default 100)
 *   AUTO_MAX_AMOUNT    biggest amount delivered automatically; above it staff must confirm (default 0 = no limit)
 */
const fs = require('fs');
const path = require('path');
const { DESIGNS, DEFAULT_DESIGN } = require('./designs');

const ROOT = __dirname;
const FILE_NAMES = ['config.json', 'config', 'config.txt', 'config.json.txt'];
const KEYS = [
    'TOKEN', 'CLIENT_ID', 'GUILD_ID', 'REQUIRED_ROLE_ID',
    'THUMBNAIL_URL', 'ZIINA_LINK', 'FOOTER_TEXT', 'INVOICE_DESIGN', 'SAR_TO_AED', 'MAX_AMOUNT',
    'OWNER_ID', 'ADMIN_CHANNEL_ID', 'TICKET_PREFIX', 'DATA_DIR',
    'AUTO_BUY_CHANNEL_ID', 'AUTO_BUY_CATEGORY_ID', 'ORDER_TIMEOUT_MIN', 'AUTO_CONFIRM', 'DEFAULT_CURRENCY',
    'AUTO_BUY_MENTION_USERS', 'AUTO_BUY_MENTION_ROLE_ID',
    'PAYMENT_RECEIVER', 'GEMINI_API_KEYS', 'GROQ_API_KEYS', 'GEMINI_MODELS', 'GROQ_MODELS', 'PROOF_PROVIDERS',
    'PAYMENT_TZ_OFFSET', 'PAYMENT_EXTRA_TZ_OFFSETS', 'PROOF_MAX_AGE_MIN', 'AUTO_MAX_AMOUNT', 'ORDER_START_NUMBER', 'APP_AUTO_CONFIRM', 'DUPLICATE_CHECK', 'BUYER_ROLE_ID', 'DAILY_REPORT_TIME', 'STORE_URL',
];
const DEFAULTS = {
    FOOTER_TEXT: '© VOLA PAY', INVOICE_DESIGN: DEFAULT_DESIGN, SAR_TO_AED: '1', MAX_AMOUNT: '100000',
    TICKET_PREFIX: 'ticket', DATA_DIR: path.join(ROOT, 'data'),
    ORDER_TIMEOUT_MIN: '15', AUTO_CONFIRM: 'true', DEFAULT_CURRENCY: 'AED',
    PROOF_PROVIDERS: 'gemini,groq', PAYMENT_TZ_OFFSET: '4', PROOF_MAX_AGE_MIN: '30', AUTO_MAX_AMOUNT: '0',
    PAYMENT_EXTRA_TZ_OFFSETS: '3', ORDER_START_NUMBER: '100', APP_AUTO_CONFIRM: 'true', DUPLICATE_CHECK: 'false',
    BUYER_ROLE_ID: '1551322910767980545', DAILY_REPORT_TIME: '23:59',
};

/** trim, and drop quotes that were pasted by mistake: "abc" -> abc */
function clean(value) {
    if (value === undefined || value === null) return undefined;
    let s = String(value).trim();
    if (s.length > 1 && /^(["']).*\1$/.test(s)) s = s.slice(1, -1).trim();
    return s === '' ? undefined : s;
}

function readConfigFile(root) {
    for (const name of FILE_NAMES) {
        const file = path.join(root, name);
        try {
            if (fs.existsSync(file) && fs.statSync(file).isFile()) {
                const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); // Notepad adds a hidden BOM
                return { file: name, data: JSON.parse(text) };
            }
        } catch (err) {
            console.warn(`⚠️  Could not read ${name}: ${err.message}`);
        }
    }
    return { file: null, data: {} };
}

function loadConfig({ env = process.env, root = ROOT } = {}) {
    const { file, data } = readConfigFile(root);
    const cfg = {};
    for (const key of KEYS) {
        const fromEnv = key === 'TOKEN' ? (clean(env.TOKEN) ?? clean(env.DISCORD_TOKEN)) : clean(env[key]);
        cfg[key] = fromEnv ?? clean(data[key]) ?? DEFAULTS[key];
    }
    // a single key written as GEMINI_API_KEY / GROQ_API_KEY works too
    cfg.GEMINI_API_KEYS = [cfg.GEMINI_API_KEYS, clean(env.GEMINI_API_KEY)].filter(Boolean).join(',') || undefined;
    cfg.GROQ_API_KEYS = [cfg.GROQ_API_KEYS, clean(env.GROQ_API_KEY)].filter(Boolean).join(',') || undefined;
    cfg.PAYMENT_TZ_OFFSET = Number(cfg.PAYMENT_TZ_OFFSET);
    cfg.PAYMENT_EXTRA_TZ_OFFSETS = String(cfg.PAYMENT_EXTRA_TZ_OFFSETS).split(/[\s,;]+/).filter(Boolean)
        .map(Number).filter((n) => Number.isFinite(n) && Math.abs(n) <= 14);
    cfg.ORDER_START_NUMBER = Math.max(1, Math.floor(Number(cfg.ORDER_START_NUMBER)) || 1);
    cfg.PROOF_MAX_AGE_MIN = Number(cfg.PROOF_MAX_AGE_MIN);
    cfg.AUTO_MAX_AMOUNT = Number(cfg.AUTO_MAX_AMOUNT);
    cfg.ORDER_TIMEOUT_MIN = Number(cfg.ORDER_TIMEOUT_MIN);
    cfg.AUTO_CONFIRM = String(cfg.AUTO_CONFIRM).trim().toLowerCase() !== 'false';
    cfg.APP_AUTO_CONFIRM = String(cfg.APP_AUTO_CONFIRM).trim().toLowerCase() !== 'false';
    cfg.DUPLICATE_CHECK = String(cfg.DUPLICATE_CHECK).trim().toLowerCase() === 'true';
    cfg.DEFAULT_CURRENCY = String(cfg.DEFAULT_CURRENCY || 'AED').trim().toUpperCase() === 'SAR' ? 'SAR' : 'AED';
    cfg.INVOICE_DESIGN = String(cfg.INVOICE_DESIGN).trim().toLowerCase();
    cfg.SAR_TO_AED = Number(cfg.SAR_TO_AED);
    cfg.MAX_AMOUNT = Number(cfg.MAX_AMOUNT);
    cfg.CONFIG_FILE = file;
    return cfg;
}

function ownerIdsOf(cfg) {
    return [...new Set(
        String(cfg?.OWNER_ID || '')
            .split(/[\s,;]+/)
            .map((s) => s.trim())
            .filter(Boolean)
    )];
}

const isOwner = (userId, cfg) => Boolean(userId && ownerIdsOf(cfg).includes(String(userId)));

/** @returns {{errors: string[], warnings: string[]}}  errors = cannot start, warnings = probably a typo */
function validateConfig(cfg) {
    const errors = [];
    const warnings = [];

    for (const key of ['TOKEN', 'CLIENT_ID', 'GUILD_ID', 'REQUIRED_ROLE_ID', 'ZIINA_LINK']) {
        if (!cfg[key]) errors.push(`${key} is missing`);
    }
    for (const key of ['CLIENT_ID', 'GUILD_ID', 'REQUIRED_ROLE_ID', 'ADMIN_CHANNEL_ID', 'AUTO_BUY_CHANNEL_ID', 'AUTO_BUY_CATEGORY_ID', 'AUTO_BUY_MENTION_ROLE_ID']) {
        if (cfg[key] && !/^\d{17,20}$/.test(cfg[key])) {
            warnings.push(`${key} does not look right - a Discord ID is a number with 17-20 digits`);
        }
    }
    for (const ownerId of ownerIdsOf(cfg)) {
        if (!/^\d{17,20}$/.test(ownerId)) {
            warnings.push(`OWNER_ID "${ownerId}" does not look right - a Discord ID is a number with 17-20 digits`);
        }
    }
    if (cfg.TOKEN && !/^[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}$/.test(cfg.TOKEN)) {
        warnings.push('TOKEN does not look like a Discord bot token (3 parts separated by dots)');
    }
    if (cfg.ZIINA_LINK) {
        try {
            const url = new URL(cfg.ZIINA_LINK);
            if (!/^https?:$/.test(url.protocol)) throw new Error('not http(s)');
            if (url.pathname.replace(/\//g, '') === '') {
                warnings.push('ZIINA_LINK has no name in it - use your full link, e.g. https://pay.ziina.com/yourname');
            }
        } catch {
            errors.push('ZIINA_LINK is not a valid link (it must start with https://)');
        }
    }
    if (!Object.prototype.hasOwnProperty.call(DESIGNS, cfg.INVOICE_DESIGN)) {
        warnings.push(`INVOICE_DESIGN "${cfg.INVOICE_DESIGN}" is not a design - the bot will use "${DEFAULT_DESIGN}". Choose one of: ${Object.keys(DESIGNS).join(', ')}`);
    }
    if (ownerIdsOf(cfg).length === 0) warnings.push('OWNER_ID is missing - the bot cannot send you a private message when someone pays');
    if (!cfg.ADMIN_CHANNEL_ID) warnings.push('ADMIN_CHANNEL_ID is missing - the bot will not post sales in the admins\' room');
    if (!cfg.PAYMENT_RECEIVER) warnings.push('PAYMENT_RECEIVER is missing - the automatic payment check is OFF (staff must press the confirm button)');
    if (cfg.PAYMENT_RECEIVER && !cfg.GEMINI_API_KEYS && !cfg.GROQ_API_KEYS) {
        warnings.push('No GEMINI_API_KEYS / GROQ_API_KEYS - the automatic payment check is OFF (staff must press the confirm button)');
    }
    if (!Number.isFinite(cfg.PAYMENT_TZ_OFFSET) || Math.abs(cfg.PAYMENT_TZ_OFFSET) > 14) errors.push('PAYMENT_TZ_OFFSET must be a number of hours like 4');
    if (!(cfg.PROOF_MAX_AGE_MIN > 0)) errors.push('PROOF_MAX_AGE_MIN must be a number of minutes like 30');
    if (!(cfg.AUTO_MAX_AMOUNT >= 0)) errors.push('AUTO_MAX_AMOUNT must be a number like 150 (or 0 for no limit)');
    if (!(cfg.SAR_TO_AED > 0 && cfg.SAR_TO_AED < 10)) errors.push('SAR_TO_AED must be a number like 1 (same number) or 0.9793');
    if (!(cfg.MAX_AMOUNT > 0)) errors.push('MAX_AMOUNT must be a number like 100000');
    if (!(cfg.ORDER_TIMEOUT_MIN > 0)) errors.push('ORDER_TIMEOUT_MIN must be a number of minutes like 15');
    return { errors, warnings };
}

module.exports = { loadConfig, validateConfig, KEYS, ownerIdsOf, isOwner };
