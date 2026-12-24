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
 *                 (the same screenshot could be reused) -> accepted automatically only when APP_AUTO_CONFIRM is on.
 */

const { normalize } = require('./price');

const REASONS = {
    not_payment: 'الصورة مو صفحة دفع ناجحة من زينة',
    unreadable: 'ما قدرت أقرا الصورة بوضوح',
    receiver: 'المستلم في الصورة غير حسابنا',
    receiver_close: 'اسم المستلم قريب من اسمنا بس مو مطابق تماماً',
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

/**
 * reasons that only mean "a human must look at it" (nothing is wrong with the money).
 * Time is one of them: the Ziina page shows the clock of the customer's phone (UAE, Saudi, ...),
 * so a strange time is never a rejection by itself - staff decide.
 */
const REVIEW_ONLY = new Set(['app_screen', 'unreadable', 'receiver_close', 'time_missing', 'time_old', 'time_before', 'time_future']);

const toMinor = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 100) : null);

/**
 * the key that must never be used twice: who got paid, how much, and the exact second.
 * The app screen has no payment time, so the phone's clock and battery are used instead:
 * cropping a little or re-saving the same screenshot does not change them.
 */
function fingerprintOf(data) {
    if (data.screen_type === 'app_sent') {
        const clock = normalize(data.phone_clock ?? '').replace(/[^\d:]/g, '');
        return `app|${normName(data.receiver)}|${toMinor(data.amount)}|${clock}|${data.phone_battery ?? ''}`;
    }
    const t = String(data.datetime ?? '').trim();
    return `${normName(data.receiver)}|${toMinor(data.total ?? data.amount)}|${t}`;
}

/**
 * the same payment page opened on a phone in another timezone shows another hour,
 * so "already used" is checked for every possible clock shift (30 minute steps, up to 14 hours)
 */
function shiftedFingerprints(data) {
    const base = parseScreenTime(data.datetime, 0);
    if (base === null) return [fingerprintOf(data)];
    const list = [fingerprintOf(data)];
    for (let half = -28; half <= 28; half++) {
        const datetime = new Date(base + half * 30 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
        list.push(fingerprintOf({ ...data, datetime }));
    }
    return list;
}

/** which of the time rules the payment breaks, if the page clock is UTC+offset */
function timeProblems(datetime, offset, order, config, now) {
    const paidAt = parseScreenTime(datetime, offset);
    if (paidAt === null) return { paidAt, problems: ['time_missing'] };
    const problems = [];
    const createdAt = Date.parse(order.createdAt);
    if (now - paidAt > config.PROOF_MAX_AGE_MIN * 60 * 1000) problems.push('time_old');
    if (Number.isFinite(createdAt) && paidAt < createdAt - 60 * 1000) problems.push('time_before');
    if (paidAt > now + 2 * 60 * 1000) problems.push('time_future');
    return { paidAt, problems };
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
    else if (normName(data.receiver) !== normName(config.PAYMENT_RECEIVER)) reasons.push('receiver_close');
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
        // no date/time on this screen. APP_AUTO_CONFIRM accepts it anyway, as long as the status bar is there
        // (the status bar is only needed when the duplicate check is on)
        const needClock = config.DUPLICATE_CHECK !== false && !/\d/.test(normalize(data.phone_clock ?? ''));
        if (!config.APP_AUTO_CONFIRM || needClock) reasons.push('app_screen');
    } else {
        // the three numbers on the screen must agree: amount + fees = total (a forger who edits one number often forgets the others)
        const fees = toMinor(data.fees ?? 0);
        const total = toMinor(data.total);
        if (total === null || fees === null || amount === null || Math.abs(amount + fees - total) > 1) reasons.push('total');

        // UAE first, then the other clocks customers use (Saudi = UTC+3): fitting any of them is fine
        const offsets = [config.PAYMENT_TZ_OFFSET, ...(config.PAYMENT_EXTRA_TZ_OFFSETS ?? [3])];
        const checks = offsets.map((offset) => timeProblems(data.datetime, offset, order, config, now));
        const chosen = checks.find((c) => c.problems.length === 0) ?? checks[0];
        paidAt = chosen.paidAt;
        reasons.push(...chosen.problems);
    }

    const fingerprint = (reasons.includes('app_screen') || reasons.includes('time_missing')) ? null : fingerprintOf(data);
    if (config.DUPLICATE_CHECK !== false && fingerprint && shiftedFingerprints(data).some((fp) => isDuplicate(fp))) reasons.push('duplicate');

    const unique = [...new Set(reasons)];
    // manual = the money checks out, but a human has to confirm (app screen / strange time / unclear picture)
    const manual = unique.length > 0 && unique.every((r) => REVIEW_ONLY.has(r));
    return { ok: unique.length === 0, manual, reasons: unique, fingerprint, paidAt };
}

module.exports = { verifyProof, REVIEW_ONLY, parseScreenTime, sameReceiver, normName, fingerprintOf, REASONS };
