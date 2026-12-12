'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decodePNG, encodePNG } = require('./png');
const { renderInvoiceImage, preload } = require('./invoiceImage');
const { DESIGNS, DEFAULT_DESIGN, BRAND_COLOR, designName } = require('./designs');

const NAMES = Object.keys(DESIGNS);
const templates = {};
function templateOf(name) {
    if (!templates[name]) templates[name] = decodePNG(fs.readFileSync(path.join(__dirname, DESIGNS[name].template)));
    return templates[name];
}

// the only part of each picture the price may touch (pixels on the 1536 x 1024 picture)
const AREA = {
    banner: { x0: 70, x1: 112 + 748 + 40, y0: 405, y1: 685 },  // between the line under "PAYMENT INVOICE" and the line above "Secure payment"
    glass: { x0: 186, x1: 1350, y0: 335, y1: 712 },            // between the two lines of the card
    classic: { x0: 34, x1: 38 + 940 + 4, y0: 760, y1: 1000 },  // the box under the "Payment" bar
};

/** bounding box of every pixel that is different from the original photo of that design */
function changedBox(png, design) {
    const template = templateOf(design);
    const out = decodePNG(png);
    assert.equal(out.width, template.width);
    assert.equal(out.height, template.height);
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, count = 0;
    for (let y = 0; y < out.height; y++) {
        for (let x = 0; x < out.width; x++) {
            const i = (y * out.width + x) * 4;
            if (out.data[i] !== template.data[i] || out.data[i + 1] !== template.data[i + 1] || out.data[i + 2] !== template.data[i + 2]) {
                count++;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    return { minX, minY, maxX, maxY, count, out };
}

function insideArea(box, design, label) {
    const a = AREA[design];
    assert.ok(box.minX >= a.x0 && box.maxX <= a.x1, `${label}: x ${box.minX}..${box.maxX} must stay in ${a.x0}..${a.x1}`);
    assert.ok(box.minY >= a.y0 && box.maxY <= a.y1, `${label}: y ${box.minY}..${box.maxY} must stay in ${a.y0}..${a.y1}`);
}

function whitePixels(box) {
    let white = 0;
    for (let y = box.minY; y <= box.maxY; y++) {
        for (let x = box.minX; x <= box.maxX; x++) {
            const i = (y * box.out.width + x) * 4;
            if (box.out.data[i] > 240 && box.out.data[i + 1] > 240 && box.out.data[i + 2] > 240) white++;
        }
    }
    return white;
}

test('PNG writer + reader round trip (RGB and RGBA)', () => {
    const w = 37, h = 23;
    const data = Buffer.alloc(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = (i * 7) & 255; data[i + 1] = (i * 13) & 255; data[i + 2] = (i * 29) & 255; data[i + 3] = (i * 3) & 255;
    }
    const rgba = decodePNG(encodePNG({ width: w, height: h, data }, { alpha: true }));
    assert.deepEqual(rgba.data, data);

    const rgb = decodePNG(encodePNG({ width: w, height: h, data }, { alpha: false }));
    for (let i = 0; i < data.length; i += 4) {
        assert.equal(rgb.data[i], data[i]);
        assert.equal(rgb.data[i + 1], data[i + 1]);
        assert.equal(rgb.data[i + 2], data[i + 2]);
        assert.equal(rgb.data[i + 3], 255);
    }
});

test('PNG reader refuses things that are not PNG', () => {
    assert.throws(() => decodePNG(Buffer.from('hello world, not a png')), /not a PNG/);
});

test('designs: the default exists, every design has its picture (1536 x 1024) and a drawing area', () => {
    assert.equal(DEFAULT_DESIGN, 'banner');
    assert.deepEqual(NAMES.sort(), ['banner', 'classic', 'glass']);
    assert.match(BRAND_COLOR, /^#[0-9a-f]{6}$/i);
    for (const name of NAMES) {
        const t = templateOf(name);
        assert.equal(t.width, 1536, name);
        assert.equal(t.height, 1024, name);
        assert.ok(AREA[name], `${name} needs an area in this test`);
    }
});

test('designName: any spelling of a design works, anything else = the default', () => {
    assert.equal(designName('glass'), 'glass');
    assert.equal(designName('  GLASS '), 'glass');
    assert.equal(designName('Classic'), 'classic');
    assert.equal(designName('nope'), DEFAULT_DESIGN);
    assert.equal(designName(''), DEFAULT_DESIGN);
    assert.equal(designName(undefined), DEFAULT_DESIGN);
    assert.equal(designName('__proto__'), DEFAULT_DESIGN);
    assert.equal(designName('constructor'), DEFAULT_DESIGN);
});

for (const design of NAMES) {
    test(`${design}: the price is written only in its own place on the picture`, () => {
        const box = changedBox(renderInvoiceImage({ amountText: '100', currency: 'AED', design }), design);
        assert.ok(box.count > 5000, `the price should change many pixels (changed ${box.count})`);
        insideArea(box, design, '100 AED');
        assert.ok(whitePixels(box) > 1500, `white number pixels: ${whitePixels(box)}`);
    });

    test(`${design}: SAR, decimals and a very long price still fit (the price shrinks by itself)`, () => {
        for (const [text, cur] of [['20.99', 'SAR'], ['1,250.50', 'AED'], ['100,000.00', 'SAR'], ['99,999.99', 'AED'], ['12,345,678.90', 'AED']]) {
            const box = changedBox(renderInvoiceImage({ amountText: text, currency: cur, design }), design);
            insideArea(box, design, `${text} ${cur}`);
            assert.ok(whitePixels(box) > 800, `${text} ${cur} white pixels: ${whitePixels(box)}`);
        }
    });

    test(`${design}: different prices give different pictures, the same price is served from memory`, () => {
        const a = renderInvoiceImage({ amountText: '30', currency: 'AED', design });
        const b = renderInvoiceImage({ amountText: '300', currency: 'AED', design });
        const c = renderInvoiceImage({ amountText: '30', currency: 'SAR', design });
        assert.notDeepEqual(a, b);
        assert.notDeepEqual(a, c);
        assert.equal(renderInvoiceImage({ amountText: '30', currency: 'AED', design }), a);
    });

    test(`${design}: picture is a sensible size for Discord`, () => {
        const png = renderInvoiceImage({ amountText: '1,250.50', currency: 'AED', design });
        assert.ok(png.length < 6 * 1024 * 1024, `picture size ${(png.length / 1024).toFixed(0)} KB`);
    });
}

test('the same price looks different in each design, and no design given = the default design', () => {
    const pics = NAMES.map((design) => renderInvoiceImage({ amountText: '55', currency: 'AED', design }));
    assert.equal(new Set(pics.map((p) => p.toString('base64'))).size, NAMES.length);
    assert.equal(renderInvoiceImage({ amountText: '55', currency: 'AED' }), renderInvoiceImage({ amountText: '55', currency: 'AED', design: DEFAULT_DESIGN }));
    assert.equal(renderInvoiceImage({ amountText: '55', currency: 'AED', design: 'does-not-exist' }), renderInvoiceImage({ amountText: '55', currency: 'AED', design: DEFAULT_DESIGN }));
});

test('banner: number on the left, the big logo on the right stays untouched', () => {
    const box = changedBox(renderInvoiceImage({ amountText: '100', currency: 'AED', design: 'banner' }), 'banner');
    assert.ok(box.maxX < 960, `price must stay clear of the logo (x ${box.maxX})`);
});

test('glass: price is centred in the card', () => {
    const box = changedBox(renderInvoiceImage({ amountText: '100', currency: 'AED', design: 'glass' }), 'glass');
    const mid = (box.minX + box.maxX) / 2;
    assert.ok(Math.abs(mid - 768) < 25, `price middle ${mid} should be near the middle of the picture (768)`);
});

test('preload: checks the picture of the chosen design, an unknown name falls back to the default', () => {
    for (const name of NAMES) assert.equal(preload(name), true);
    assert.equal(preload('nope'), true);
    assert.equal(preload(), true);
});
