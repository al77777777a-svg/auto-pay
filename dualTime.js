'use strict';
/**
 * Shows the same moment in UAE time (Asia/Dubai, UTC+4) and Saudi time (Asia/Riyadh, UTC+3).
 * Fixed zones - it does NOT depend on where the viewer is, and it works on Railway (UTC server).
 */
const ZONES = [
    { flag: '🇦🇪', label: 'الإمارات', tz: 'Asia/Dubai' },
    { flag: '🇸🇦', label: 'السعودية', tz: 'Asia/Riyadh' },
];

function fmtTime(date, tz) {
    return new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true,
    }).format(date);
}

function fmtDate(date, tz) {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric',
    }).format(date);
}

function toDate(input) {
    const d = input instanceof Date ? input : new Date(input ?? Date.now());
    return Number.isNaN(d.getTime()) ? new Date() : d;
}

/** one line: "🇦🇪 الإمارات 07:05 PM  |  🇸🇦 السعودية 06:05 PM" */
function dualTimeLine(input, { withDate = false, separator = '  |  ' } = {}) {
    const d = toDate(input);
    return ZONES.map((z) => {
        const t = fmtTime(d, z.tz);
        return `${z.flag} ${z.label} **${withDate ? `${fmtDate(d, z.tz)} ` : ''}${t}**`;
    }).join(separator);
}

module.exports = { dualTimeLine, fmtTime, fmtDate, ZONES };
