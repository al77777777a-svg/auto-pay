'use strict';
/**
 * Tiny PNG reader / writer that uses ONLY Node's built-in zlib.
 *
 * Why: the bot has to write the price on the Payment photo.  Doing it with our own
 * ~150 lines means there is no native image library to compile or to break on Railway.
 *
 *   decodePNG(buffer) -> { width, height, data }   data = RGBA, 8 bit, 4 bytes per pixel
 *   encodePNG({ width, height, data }, opts)  -> Buffer   (RGB or RGBA, adaptive filters)
 *
 * Reads : 8-bit, not interlaced - grey, RGB, palette, grey+alpha, RGBA.
 * Writes: 8-bit RGB (default) or RGBA.
 */
const zlib = require('zlib');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// ---------- CRC32 (needed for PNG chunks) ----------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

// ---------- decode ----------
function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilter(raw, width, height, bpp) {
    const stride = width * bpp;
    const out = Buffer.alloc(stride * height);
    let pos = 0;
    for (let y = 0; y < height; y++) {
        const type = raw[pos++];
        const row = y * stride;
        const up = row - stride;
        for (let i = 0; i < stride; i++) {
            const x = raw[pos + i];
            const a = i >= bpp ? out[row + i - bpp] : 0;
            const b = y > 0 ? out[up + i] : 0;
            const c = i >= bpp && y > 0 ? out[up + i - bpp] : 0;
            let v;
            switch (type) {
                case 0: v = x; break;
                case 1: v = x + a; break;
                case 2: v = x + b; break;
                case 3: v = x + ((a + b) >> 1); break;
                case 4: v = x + paeth(a, b, c); break;
                default: throw new Error(`Bad PNG filter type ${type}`);
            }
            out[row + i] = v & 255;
        }
        pos += stride;
    }
    return out;
}

function decodePNG(input) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('This is not a PNG file');

    let pos = 8;
    let ihdr = null;
    let plte = null;
    let trns = null;
    const idat = [];
    while (pos + 12 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString('latin1', pos + 4, pos + 8);
        const start = pos + 8;
        const end = start + len;
        if (end + 4 > buf.length) throw new Error('The PNG file is cut off (truncated)');
        const data = buf.subarray(start, end);
        if (type === 'IHDR') {
            ihdr = {
                width: data.readUInt32BE(0),
                height: data.readUInt32BE(4),
                bitDepth: data[8],
                colorType: data[9],
                interlace: data[12],
            };
        } else if (type === 'PLTE') plte = data;
        else if (type === 'tRNS') trns = data;
        else if (type === 'IDAT') idat.push(data);
        else if (type === 'IEND') break;
        pos = end + 4;
    }
    if (!ihdr) throw new Error('The PNG file has no header');
    if (ihdr.bitDepth !== 8) throw new Error(`PNG bit depth ${ihdr.bitDepth} is not supported - save the picture as a normal 8-bit PNG`);
    if (ihdr.interlace !== 0) throw new Error('Interlaced PNG is not supported - save the picture without interlacing');

    const bppByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const bpp = bppByType[ihdr.colorType];
    if (!bpp) throw new Error(`PNG colour type ${ihdr.colorType} is not supported`);

    const { width, height } = ihdr;
    const raw = zlib.inflateSync(Buffer.concat(idat));
    if (raw.length < (width * bpp + 1) * height) throw new Error('The PNG pixel data is incomplete');
    const px = unfilter(raw, width, height, bpp);

    const n = width * height;
    const out = Buffer.allocUnsafe(n * 4);
    for (let i = 0, s = 0, d = 0; i < n; i++, s += bpp, d += 4) {
        switch (ihdr.colorType) {
            case 6: out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = px[s + 3]; break;
            case 2: out[d] = px[s]; out[d + 1] = px[s + 1]; out[d + 2] = px[s + 2]; out[d + 3] = 255; break;
            case 0: out[d] = out[d + 1] = out[d + 2] = px[s]; out[d + 3] = 255; break;
            case 4: out[d] = out[d + 1] = out[d + 2] = px[s]; out[d + 3] = px[s + 1]; break;
            case 3: {
                const idx = px[s];
                if (!plte || idx * 3 + 2 >= plte.length) throw new Error('Bad PNG palette');
                out[d] = plte[idx * 3];
                out[d + 1] = plte[idx * 3 + 1];
                out[d + 2] = plte[idx * 3 + 2];
                out[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
                break;
            }
            default: break;
        }
    }
    return { width, height, data: out };
}

// ---------- encode ----------
function chunk(type, data) {
    const out = Buffer.allocUnsafe(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
}

function encodePNG({ width, height, data }, { alpha = false, level = 6 } = {}) {
    const ch = alpha ? 4 : 3;
    const stride = width * ch;
    const raw = Buffer.allocUnsafe((stride + 1) * height);

    let prev = Buffer.alloc(stride);
    let cur = Buffer.allocUnsafe(stride);
    const cand = [0, 1, 2, 3, 4].map(() => Buffer.allocUnsafe(stride));

    for (let y = 0; y < height; y++) {
        // current scanline (RGB or RGBA)
        if (alpha) {
            data.copy(cur, 0, y * width * 4, (y + 1) * width * 4);
        } else {
            for (let x = 0, s = y * width * 4, d = 0; x < width; x++, s += 4, d += 3) {
                cur[d] = data[s]; cur[d + 1] = data[s + 1]; cur[d + 2] = data[s + 2];
            }
        }
        // try the 5 PNG filters, keep the one with the smallest "sum of absolute values"
        for (let i = 0; i < stride; i++) {
            const x = cur[i];
            const a = i >= ch ? cur[i - ch] : 0;
            const b = prev[i];
            const c = i >= ch ? prev[i - ch] : 0;
            cand[0][i] = x;
            cand[1][i] = (x - a) & 255;
            cand[2][i] = (x - b) & 255;
            cand[3][i] = (x - ((a + b) >> 1)) & 255;
            cand[4][i] = (x - paeth(a, b, c)) & 255;
        }
        let best = 0;
        let bestScore = Infinity;
        for (let f = 0; f < 5; f++) {
            let score = 0;
            const arr = cand[f];
            for (let i = 0; i < stride; i++) { const v = arr[i]; score += v < 128 ? v : 256 - v; }
            if (score < bestScore) { bestScore = score; best = f; }
        }
        const o = y * (stride + 1);
        raw[o] = best;
        cand[best].copy(raw, o + 1);

        const t = prev; prev = cur; cur = t;
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;                 // bit depth
    ihdr[9] = alpha ? 6 : 2;     // colour type
    return Buffer.concat([
        SIGNATURE,
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

module.exports = { decodePNG, encodePNG };
