'use strict';
/**
 * The looks of the Payment photo.
 *
 * Every design = one picture (1536 x 1024 PNG) + the place where the price is written on it.
 * Pick the design with the variable INVOICE_DESIGN (Railway -> Variables):
 *
 *      banner   (default)  blue banner, big price on the left, Vola "V" on the right
 *      glass               glass card, price in the middle
 *      classic             the first photo with the word "Payment" + a glass price box under it
 *
 * All numbers are measured on a 1536 px wide picture (they scale by themselves if the picture is bigger).
 *
 *   anchor      'left'   -> x is the left edge of the price (or of its box)
 *               'center' -> x is the middle of the price
 *   cy          height of the middle of the price      (or bottomGap = space between the box and the bottom)
 *   maxWidth    the price (with its box) is never wider than this - longer prices are shrunk
 *   numberScale size of the number  (1 = 144 px letters of the font file)
 *   unitScale   AED / SAR letters are this much of the number size
 *   unitGap     space between the number and AED / SAR
 *   box         rounded box behind the price (null = none)
 *   shadow      soft shadow behind the letters (null = none)
 */
const REF_WIDTH = 1536;
const DEFAULT_DESIGN = 'banner';
const BRAND_COLOR = '#506EBD'; // Vola server theme color

const WHITE = [255, 255, 255];
const LIGHT_BLUE = [189, 221, 249];
const NAVY = [3, 10, 35];

const DESIGNS = {
    banner: {
        title: 'Blue banner',
        template: 'template-banner.png',
        anchor: 'left',
        x: 112,
        cy: 545,
        maxWidth: 748, // as wide as the line under the price
        numberScale: 1.6,
        unitScale: 0.5,
        unitGap: 0.18,
        colors: { number: WHITE, unit: LIGHT_BLUE },
        box: null,
        shadow: { color: NAVY, alpha: 0.42, blur: 9, dy: 7 },
    },
    glass: {
        title: 'Glass card',
        template: 'template-glass.png',
        anchor: 'center',
        x: 768,
        cy: 523,
        maxWidth: 1040, // the card is 1164 wide inside the lines
        numberScale: 1.9,
        unitScale: 0.45,
        unitGap: 0.2,
        colors: { number: WHITE, unit: LIGHT_BLUE },
        box: null,
        shadow: { color: NAVY, alpha: 0.42, blur: 10, dy: 8 },
    },
    classic: {
        title: 'Classic (photo with the word Payment)',
        template: 'payment-template.png',
        anchor: 'left',
        x: 38, // lines up with the "Payment" bar
        bottomGap: 56,
        maxWidth: 940, // keeps the box clear of the card machine on the right
        numberScale: 1.15,
        unitScale: 0.5,
        unitGap: 0.18,
        colors: { number: WHITE, unit: LIGHT_BLUE },
        box: {
            height: 176,
            radius: 56,
            padX: 60,
            border: 3,
            fill: [120, 170, 240],
            fillAlpha: 0.2,
            borderColor: LIGHT_BLUE,
            borderAlpha: 0.95,
        },
        shadow: null,
    },
};

/** Name from the settings -> a design that exists (not case sensitive; anything unknown = the default). */
function designName(name) {
    const key = String(name || '').trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(DESIGNS, key) ? key : DEFAULT_DESIGN;
}

module.exports = { DESIGNS, DEFAULT_DESIGN, REF_WIDTH, BRAND_COLOR, designName };
