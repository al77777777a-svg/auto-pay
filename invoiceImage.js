'use strict';
/**
 * Writes the price on the Payment photo.
 *
 *   renderInvoiceImage({ amountText: '1,250', currency: 'AED', design: 'banner' })  ->  PNG Buffer
 *
 * How it works (no native libraries, only Node built-ins):
 *   1. the photo of the chosen design (see designs.js) is decoded to pixels
 *   2. if the design has a price box, the box is drawn
 *   3. the price is written with letters cut from the Poppins Bold atlas
 *      (poppins-bold.atlas.png / .json) - big white number + small light-blue AED / SAR,
 *      with a soft shadow behind the letters when the design asks for it
 *   4. the picture is encoded back to PNG
 *
 * Designs, positions and sizes live in designs.js - this file only draws.
 * To use another photo: put a 1536 x 1024 PNG next to this file and add a block in designs.js.
 */
const fs = require('fs');
const path = require('path');
const { decodePNG, encodePNG } = require('./png');
const { DESIGNS, REF_WIDTH, designName } = require('./designs');

const FILES = {
    atlas: path.join(__dirname, 'poppins-bold.atlas.png'),
    meta: path.join(__dirname, 'poppins-bold.atlas.json'),
};

// ---------- assets (loaded once) ----------
let font = null;
function loadFont() {
    if (font) return font;
    const atlasImg = decodePNG(fs.readFileSync(FILES.atlas));
    const meta = JSON.parse(fs.readFileSync(FILES.meta, 'utf8'));
    // the atlas is a grey picture: keep one channel = how much "ink" each pixel has
    const cov = Buffer.allocUnsafe(atlasImg.width * atlasImg.height);
    for (let i = 0, j = 0; i < cov.length; i++, j += 4) cov[i] = atlasImg.data[j];
    font = { meta, atlas: { width: atlasImg.width, cov } };
    return font;
}

const templates = new Map();
function loadTemplate(name) {
    if (!templates.has(name)) {
        templates.set(name, decodePNG(fs.readFileSync(path.join(__dirname, DESIGNS[name].template))));
    }
    return templates.get(name);
}

// ---------- drawing helpers ----------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function blend(data, i, rgb, a) {
    data[i] = (data[i] + (rgb[0] - data[i]) * a + 0.5) | 0;
    data[i + 1] = (data[i + 1] + (rgb[1] - data[i + 1]) * a + 0.5) | 0;
    data[i + 2] = (data[i + 2] + (rgb[2] - data[i + 2]) * a + 0.5) | 0;
}

/** Rounded rectangle with soft (anti-aliased) edges: translucent fill + border line. */
function drawBox(img, x, y, w, h, r, border, style) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const hx = w / 2 - r;
    const hy = h / 2 - r;
    for (let py = Math.floor(y) - 2; py < Math.ceil(y + h) + 2; py++) {
        if (py < 0 || py >= img.height) continue;
        for (let px = Math.floor(x) - 2; px < Math.ceil(x + w) + 2; px++) {
            if (px < 0 || px >= img.width) continue;
            const qx = Math.abs(px + 0.5 - cx) - hx;
            const qy = Math.abs(py + 0.5 - cy) - hy;
            const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; // <0 inside
            const outer = clamp01(0.5 - d);
            if (outer <= 0) continue;
            const i = (py * img.width + px) * 4;
            blend(img.data, i, style.fill, outer * style.fillAlpha);
            const ring = outer * clamp01(d + border + 0.5);
            if (ring > 0) blend(img.data, i, style.borderColor, ring * style.borderAlpha);
        }
    }
}

/** Ink coverage (0..1) of a glyph picture at a fractional position (bilinear). */
function sample(atlas, g, u, v) {
    const x = u - 0.5;
    const y = v - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const at = (i, j) => (i < 0 || j < 0 || i >= g.w || j >= g.h ? 0 : atlas.cov[(g.y + j) * atlas.width + g.x + i]);
    const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
    const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
    return (top * (1 - fy) + bottom * fy) / 255;
}

/**
 * One letter. `put(px, py, coverage)` is called for every pixel the letter touches
 * (inside `area` = {x0, y0, x1, y1}); the caller decides what to do with it.
 */
function drawGlyph(area, atlas, g, penX, baselineY, s, put) {
    const left = penX + g.ox * s;
    const top = baselineY + g.oy * s;
    const dx0 = Math.floor(left);
    const dy0 = Math.floor(top);
    const fx = left - dx0;
    const fy = top - dy0;
    const dw = Math.ceil(g.w * s) + 1;
    const dh = Math.ceil(g.h * s) + 1;
    for (let yy = 0; yy < dh; yy++) {
        const py = dy0 + yy;
        if (py < area.y0 || py >= area.y1) continue;
        for (let xx = 0; xx < dw; xx++) {
            const px = dx0 + xx;
            if (px < area.x0 || px >= area.x1) continue;
            let cov = 0; // 2 x 2 sub-samples per pixel = smooth edges when the letter is scaled down
            for (let sy = 0; sy < 2; sy++) {
                for (let sx = 0; sx < 2; sx++) {
                    cov += sample(atlas, g, (xx + (sx + 0.5) / 2 - fx) / s, (yy + (sy + 0.5) / 2 - fy) / s);
                }
            }
            cov /= 4;
            if (cov > 0.003) put(px, py, cov);
        }
    }
}

/** Put letters in a row (same baseline).  parts: [{ text, rel, color, gap }] */
function layoutText(meta, parts, mainScale) {
    const items = [];
    let x = 0;
    for (const part of parts) {
        const s = mainScale * part.rel;
        x += (part.gap || 0) * meta.size * mainScale;
        for (const ch of part.text) {
            const g = meta.glyphs[ch];
            if (!g) { x += meta.spaceAdvance * s; continue; }
            items.push({ g, x, s, color: part.color });
            x += g.adv * s;
        }
    }
    let minX = Infinity;
    let maxX = -Infinity;
    for (const it of items) {
        minX = Math.min(minX, it.x + it.g.ox * it.s);
        maxX = Math.max(maxX, it.x + (it.g.ox + it.g.w) * it.s);
    }
    return { items, minX, inkWidth: maxX - minX };
}

// ---------- soft shadow behind the letters ----------
/** Box blur along x (src -> dst); pixels outside the picture count as 0. */
function blurX(src, dst, w, h, r) {
    const n = 2 * r + 1;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        let sum = 0;
        for (let x = 0; x <= r && x < w; x++) sum += src[row + x];
        for (let x = 0; x < w; x++) {
            dst[row + x] = sum / n;
            if (x + r + 1 < w) sum += src[row + x + r + 1];
            if (x - r >= 0) sum -= src[row + x - r];
        }
    }
}

/** Box blur along y (src -> dst). */
function blurY(src, dst, w, h, r) {
    const n = 2 * r + 1;
    for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let y = 0; y <= r && y < h; y++) sum += src[y * w + x];
        for (let y = 0; y < h; y++) {
            dst[y * w + x] = sum / n;
            if (y + r + 1 < h) sum += src[(y + r + 1) * w + x];
            if (y - r >= 0) sum -= src[(y - r) * w + x];
        }
    }
}

/** Dark, blurred copy of the letters, a little lower than the letters themselves. */
function drawShadow(img, atlas, items, originX, baseline, shadow, k) {
    const radius = Math.max(1, Math.round(shadow.blur * k));
    const dy = shadow.dy * k;
    const pad = radius * 3 + 3;

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const it of items) {
        const gx = originX + it.x + it.g.ox * it.s;
        const gy = baseline + dy + it.g.oy * it.s;
        x0 = Math.min(x0, gx);
        y0 = Math.min(y0, gy);
        x1 = Math.max(x1, gx + it.g.w * it.s);
        y1 = Math.max(y1, gy + it.g.h * it.s);
    }
    const area = {
        x0: Math.max(0, Math.floor(x0 - pad)),
        y0: Math.max(0, Math.floor(y0 - pad)),
        x1: Math.min(img.width, Math.ceil(x1 + pad)),
        y1: Math.min(img.height, Math.ceil(y1 + pad)),
    };
    const w = area.x1 - area.x0;
    const h = area.y1 - area.y0;
    if (w <= 0 || h <= 0) return;

    let map = new Float32Array(w * h);
    let spare = new Float32Array(w * h);
    for (const it of items) {
        drawGlyph(area, atlas, it.g, originX + it.x, baseline + dy, it.s, (px, py, cov) => {
            const j = (py - area.y0) * w + (px - area.x0);
            if (cov > map[j]) map[j] = cov;
        });
    }
    for (let pass = 0; pass < 3; pass++) { // 3 box blurs look like a gaussian blur
        blurX(map, spare, w, h, radius);
        blurY(spare, map, w, h, radius);
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const a = map[y * w + x] * shadow.alpha;
            if (a > 0.003) blend(img.data, ((area.y0 + y) * img.width + area.x0 + x) * 4, shadow.color, a);
        }
    }
}

// ---------- public ----------
const cache = new Map(); // small memory of the last pictures (same price twice = instant)
const CACHE_SIZE = 12;

/**
 * @param {{amountText: string, currency: 'AED'|'SAR', design?: string}} opts   amountText e.g. "30", "1,250.50"
 * @returns {Buffer} PNG
 */
function renderInvoiceImage({ amountText, currency, design }) {
    const name = designName(design);
    const key = `${name}|${amountText}|${currency}`;
    if (cache.has(key)) {
        const hit = cache.get(key);
        cache.delete(key);
        cache.set(key, hit);
        return hit;
    }

    const spec = DESIGNS[name];
    const { meta, atlas } = loadFont();
    const template = loadTemplate(name);
    const k = template.width / REF_WIDTH;
    const img = { width: template.width, height: template.height, data: Buffer.from(template.data) };
    const box = spec.box;

    // the letters (a very long price is shrunk so it still fits)
    const maxInk = (spec.maxWidth - (box ? 2 * box.padX : 0)) * k;
    const parts = [
        { text: String(amountText), rel: 1, color: spec.colors.number },
        { text: currency, rel: spec.unitScale, color: spec.colors.unit, gap: spec.unitGap },
    ];
    let scale = k * spec.numberScale;
    let lay = layoutText(meta, parts, scale);
    if (lay.inkWidth > maxInk) {
        scale *= maxInk / lay.inkWidth;
        lay = layoutText(meta, parts, scale);
    }
    const digitH = meta.digitHeight * scale;

    // where they go
    let baseline;
    let inkLeft;
    if (box) {
        const boxH = box.height * k;
        const boxW = lay.inkWidth + 2 * box.padX * k;
        const boxTop = spec.cy !== undefined ? spec.cy * k - boxH / 2 : template.height - spec.bottomGap * k - boxH;
        const boxLeft = spec.anchor === 'center' ? spec.x * k - boxW / 2 : spec.x * k;
        drawBox(img, boxLeft, boxTop, boxW, boxH, box.radius * k, box.border * k, box);
        baseline = boxTop + (boxH + digitH) / 2;
        inkLeft = boxLeft + box.padX * k;
    } else {
        baseline = spec.cy * k + digitH / 2;
        inkLeft = spec.anchor === 'center' ? spec.x * k - lay.inkWidth / 2 : spec.x * k;
    }
    const originX = inkLeft - lay.minX;

    if (spec.shadow) drawShadow(img, atlas, lay.items, originX, baseline, spec.shadow, k);

    const whole = { x0: 0, y0: 0, x1: img.width, y1: img.height };
    for (const it of lay.items) {
        drawGlyph(whole, atlas, it.g, originX + it.x, baseline, it.s,
            (px, py, cov) => blend(img.data, (py * img.width + px) * 4, it.color, cov));
    }

    const png = encodePNG(img, { alpha: false, level: 3 }); // level 3 = twice as fast as 6, the file is only ~10% bigger
    cache.set(key, png);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    return png;
}

/** Load everything now, so a missing / broken file shows up at start-up (not on the first invoice). */
function preload(design) {
    loadFont();
    loadTemplate(designName(design));
    return true;
}

module.exports = { renderInvoiceImage, preload, DESIGNS };
