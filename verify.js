'use strict';
/**
 * Decides if what the AI read from a Ziina payment screenshot matches the invoice.
 * Pure functions only (no network), so every rule is tested.
 *
 * `data` is what proofReader.js returns:
 *   { screen_type, is_payment_screen, status_success, receiver, amount, fees, total, currency,
 *     datetime ("YYYY-MM-DD HH:mm:ss" as shown on the screen), domain, reference, confidence, tamper_signs[] }
 *
 * Two kinds of Ziina screens exist:
 *   web_receipt = the page after paying with the Pay Now link (pay.ziina.com): has amount, fees, total, DATE AND TIME
 *   app_sent    = the app's "Money sent!" screen: has NO date and NO time, so it can never be checked for freshness
 *                 (the same screenshot could be reused) -> it is never accepted automatically, only sent to staff.
 */

const REASONS = {
    not_payment: 'الصورة مو صفحة دفع ناجحة من زينة',
    unreadable: 'ما قدرت أقرا الصورة بوضوح',
    receiver: 'المستلم في الصورة غير حسابنا',
    currency: 'عملة الدفع ما تطابق الفاتورة',
    amount: 'المبلغ ما يطابق الفاتورة',
    total: 'مجموع المبالغ ما يتوافق مع المبلغ والرسوم',
    time_missing: 'ما لقيت التاريخ والوقت في الصورة',
    time_old: 'وقت الدفع قديم',
    time_before: 'وقت الدفع قبل إنشاء الفاتورة',
    time_future: 'وقت الدفع في المستقبل',
    tamper: 'في الصورة علامات تعديل',
    app_screen: 'هذي صورة من التطبيق وما فيها وقت الدفع — لازم الستاف يراجعها',
    not_ziina: 'الصفحة في الصورة مو من موقع زينة',
    duplicate: 'هذي الصورة أو هذي العملية انستخدمت من قبل',
};

/** "Mn9or" == "mn9or " == "MN-9OR"  -> letters and digits only, lower case */
const normName = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function editDistance(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
    }
    return dp[a.length][b.length];
}

/** same name, allowing ONE wrong letter for names of 5+ letters (the AI can misread 9/g or o/0) */
function sameReceiver(read, expected) {
    const a = normName(read);
    const b = normName(expected);
    if (!a || !b) return false;
    if (a === b) return true;
    return b.length >= 5 && editDistance(a, b) <= 1;
}

/** "2026-12-06 13:56:26" shown at UTC+offset -> real moment (ms), or null */
function parseScreenTime(text, offsetHours = 4) {
    const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(text ?? '').trim());
    if (!m) return null;
    const [, y, mo, d, h, mi, s] = m.map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    return Date.UTC(y, mo - 1, d, h, mi, s || 0) - offsetHours * 3600 * 1000;
}

/** reasons that only mean "a human must look at it" (nothing is wrong with the numbers) */
const REVIEW_ONLY = new Set(['app_screen', 'unreadable']);

const toMinor = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 100) : null);

/** the key that must never be used twice: who got paid, how much, and the exact second */
function fingerprintOf(data) {
    const t = String(data.datetime ?? '').trim();
    return `${normName(data.receiver)}|${toMinor(data.total ?? data.amount)}|${t}`;
}

/**
 * @param {object} data   what the AI read
 * @param {{amountMinor:number, currency:string, createdAt:string}} order
 * @param {{PAYMENT_RECEIVER:string, PAYMENT_TZ_OFFSET:number, PROOF_MAX_AGE_MIN:number}} config
 * @param {{now?:number, isDuplicate?:(fp:string)=>boolean}} [options]
 * @returns {{ok:boolean, reasons:string[], fingerprint:string|null, paidAt:number|null}}
 */
function verifyProof(data, order, config, { now = Date.now(), isDuplicate = () => false } = {}) {
    const reasons = [];
    if (!data || typeof data !== 'object') return { ok: false, manual: false, reasons: ['unreadable'], fingerprint: null, paidAt: null };

    const isApp = data.screen_type === 'app_sent';
    if (!data.is_payment_screen || !data.status_success) reasons.push('not_payment');
    if (data.confidence === 'low') reasons.push('unreadable');
    if (Array.isArray(data.tamper_signs) && data.tamper_signs.length) reasons.push('tamper');
    if (data.domain && !/ziina/i.test(String(data.domain))) reasons.push('not_ziina');

    if (!sameReceiver(data.receiver, config.PAYMENT_RECEIVER)) reasons.push('receiver');
    const readCurr = String(data.currency || '').toUpperCase();
    const orderCurr = String(order.currency || '').toUpperCase();
    const sarRate = Number(config?.SAR_TO_AED) || 1;
    // Ziina is a UAE gateway (AED), so an order priced in SAR can be paid and receipted in AED.
    const paidInConvertedAed = orderCurr === 'SAR' && readCurr === 'AED';
    if (!paidInConvertedAed && readCurr !== orderCurr) reasons.push('currency');

    // "المبلغ" must match the invoice price (or its converted AED amount when paying a SAR invoice via Ziina)
    const expectedMinor = paidInConvertedAed ? Math.round(order.amountMinor * sarRate) : order.amountMinor;
    const amount = toMinor(data.amount);
    if (amount === null || amount !== expectedMinor) reasons.push('amount');

    let paidAt = null;
    if (isApp) {
        // no date/time on this screen: cannot be proven fresh -> staff must look at it
        reasons.push('app_screen');
    } else {
        // the three numbers on the screen must agree: amount + fees = total (a forger who edits one number often forgets the others)
        const fees = toMinor(data.fees ?? 0);
        const total = toMinor(data.total);
        if (total === null || fees === null || amount === null || Math.abs(amount + fees - total) > 1) reasons.push('total');

        paidAt = parseScreenTime(data.datetime, config.PAYMENT_TZ_OFFSET);
        if (paidAt === null) {
            reasons.push('time_missing');
        } else {
            const createdAt = Date.parse(order.createdAt);
            if (now - paidAt > config.PROOF_MAX_AGE_MIN * 60 * 1000) reasons.push('time_old');
            if (Number.isFinite(createdAt) && paidAt < createdAt - 60 * 1000) reasons.push('time_before');
            if (paidAt > now + 2 * 60 * 1000) reasons.push('time_future');
        }
    }

    const fingerprint = (isApp || reasons.includes('time_missing')) ? null : fingerprintOf(data);
    if (fingerprint && isDuplicate(fingerprint)) reasons.push('duplicate');

    const unique = [...new Set(reasons)];
    // manual = every number checks out, but a human has to confirm (app screen / unclear picture)
    const manual = unique.length > 0 && unique.every((r) => REVIEW_ONLY.has(r)) && unique.includes('app_screen');
    return { ok: unique.length === 0, manual, reasons: unique, fingerprint, paidAt };
}

module.exports = { verifyProof, REVIEW_ONLY, parseScreenTime, sameReceiver, normName, fingerprintOf, REASONS };
