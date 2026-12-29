'use strict';
/**
 * Inventory + orders + tickets, saved in one small JSON file (DATA_DIR/store.json).
 * No Discord code in here, so it is easy to test.
 *
 *   items   : { key: { name, codes: [gift links ...], priceMinor, currency } }   key = the item name in lower case
 *   proofs  : { fingerprints: [...], hashes: [...] }   payment screenshots already used (a proof works once)
 *   orders  : { id:  { id, channelId, buyerId, itemKey, amountMinor, currency, status, ... } }
 *   tickets : { channelId: { ownerId } }
 *
 * Everything is synchronous, so two staff members can never get the same gift link.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const keyOf = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** "a b\nc, d" -> ['a','b','c','d'] (gift links never contain spaces) */
function splitCodes(text) {
    return String(text || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

class Store {
    constructor(file, { startNumber = 1 } = {}) {
        this.file = file;
        this.startNumber = startNumber;
        this.data = {
            items: {}, orders: {}, tickets: {},
            proofs: { fingerprints: [], hashes: [] },
            nextOrderNumber: 1,
            panel: null,
            adminPanel: null,
        };
        this.load();
    }

    load() {
        try {
            if (this.file && fs.existsSync(this.file)) {
                const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
                this.data = {
                    items: parsed.items || {},
                    orders: parsed.orders || {},
                    tickets: parsed.tickets || {},
                    proofs: { fingerprints: parsed.proofs?.fingerprints || [], hashes: parsed.proofs?.hashes || [] },
                    nextOrderNumber: Number.isInteger(parsed.nextOrderNumber) && parsed.nextOrderNumber > 0 ? parsed.nextOrderNumber : 1,
                    panel: parsed.panel || null,
                    adminPanel: parsed.adminPanel || null,
                    lastReport: parsed.lastReport || null,
                };
            }
        } catch (err) {
            // never overwrite a file we could not read - keep a copy so nothing is lost
            console.error(`❌ Could not read ${this.file}: ${err.message}`);
            try { fs.copyFileSync(this.file, `${this.file}.broken-${Date.now()}`); } catch { /* ignore */ }
        }
    }

    save() {
        if (!this.file) return; // in-memory only (tests)
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
        fs.renameSync(tmp, this.file); // atomic: a crash can't leave half a file
    }

    // ================= [ Inventory ] =================
    /** adds gift links to an item (creates the item if it is new). Skips links that are already in stock. */
    addStock(name, codes) {
        const key = this.findKey(name) || keyOf(name);
        if (!key) throw new Error('item name is empty');
        const item = this.data.items[key] || (this.data.items[key] = { name: String(name).trim(), codes: [] });
        const have = new Set(item.codes);
        let added = 0;
        for (const code of codes) {
            if (!have.has(code)) { item.codes.push(code); have.add(code); added++; }
        }
        this.save();
        return { item, added, skipped: codes.length - added };
    }

    /** price in minor units (3000 = 30.00). Creates nothing: the item must exist. */
    setPrice(name, priceMinor, currency = 'SAR') {
        const item = this.getItem(name);
        if (!item) return null;
        item.priceMinor = priceMinor;
        item.currency = currency;
        this.save();
        return item;
    }

    removeItem(name) {
        const key = this.findKey(name);
        if (!key) return false;
        delete this.data.items[key];
        this.save();
        return true;
    }

    findKey(name) {
        const k = keyOf(name);
        if (this.data.items[k]) return k;
        return Object.keys(this.data.items).find((id) => keyOf(this.data.items[id]?.name) === k) || null;
    }

    getItem(name) {
        const key = this.findKey(name);
        return key ? this.data.items[key] : null;
    }

    listItems() {
        return Object.entries(this.data.items).map(([key, item]) => ({
            key, name: item.name, stock: item.codes.length,
            priceMinor: item.priceMinor ?? null, currency: item.currency || 'SAR',
        }));
    }

    /** the one item whose name is written inside the text (e.g. "#50 nitro"), or null if none / more than one */
    findItemInText(text) {
        const lower = String(text || '').toLowerCase();
        const hits = this.listItems().filter((item) => item.key && lower.includes(item.key));
        if (hits.length === 0) return null;
        // "nitro basic" and "nitro": the longest name wins
        hits.sort((a, b) => b.key.length - a.key.length);
        if (hits.length > 1 && hits[0].key.length === hits[1].key.length) return null;
        return hits[0];
    }

    /** takes `qty` gift links out of stock. Returns { codes, left } or null if insufficient stock. */
    takeCodes(name, qty = 1) {
        const count = Math.max(1, Math.floor(Number(qty) || 1));
        const item = this.getItem(name);
        if (!item || item.codes.length < count) return null;
        const codes = item.codes.splice(0, count);
        this.save();
        return { codes, left: item.codes.length };
    }

    /** takes one gift link out of stock. Returns { code, left } or null when the item is empty / unknown. */
    takeCode(name) {
        const taken = this.takeCodes(name, 1);
        return taken ? { code: taken.codes[0], left: taken.left } : null;
    }

    /** puts links back (used when we could not deliver them) */
    returnCodes(name, codes) {
        const item = this.getItem(name);
        if (!item || !Array.isArray(codes) || codes.length === 0) return;
        item.codes.unshift(...codes);
        this.save();
    }

    /** puts a link back (used when we could not deliver it) */
    returnCode(name, code) {
        this.returnCodes(name, [code]);
    }

    // ================= [ Orders ] =================
    newId() {
        let id;
        do { id = crypto.randomBytes(4).toString('hex'); } while (this.data.orders[id]);
        return id;
    }

    /** continue after a number that already exists (e.g. a ticket channel on the server) */
    continueAfter(number) {
        if (!Number.isInteger(number) || number < (this.data.nextOrderNumber || 1)) return;
        this.data.nextOrderNumber = number + 1;
        this.save();
    }

    nextOrderSeq() {
        const seq = Math.max(this.data.nextOrderNumber || 1, this.startNumber);
        this.data.nextOrderNumber = seq + 1;
        this.save();
        return seq;
    }

    createOrder(order) {
        const id = order.id || this.newId();
        const qty = Math.max(1, Math.floor(Number(order.qty) || 1));
        this.data.orders[id] = {
            id,
            channelId: order.channelId || null,
            buyerId: order.buyerId || null,
            itemKey: order.itemKey ? keyOf(order.itemKey) : null,
            qty,
            unitMinor: order.unitMinor ?? order.amountMinor,
            amountMinor: order.amountMinor,
            currency: order.currency,
            createdBy: order.createdBy || null,
            source: order.source || 'staff', // 'staff' = made with /pay or #price, 'auto' = the customer pressed a buy button
            autoRoom: Boolean(order.autoRoom),
            orderNumber: order.orderNumber ?? null,
            cardMessageId: order.cardMessageId || null,
            expiresAt: order.expiresAt || null,
            messageId: null,
            attempts: 0,
            createdAt: new Date().toISOString(),
            status: 'pending',
            confirmedBy: null,
            confirmedAt: null,
            delivered: false,
        };
        this.save();
        return this.data.orders[id];
    }

    listOrders() { return Object.values(this.data.orders); }

    getLastReport() { return this.data.lastReport || null; }

    setLastReport(day) { this.data.lastReport = day; this.save(); }

    getOrder(id) { return this.data.orders[id] || null; }

    /** pending -> paid, once. A second press returns { ok:false, reason:'already' } */
    confirmOrder(id, staffId) {
        const order = this.getOrder(id);
        if (!order) return { ok: false, reason: 'missing' };
        if (order.status !== 'pending') return { ok: false, reason: 'already', order };
        order.status = 'paid';
        order.confirmedBy = staffId;
        order.confirmedAt = new Date().toISOString();
        this.save();
        return { ok: true, order };
    }

    cancelOrder(id, byUserId = null) {
        const order = this.getOrder(id);
        if (!order) return { ok: false, reason: 'missing' };
        if (order.status !== 'pending') return { ok: false, reason: 'already', order };
        order.status = 'cancelled';
        order.cancelledBy = byUserId;
        order.cancelledAt = new Date().toISOString();
        this.save();
        return { ok: true, order };
    }

    updateOrderQty(id, qty) {
        const order = this.getOrder(id);
        if (!order || order.status !== 'pending') return null;
        const n = Math.max(1, Math.floor(Number(qty) || 1));
        order.qty = n;
        order.amountMinor = (order.unitMinor ?? order.amountMinor) * n;
        this.save();
        return order;
    }

    setOrderMessage(id, messageId) {
        const order = this.getOrder(id);
        if (order) { order.messageId = messageId; this.save(); }
    }

    setOrderCardMessage(id, cardMessageId) {
        const order = this.getOrder(id);
        if (order) { order.cardMessageId = cardMessageId; this.save(); }
    }

    pendingAutoOrderForBuyer(buyerId) {
        return Object.values(this.data.orders)
            .find((o) => o.status === 'pending' && o.autoRoom && o.buyerId === buyerId) || null;
    }

    pendingAutoOrders() {
        return Object.values(this.data.orders).filter((o) => o.status === 'pending' && o.autoRoom);
    }

    /** the newest unpaid order of this buyer in this ticket */
    pendingOrderFor(channelId, buyerId) {
        const list = Object.values(this.data.orders)
            .filter((o) => o.status === 'pending' && o.channelId === channelId && (!buyerId || o.buyerId === buyerId));
        list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return list[0] || null;
    }

    /** a new buy button press replaces the old unpaid invoices of that ticket */
    cancelPending(channelId) {
        for (const o of Object.values(this.data.orders)) {
            if (o.status === 'pending' && o.channelId === channelId && o.source === 'auto') o.status = 'cancelled';
        }
        this.save();
    }

    bumpAttempts(id) {
        const order = this.getOrder(id);
        if (!order) return 0;
        order.attempts += 1;
        this.save();
        return order.attempts;
    }

    // ================= [ Used payment proofs ] =================
    /** remembers the pictures sent for an invoice, so a staff confirmation can mark them as used */
    addOrderProof(id, proof) {
        const order = this.getOrder(id);
        if (!order) return;
        order.proofs = [...(order.proofs || []), proof].slice(-5);
        this.save();
    }

    isProofUsed({ fingerprint, hash }) {
        const p = this.data.proofs;
        return Boolean((fingerprint && p.fingerprints.includes(fingerprint)) || (hash && p.hashes.includes(hash)));
    }

    recordProof({ fingerprint, hash }) {
        const p = this.data.proofs;
        if (fingerprint) p.fingerprints.push(fingerprint);
        if (hash) p.hashes.push(hash);
        // keep the file small: the newest 5000 are enough (a payment page older than that is rejected by its time anyway)
        if (p.fingerprints.length > 5000) p.fingerprints.splice(0, p.fingerprints.length - 5000);
        if (p.hashes.length > 5000) p.hashes.splice(0, p.hashes.length - 5000);
        this.save();
    }

    markDelivered(id) {
        const order = this.getOrder(id);
        if (order) { order.delivered = true; this.save(); }
    }

    // ================= [ Tickets ] =================
    setTicket(channelId, ownerId) {
        this.data.tickets[channelId] = { ownerId: ownerId || null };
        this.save();
    }

    getTicket(channelId) { return this.data.tickets[channelId] || null; }

    // ================= [ Storefront panel ] =================
    setPanel(channelId, messageId) {
        this.data.panel = channelId && messageId ? { channelId, messageId } : null;
        this.save();
    }

    getPanel() { return this.data.panel || null; }

    setAdminPanel(channelId, messageId) {
        this.data.adminPanel = channelId && messageId ? { channelId, messageId } : null;
        this.save();
    }

    getAdminPanel() { return this.data.adminPanel || null; }
}

module.exports = { Store, keyOf, splitCodes };
