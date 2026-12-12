'use strict';
/**
 * Price reading + money maths.
 *
 * The bot understands a price written like this (any amount - 10, 100, 1,500, 12.50 ...):
 *
 *   #50   #50 AED   #50AED   #50SAR   #50 SR   # SAR 50
 *   50 AED   50AED   100 SAR   100SR   AED 50   SAR 100   (Arabic digits and درهم / ريال work too)
 *
 * A hashtag with no currency means AED.  SR / SAR = Saudi riyal, everything else = AED.
 * Money is kept in "minor units" (fils / halalas, 100 = 1.00) so there are no float mistakes.
 */

const AED_WORDS = String.raw`aed|dirhams?|dhs?|درهم|دراهم|د\.\s?إ`;
const SAR_WORDS = String.raw`sar|sr|ريال|ر\.\s?س`;
const CUR = `(?:${AED_WORDS}|${SAR_WORDS})`;
const AED_RE = new RegExp(`^(?:${AED_WORDS})$`, 'iu');

// 1,250.50 | 1250 | 12.5 | 12,5  (comma followed by exactly 3 digits = thousands separator)
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?`;
const WORDCH = String.raw`[\p{L}\p{N}_]`;
const END = String.raw`(?!${WORDCH}|[.,]\d)`;

const RE_HASH = new RegExp(
    String.raw`#\s*(?:(?<pre>${CUR})\s*)?(?<num>${NUM})(?:\s*(?<post>${CUR}))?${END}`, 'iu');
const RE_NUM_CUR = new RegExp(
    String.raw`(?<![\p{L}\p{N}_.,#])(?<num>${NUM})\s*(?<post>${CUR})${END}`, 'iu');
const RE_CUR_NUM = new RegExp(
    String.raw`(?<!${WORDCH})(?<pre>${CUR})\s*(?<num>${NUM})${END}`, 'iu');
const RE_BARE = new RegExp(String.raw`^\s*(?<num>${NUM})\s*$`, 'u');

/** Arabic / Persian digits -> 0-9, full-width -> normal, remove invisible direction marks. */
function normalize(text) {
    return String(text ?? '')
        .normalize('NFKC')
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
        .replace(/٫/g, '.')
        .replace(/٬/g, ',')
        .replace(/[‎‏‪-‮⁦-⁩]/g, '');
}

/** Remove things that look like prices but are not: <#channel>, <@user>, emojis, links, timestamps. */
function stripNoise(text) {
    return text
        .replace(/<(?:@[!&]?|#|a?:\w+:|t:)\d+(?::[A-Za-z])?>/g, ' ')
        .replace(/https?:\/\/\S+/gi, ' ');
}

/** "1,250.50" / "12,5" / "30" -> 125050 / 1250 / 3000  (rounded half-up to 2 decimals) */
function numToMinor(str) {
    let s = str;
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
    else s = s.replace(',', '.');
    const [whole, frac = ''] = s.split('.');
    const f3 = (frac + '000').slice(0, 3);
    let minor = Number(whole) * 100 + Number(f3.slice(0, 2));
    if (Number(f3[2]) >= 5) minor += 1;
    return minor;
}

function currencyOf(word) {
    return AED_RE.test(word) ? 'AED' : 'SAR';
}

/**
 * Look for a price in a piece of text.
 * @param {string} input
 * @param {{allowBare?: boolean}} opts  allowBare: a lone number like "50" counts (used by /pay)
 * @returns {null | {minor:number, currency:'AED'|'SAR', explicitCurrency:boolean, matched:string}}
 */
function findPrice(input, { allowBare = false, defaultCurrency = 'AED' } = {}) {
    const text = stripNoise(normalize(input));
    let best = null;
    for (const re of [RE_HASH, RE_NUM_CUR, RE_CUR_NUM]) {
        const m = re.exec(text);
        if (m && (!best || m.index < best.index)) best = m;
    }
    if (!best && allowBare) best = RE_BARE.exec(text);
    if (!best) return null;

    const { num, pre, post } = best.groups;
    const word = pre || post;
    return {
        minor: numToMinor(num),
        currency: word ? currencyOf(word) : defaultCurrency,
        explicitCurrency: Boolean(word),
        matched: best[0].trim(),
    };
}

/** Is this amount allowed?  (> 0 and not above the safety limit) */
function isValidAmount(minor, maxAmount) {
    return Number.isSafeInteger(minor) && minor > 0 && minor <= Math.round(maxAmount * 100);
}

// ---------- money helpers ----------
/** 125050 -> "1,250.50"   3000 -> "30" */
function formatMinor(minor) {
    const whole = Math.floor(minor / 100);
    const cents = minor % 100;
    const w = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return cents ? `${w}.${String(cents).padStart(2, '0')}` : w;
}

/** 2938 -> "29.38"   3000 -> "30"   (no thousands comma - used inside the Ziina link) */
function plainMinor(minor) {
    const whole = Math.floor(minor / 100);
    const cents = minor % 100;
    return cents ? `${whole}.${String(cents).padStart(2, '0')}` : String(whole);
}

function applyDiscount(minor, percent) {
    return Math.round((minor * (100 - percent)) / 100);
}

/** Ziina takes AED only, so Saudi riyal is converted with the (fixed, pegged) rate. */
function toAedMinor(minor, currency, sarToAed) {
    return currency === 'SAR' ? Math.round(minor * sarToAed) : minor;
}

module.exports = {
    normalize, stripNoise, findPrice, isValidAmount,
    formatMinor, plainMinor, applyDiscount, toAedMinor, numToMinor,
};
