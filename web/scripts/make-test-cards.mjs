// Generates the test cards in public/media/test-cards/: PAL (720×576 PNG; 4:3, or 16:9 anamorphic / letterboxed) and
// NTSC (720×480 PNG, 4:3). Pure Node (zlib only): `node scripts/make-test-cards.mjs`.
//
// Recreations of the patterns of well-known test cards (no photos, logos or station names): gratings use real
// frequencies for the lab raster, 720 pixels over the active line (PAL 52 µs, ITU-R BT.1700 625; NTSC 52.66 µs,
// SMPTE 170M).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const W = 720
const H = 576
/** Display width of the raster on a 4:3 screen (pixel aspect 16:15), so circles stay round. */
const DW = (H * 4) / 3
/** Display width of an anamorphic 16:9 raster (the receiver stretches the 720 pixels to 16:9). */
const DW_WIDE = (H * 16) / 9
/** Letterboxed 16:9 inside 4:3: picture height and the black bar above and below it. */
const LETTERBOX_H = (DW * 9) / 16
const LETTERBOX_BAR = (H - LETTERBOX_H) / 2
const PX_PER_US = W / 52
/** NTSC raster (SMPTE 170M as the lab's `ntscStandard.ts`): 720×480, 4:3 on 640 display pixels, 720 pixels over the
 *  52.66 µs active line (H = 910 / 14.318 MHz, less the 10.9 µs line blanking). */
const NTSC = { w: 720, h: 480, dw: (480 * 4) / 3, pxPerUs: 720 / (910 / (315 / 22) - 10.9) }
const SS = 3 // supersampling per axis
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'media', 'test-cards')

// --- Colours (R'G'B' 0..1; 75% = EBU 75/0 amplitude) -------------------------------------------
const grey = (v) => [v, v, v]
const BLACK = grey(0)
const WHITE = grey(1)
const W75 = grey(0.75)
const BARS_75 = [[0.75, 0.75, 0], [0, 0.75, 0.75], [0, 0.75, 0], [0.75, 0, 0.75], [0.75, 0, 0], [0, 0, 0.75]] // Y C G M R B

/** Sine grating between black and white at `mhz`, `x` in raster pixels (`pxPerUs`: the raster's pixels per µs). */
const grating = (x, mhz, pxPerUs = PX_PER_US) => grey(0.5 + 0.5 * Math.sin((2 * Math.PI * mhz * x) / pxPerUs))

// --- 5×7 bitmap font (only the characters the cards use) ---------------------------------------
const FONT = {
  ' ': '00000 00000 00000 00000 00000 00000 00000',
  '.': '00000 00000 00000 00000 00000 01100 01100',
  ':': '00000 01100 01100 00000 01100 01100 00000',
  '0': '01110 10001 10011 10101 11001 10001 01110',
  '1': '00100 01100 00100 00100 00100 00100 01110',
  '2': '01110 10001 00001 00010 00100 01000 11111',
  '3': '11110 00001 00001 01110 00001 00001 11110',
  '4': '00010 00110 01010 10010 11111 00010 00010',
  '5': '11111 10000 11110 00001 00001 10001 01110',
  '6': '00110 01000 10000 11110 10001 10001 01110',
  '8': '01110 10001 10001 01110 10001 10001 01110',
  '9': '01110 10001 10001 01111 00001 00010 01100',
  A: '01110 10001 10001 11111 10001 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  H: '10001 10001 10001 11111 10001 10001 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  '7': '11111 00001 00010 00100 01000 01000 01000',
}

/** True if display point (dx, dy) is on the text `str` centred at (cx, cy) with `scale` display px per dot. */
function textHit(str, dx, dy, cx, cy, scale) {
  const width = (str.length * 6 - 1) * scale
  const col = Math.floor((dx - (cx - width / 2)) / scale)
  const row = Math.floor((dy - (cy - (7 * scale) / 2)) / scale)
  if (row < 0 || row > 6 || col < 0 || col >= str.length * 6) return false
  const glyph = FONT[str[Math.floor(col / 6)]]
  return glyph !== undefined && col % 6 < 5 && glyph.split(' ')[row][col % 6] === '1'
}

// --- Shared geometry -------------------------------------------------------------------------
/** White grid lines (`cols` × `rows` cells over a `dw` × `h` display frame) on `bg`, line width in display px. */
function gridAt(dx, dy, cols, rows, bg, line = 2.2, dw = DW, h = H) {
  const cw = dw / cols
  const ch = h / rows
  const nearV = Math.abs(dx - Math.round(dx / cw) * cw) < line / 2
  const nearH = Math.abs(dy - Math.round(dy / ch) * ch) < line / 2
  return nearV || nearH ? WHITE : bg
}

/** Bands of a circle split into equal-height rows: index of the row at dy, or -1 outside. */
const band = (dy, top, height, count) => (dy < top || dy >= top + height ? -1 : Math.floor(((dy - top) / height) * count))

/**
 * Philips circle pattern (PAL B/G) in a `dw` × `h` display frame: grid (`cols` × `rows` square cells),
 * castellated border, circle with 75% square wave, ID box, EBU colour bars, centre cross,
 * 0.8–4.8 MHz gratings, 6-step grey scale, lower ID box, black/white and red-on-yellow steps,
 * R−Y / B−Y side bars. `corners` adds the widescreen (PM5644 16:9) corner circles; `lowerText` fills the lower box.
 */
function circlePattern(x, dx, dy, { dw = DW, h = H, cols = 19, rows = 14, corners = false, lowerText = '' } = {}) {
  const cw = dw / cols
  const ch = h / rows
  const grid = (bg) => gridAt(dx, dy, cols, rows, bg, 2.2, dw, h)
  // Castellated border: alternating black/white half cells around the edge.
  if (dx < cw / 2 || dx > dw - cw / 2 || dy < ch / 2 || dy > h - ch / 2) {
    const index = dx < cw / 2 || dx > dw - cw / 2 ? Math.floor(dy / ch) : Math.floor(dx / cw)
    return index % 2 ? WHITE : BLACK
  }
  const cx = dw / 2
  const cy = h / 2
  const r = ch * 6
  const textScale = ch / 14
  const inCircle = (dx - cx) ** 2 + (dy - cy) ** 2 <= r * r
  if (!inCircle) {
    // Widescreen corner circles: white ring with a cross, for geometry and overscan in the corners.
    if (corners) {
      const ccx = dx < cx ? cw * 2.5 : dw - cw * 2.5
      const ccy = dy < cy ? ch * 2.5 : h - ch * 2.5
      const distance = Math.hypot(dx - ccx, dy - ccy)
      if (distance < ch * 1.6) {
        if (Math.abs(distance - ch * 1.5) < 1.4 || Math.abs(dx - ccx) < 1 || Math.abs(dy - ccy) < 1) return WHITE
        return BLACK
      }
    }
    // Side colour-difference bars just outside the circle (R−Y left, B−Y right), as on the original.
    const side = Math.abs(dx - cx) > r * 0.92 && Math.abs(dx - cx) < r * 0.92 + cw && Math.abs(dy - cy) < ch * 3
    if (side) return dx < cx ? (dy < cy ? [0.75, 0.33, 0.45] : [0.2, 0.55, 0.45]) : (dy < cy ? [0.4, 0.45, 0.85] : [0.55, 0.5, 0.15])
    return grid(grey(0.42))
  }
  const top = cy - r
  const u = (dx - (cx - r)) / (2 * r) // 0..1 across the circle
  const inBox = Math.abs(dx - cx) < r * 0.45
  switch (band(dy, top, 2 * r, 10)) {
    case 0: return Math.floor(u * 12) % 2 ? W75 : BLACK // square wave, 75%
    case 1: return textHit('PAL LAB', dx, dy, cx, top + ch * 1.5, textScale) ? WHITE : (inBox ? BLACK : grid(grey(0.42)))
    case 2: case 3: return BARS_75[Math.min(5, Math.floor(u * 6))]
    case 4: case 5: {
      // Centre: black field with white cross (interlace check) and white bars at the circle edge.
      if (Math.abs(dx - cx) < 1.2 || Math.abs(dy - cy) < 1.2) return WHITE
      return u < 0.08 || u > 0.92 ? WHITE : BLACK
    }
    case 6: {
      // 0.8, 1.8, 2.8, 3.8, 4.8 MHz gratings after a white reference block.
      if (u < 0.05) return WHITE
      const mhz = [0.8, 1.8, 2.8, 3.8, 4.8]
      return grating(x, mhz[Math.min(4, Math.floor(((u - 0.05) / 0.95) * 5))])
    }
    case 7: return grey(Math.min(5, Math.floor(u * 6)) / 5) // 6-step grey scale
    case 8: // lower ID / clock box
      if (!inBox) return WHITE
      return lowerText && textHit(lowerText, dx, dy, cx, top + 2 * r * 0.85, textScale) ? WHITE : BLACK
    default: return u < 0.5 ? (u < 0.25 ? WHITE : BLACK) : (u > 0.62 && u < 0.88 ? [0.75, 0, 0] : [0.75, 0.75, 0]) // b/w step, red on yellow
  }
}

/**
 * Line-measurement card on a `w` × `h` raster (`dw` display pixels wide): 11-step grey staircase, multiburst at `mhz`
 * (six bursts) with a white/black flag and frequency labels, linear ramp, and a PLUGE (black, +2 %, +4 %, white).
 */
function measurementCard(x, dx, dy, { w, h, dw, pxPerUs, mhz }) {
  const band3 = Math.floor((dy / h) * 4)
  if (band3 === 0) return grey(Math.min(10, Math.floor((x / w) * 11)) / 10)
  if (band3 === 1) {
    const flag = w * 0.1
    if (x < flag) return x < flag / 2 ? WHITE : BLACK
    const index = Math.min(5, Math.floor(((x - flag) / (w - flag)) * 6))
    const labelY = (h / 4) * 1.86
    const centre = flag + ((index + 0.5) * (w - flag)) / 6
    if (textHit(`${mhz[index]}`, dx, dy, (centre * dw) / w, labelY, 2)) return grey(0.9)
    if (dy > (h / 4) * 1.78) return BLACK
    return grating(x, mhz[index], pxPerUs)
  }
  if (band3 === 2) return grey(x / (w - 1))
  // PLUGE on black: +2 % and +4 % bars (just visible on a well-set display), then a white patch.
  const u = x / w
  if (u > 0.3 && u < 0.36) return grey(0.02)
  if (u > 0.42 && u < 0.48) return grey(0.04)
  if (u > 0.62 && u < 0.8) return WHITE
  return BLACK
}

// --- Cards -----------------------------------------------------------------------------------
/** PAL cards: 720×576, `(x, dx, dy)` = raster x, display x (4:3), raster y. */
const cards = {
  /** EBU 100/0/75/0 colour bars: white 100%, then yellow, cyan, green, magenta, red, blue (75%), black. */
  'ebu-colour-bars'(x) {
    const bars = [WHITE, ...BARS_75, BLACK]
    return bars[Math.min(7, Math.floor((x / W) * 8))]
  },

  /** Philips PM5544-style circle pattern (PAL B/G), 4:3. */
  'philips-circle'(x, dx, dy) {
    return circlePattern(x, dx, dy)
  },

  /** Widescreen (PM5644-style) circle pattern, anamorphic 16:9: the 720 pixels are stretched to 16:9 by the
   *  receiver, so the pattern is drawn on a 1024-wide display frame (25 × 14 grid, corner circles). */
  'philips-circle-16x9-anamorphic'(x, _dx, dy) {
    return circlePattern(x, (x * DW_WIDE) / W, dy, { dw: DW_WIDE, cols: 25, corners: true, lowerText: '16:9' })
  },

  /** Widescreen circle pattern letterboxed in 4:3: 16:9 picture between black bars (72 lines each). */
  'philips-circle-16x9-letterbox'(x, dx, dy) {
    if (dy < LETTERBOX_BAR || dy >= H - LETTERBOX_BAR) return BLACK
    return circlePattern(x, dx, dy - LETTERBOX_BAR, { h: LETTERBOX_H, cols: 25, corners: true, lowerText: '16:9' })
  },

  /** Telefunken FuBK-style card: grey field with white grid, circle with colour bars, grey steps,
   *  centre cross, 1–5 MHz gratings and black/white halves. */
  'fubk-style'(x, dx, dy) {
    const cols = 15
    const rows = 11
    const cx = DW / 2
    const cy = H / 2
    const r = (H / rows) * 4.6
    if ((dx - cx) ** 2 + (dy - cy) ** 2 > r * r) return gridAt(dx, dy, cols, rows, grey(0.38))
    if (Math.abs(Math.hypot(dx - cx, dy - cy) - r) < 1.6) return WHITE
    const u = (dx - (cx - r)) / (2 * r)
    switch (band(dy, cy - r, 2 * r, 8)) {
      case 0: return [WHITE, ...BARS_75, BLACK][Math.min(7, Math.floor(u * 8))] // white yellow cyan green magenta red blue black
      case 1: case 2: return [WHITE, ...BARS_75, BLACK][Math.min(7, Math.floor(u * 8))]
      case 3: return grey(Math.min(4, Math.floor(u * 5)) / 4) // 5 grey steps
      case 4: {
        if (Math.abs(dx - cx) < 1.2 || Math.abs(dy - cy) < 1.2) return WHITE
        return textHit('PAL LAB', dx, dy, cx, cy + (H / rows) * 0.55, 2.4) ? WHITE : BLACK
      }
      case 5: {
        const mhz = [1, 2, 3, 4, 5]
        return grating(x, mhz[Math.min(4, Math.floor(u * 5))])
      }
      case 6: return u < 0.5 ? BLACK : WHITE
      default: return u < 0.5 ? WHITE : BLACK
    }
  },

  /** Line-measurement card: 11-step grey staircase, multiburst (0.5–4.8 MHz) with white/black flag,
   *  linear ramp, and a PLUGE (black, +2 %, +4 %, white) with frequency labels. */
  'grey-multiburst-pluge'(x, dx, dy) {
    return measurementCard(x, dx, dy, { w: W, h: H, dw: DW, pxPerUs: PX_PER_US, mhz: [0.5, 1, 2, 3, 4, 4.8] })
  },

  /** Convergence / geometry card: white crosshatch (16×12 squares) with centre dots on black,
   *  centre circle and cross, 90 % action-safe and 80 % title-safe frames. */
  'crosshatch'(x, dx, dy) {
    const cw = DW / 16
    const ch = H / 12
    const cx = DW / 2
    const cy = H / 2
    const onLine = Math.abs(dx - Math.round(dx / cw) * cw) < 1.2 || Math.abs(dy - Math.round(dy / ch) * ch) < 1.2
    const dotX = (Math.floor(dx / cw) + 0.5) * cw
    const dotY = (Math.floor(dy / ch) + 0.5) * ch
    const onDot = Math.hypot(dx - dotX, dy - dotY) < 2.2
    const ring = Math.abs(Math.hypot(dx - cx, dy - cy) - H * 0.4) < 1.4
    const safe = (f) => {
      const mx = (DW * (1 - f)) / 2
      const my = (H * (1 - f)) / 2
      const inside = dx >= mx && dx <= DW - mx && dy >= my && dy <= H - my
      return inside && (Math.abs(dx - mx) < 1 || Math.abs(dx - (DW - mx)) < 1 || Math.abs(dy - my) < 1 || Math.abs(dy - (H - my)) < 1)
    }
    if (onLine || onDot || ring) return WHITE
    if (safe(0.9)) return [0.75, 0.75, 0]
    if (safe(0.8)) return [0, 0.75, 0.75]
    return BLACK
  },
}

/** SMPTE EG 1 75 % colour bars, in R'G'B' (−I and +Q: their usual R'G'B' approximations). */
const SMPTE_BARS = [W75, [0.75, 0.75, 0], [0, 0.75, 0.75], [0, 0.75, 0], [0.75, 0, 0.75], [0.75, 0, 0], [0, 0, 0.75]]
const MINUS_I = [0, 33 / 255, 76 / 255]
const PLUS_Q = [50 / 255, 0, 106 / 255]

/** NTSC cards: 720×480, `(x, dx, dy)` as for PAL (display x over 640 pixels). */
const ntscCards = {
  /**
   * SMPTE colour bars (EG 1): seven 75 % bars (grey, yellow, cyan, green, magenta, red, blue) over two thirds of the
   * picture; then the reversed blue / magenta / cyan castellations (blue, black, magenta, black, cyan, black, grey) for
   * hue and saturation by eye; at the bottom −I, 100 % white, +Q, black and the PLUGE (−4 / 0 / +4 IRE about black).
   * R'G'B' cannot go below black, so the PLUGE's −4 IRE stripe is black here; its +4 IRE stripe is 4 / 92.5 of the
   * picture range above black (7.5 IRE set-up to 100 IRE white).
   */
  'smpte-colour-bars'(x, _dx, y) {
    const bar = (x / NTSC.w) * 7
    if (y < (NTSC.h * 2) / 3) return SMPTE_BARS[Math.min(6, Math.floor(bar))]
    if (y < (NTSC.h * 3) / 4) return [[0, 0, 0.75], BLACK, [0.75, 0, 0.75], BLACK, [0, 0.75, 0.75], BLACK, W75][Math.min(6, Math.floor(bar))]
    if (bar < 5) return [MINUS_I, WHITE, PLUS_Q, BLACK][Math.min(3, Math.floor(bar / 1.25))]
    if (bar < 6) return [BLACK, BLACK, grey(4 / 92.5)][Math.min(2, Math.floor((bar - 5) * 3))]
    return BLACK
  },

  /** Line-measurement card at the NTSC frequencies (multiburst 0.5–4.2 MHz, the subcarrier 3.58 MHz among them). */
  'ntsc-multiburst'(x, dx, dy) {
    return measurementCard(x, dx, dy, { ...NTSC, mhz: [0.5, 1.5, 2, 3, 3.58, 4.2] })
  },
}

// --- PNG encoding ----------------------------------------------------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (bytes) => {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
function png(rgb, w, h) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(w, 0)
  header.writeUInt32BE(h, 4)
  header.set([8, 2, 0, 0, 0], 8) // 8-bit RGB
  const raw = Buffer.alloc(h * (w * 3 + 1))
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// --- Render ----------------------------------------------------------------------------------
/** Each card supersampled (`SS` × `SS` points a pixel) on its raster `w` × `h`, `dw` display pixels wide. */
function render(name, shade, { w, h, dw }) {
  const rgb = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS
          const py = y + (sy + 0.5) / SS
          const [cr, cg, cb] = shade(px, (px * dw) / w, py)
          r += cr; g += cg; b += cb
        }
      }
      const n = SS * SS
      const i = (y * w + x) * 3
      rgb[i] = Math.round((r / n) * 255)
      rgb[i + 1] = Math.round((g / n) * 255)
      rgb[i + 2] = Math.round((b / n) * 255)
    }
  }
  writeFileSync(join(OUT, `${name}.png`), png(rgb, w, h))
  console.log('wrote', join('public/media/test-cards', `${name}.png`))
}

mkdirSync(OUT, { recursive: true })
for (const [name, shade] of Object.entries(cards)) render(name, shade, { w: W, h: H, dw: DW })
for (const [name, shade] of Object.entries(ntscCards)) render(name, shade, NTSC)
