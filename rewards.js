'use strict';
/** the buyer role after a sale, and the owner's daily sales report */
const price = require('./price');
const { ownerIdsOf } = require('./config');

const UAE_MS = 4 * 3600 * 1000;

async function giveBuyerRole(buyerId, { config, client }) {
    if (!buyerId || !config.BUYER_ROLE_ID) return false;
    try {
        const guild = await client.guilds.fetch(config.GUILD_ID);
        const member = await guild.members.fetch(buyerId);
        await member.roles.add(config.BUYER_ROLE_ID, 'Bought from the store');
        return true;
    } catch (err) {
        console.warn(`⚠️  Could not give the buyer role (needs "Manage Roles", and the bot's role must be above it): ${err.message}`);
        return false;
    }
}

/** the newest UAE day whose report time has passed, as "YYYY-MM-DD" */
function dueDay(now, time = '23:59') {
    const [h, m] = String(time).split(':').map(Number);
    const after = ((Number.isFinite(h) ? h : 23) * 60 + (Number.isFinite(m) ? m : 59)) * 60000;
    return new Date(now + UAE_MS - after).toISOString().slice(0, 10);
}

function buildReport(orders, day) {
    const paid = orders
        .filter((o) => o.status === 'paid' && o.confirmedAt
            && new Date(Date.parse(o.confirmedAt) + UAE_MS).toISOString().slice(0, 10) === day)
        .sort((a, b) => a.confirmedAt.localeCompare(b.confirmedAt));
    const totals = {};
    const items = {};
    for (const o of paid) {
        totals[o.currency] = (totals[o.currency] || 0) + o.amountMinor;
        if (o.itemKey) items[o.itemKey] = (items[o.itemKey] || 0) + (o.qty || 1);
    }
    const money = (minor, currency) => `${price.formatMinor(minor)} ${currency}`;
    const summary = [
        `📊 **تقرير يوم ${day}**`,
        `🧾 عدد الطلبات: **${paid.length}**`,
        `💰 المبلغ: **${Object.entries(totals).map(([c, v]) => money(v, c)).join(' + ') || '0'}**`,
        ...Object.entries(items).map(([name, qty]) => `🛍️ ${name}: **${qty}**`),
    ].join('\n');
    const rows = paid.map((o) => {
        const clock = new Date(Date.parse(o.confirmedAt) + UAE_MS).toISOString().slice(11, 16);
        return `${clock} | #${o.orderNumber || o.id} | ${o.itemKey || '-'} x${o.qty || 1} | ${money(o.amountMinor, o.currency)} | buyer ${o.buyerId || '?'} | ${o.confirmedBy === 'auto' ? 'auto' : 'staff'}`;
    });
    return { summary, rows };
}

/** sends the report once per day; a restart never sends it twice, and a missed one is sent on the next start */
async function sendDailyReport({ config, client, store }, now = Date.now()) {
    const day = dueDay(now, config.DAILY_REPORT_TIME);
    const last = store.getLastReport();
    if (last === day) return false;
    if (!last) { store.setLastReport(day); return false; } // first run: start from the next report
    const { summary, rows } = buildReport(store.listOrders(), day);
    let delivered = false;
    for (const ownerId of ownerIdsOf(config)) {
        try {
            const user = await client.users.fetch(ownerId);
            await user.send({
                content: summary,
                files: rows.length ? [{ attachment: Buffer.from(rows.join('\n'), 'utf8'), name: `sales-${day}.txt` }] : [],
            });
            delivered = true;
        } catch (err) { console.warn(`⚠️  Could not send the daily report to ${ownerId}: ${err.message}`); }
    }
    if (delivered) store.setLastReport(day);
    return delivered;
}

module.exports = { giveBuyerRole, sendDailyReport, buildReport, dueDay };
