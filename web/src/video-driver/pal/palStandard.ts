import type { CompositeStandard } from '../composite/compositeStandard'

/** Table 1, item 8: E'Y = 0.299 E'R + 0.587 E'G + 0.114 E'B. */
const LUMA = { r: 0.299, g: 0.587, b: 0.114 }
/** Table 1, item 9: E'U = 0.493 (E'B − E'Y), E'V = 0.877 (E'R − E'Y). */
const DIFFERENCE = { u: 0.493, v: 0.877 }

/**
 * 625 PAL as ITU-R BT.1700 Part B defines it (docs/BT.1700 PAL Specification.pdf: Table 1 basic characteristics,
 * Table 2 line sync, Fig. 1, Table 3 field sync, Figs. 3–5, Fig. 8 burst blanking): every PAL number of the lab lives
 * here. Where the lab departs from it, the comment says so.
 */
export const PAL: CompositeStandard = {
  name: 'PAL',
  /** Table 1, item 1: 625 lines a frame; item 3: 2fH / 625 = 50 fields a second. */
  lines: 625,
  frameRate: 25,
  /** Table 2, H: 1 / fH, nominally 64 µs (Table 1, item 2: fH = 15 625 Hz). */
  lineUs: 64,
  /** 10 ticks per µs: a 10 MHz MCU clock runs one CPU cycle per tick; a 64 µs line = 640 ticks. */
  ticksPerUs: 10,
  /** Table 1, item 1a: 576 active lines (the BT.601 625-line raster), shown over the active line (`b` to the next
   *  line's front porch); 64:45 pixel aspect for a 16:9 picture. */
  raster: { width: 720, height: 576, pixelAspect: [64, 45] },
  /**
   * Table 2, levels 1–7 (from blanking): blanking 0 mV, white 700 mV, sync −300 mV, no set-up (black = blanking),
   * burst 300 ± 30 mV peak to peak; here from the sync tip: 1 V p-p, burst ±150 mV around blanking.
   */
  levels: { syncTip: 0, blanking: 0.3, black: 0.3, peakWhite: 1, burstAmplitude: 0.15 },
  /**
   * Line timing, Table 2 and Fig. 1 (0H = the half-amplitude point of the sync's leading edge), each zone's duration
   * and its tolerance:
   * - c, front porch (to 0H) 1.2 (+0.32 / −0) µs: 1.5 here, inside its tolerance, so that c + b = a = 12 µs;
   * - d, line sync 4.7 ± 0.2 µs;
   * - breezeway g − d = 0.9 µs (g, 0H to the burst: 5.6 ± 0.1 µs);
   * - h, burst 2.25 ± 0.23 µs (10 ± 1 cycles);
   * - back porch after the burst b − g − h = 2.65 µs (b, 0H to the end of line blanking: 10.5 µs);
   * - active line 64 − a = 52 µs (a, line blanking: 12 (+0 / −0.3) µs, so 52–52.3 µs).
   * e, f: edges of the blanking 300 ± 100 ns, of the sync 200 ± 100 ns (10–90 %): not modelled, the lab's edges are
   * instant. The line starts at the front porch (0H = 1.5 µs); the active line runs to the next line's front porch.
   */
  lineTiming: [
    { zone: 'front-porch', us: 1.5, tolerance: [1.2, 1.52] },
    { zone: 'sync-tip', us: 4.7, tolerance: [4.5, 4.9] },
    { zone: 'breezeway', us: 0.9 },
    { zone: 'color-burst', us: 2.25, tolerance: [2.02, 2.48] },
    { zone: 'back-porch', us: 2.65 },
    { zone: 'active-video', us: 52, tolerance: [52, 52.3] },
  ],
  /** Table 3, p: equalizing pulse 2.35 ± 0.1 µs; q: field-synchronizing (broad) pulse 27.3 ± 0.1 µs, so the
   *  serration between two is r = 32 − 27.3 = 4.7 µs (r: 4.7 ± 0.1 µs). */
  equalizingPulse: { us: 2.35, tolerance: [2.25, 2.45] },
  broadPulse: { us: 27.3, tolerance: [27.2, 27.4] },
  /** Table 3, l and n (Figs. 3, 4): 2.5 H of equalizing pulses (5, one every half line) before and after each field
   *  sync. */
  equalizingSequence: [[623.5, 625], [3.5, 5], [311, 313.5], [316, 318.5]],
  /** Table 3, m: 2.5 H of broad pulses: lines 1, 2 + first half of 3 (first field, 0V on a line sync); second half of
   *  313 + lines 314, 315 (second field, 0V half a line off). */
  fieldSyncSequence: [[1, 3.5], [313.5, 315]],
  /**
   * Fig. 8 burst blanking (Bruch blanking): 9 lines of the field-blanking interval without burst, over the 4-field
   * cycle I: 623–006, II: 310–318, III: 622–005, IV: 311–319 (inclusive); the lab's single 625-line frame models
   * fields I and II.
   */
  burstBlanking: [[623, 625], [1, 6], [310, 318]],
  /** Lines of the field-blanking interval (Table 3, j: 25 H + a) after the field sync: VBI data (teletext and the
   *  like) in the lab. */
  vbiLines: [[6, 22]],
  /** Picture lines of field 1 and field 2: 288 each (Table 1, item 1a: 576), interlaced into the raster rows. */
  fields: [[23, 310], [336, 622]],
  colour: {
    /** Table 1, item 6: fsc = (1135 / 4 + 1 / 625) fH = 4 433 618.75 Hz. The lab drops the 1 / 625 (the 25 Hz offset):
     *  283.75 periods per line, 4 433 593.75 Hz, so a line is exactly 1135 samples at 4 fsc. */
    subcarrierPerLine: 283.75,
    /** Table 1, items 10d, 10f: the V component and the burst (±135° to U) change sign line by line. */
    alternatingV: true,
    luma: LUMA,
    differenceWeights: DIFFERENCE,
    /** Item 9 solved for R', G', B'. */
    matrix: {
      rV: 1 / DIFFERENCE.v,
      gU: -LUMA.b / (DIFFERENCE.u * LUMA.g),
      gV: -LUMA.r / (DIFFERENCE.v * LUMA.g),
      bU: 1 / DIFFERENCE.u,
    },
    /** Table 1, item 10e: the burst at 135° to the U axis, its V part changing sign line by line (item 10f: on even
     *  lines − in fields I and II, so +V on odd lines). */
    burstPhaseDeg: 135,
  },
  /**
   * The lab's studio encoder. Luma: Table 1, item 4 sets no bandwidth for studio use (5 MHz B / G, 6 MHz D / K on air):
   * flat to 6 MHz here, about what the 720-pixel raster carries (13.85 MHz over the active line). Colour difference
   * signals: item 10c, attenuation < 3 dB at 1.3 MHz and > 20 dB at 4 MHz.
   */
  encoder: { lumaMHz: 6, chromaMHz: 1.3 },
  /**
   * A real TV's sync separator and vertical integrator accept far more than the tolerances above (home computers' and
   * consoles' 312 / 313-line progressive fields, regenerated or shortened pulses): line syncs 3.5–6.5 µs, equalizing
   * pulses 1.5–3.5 µs, any sync-level pulse of 20 µs or more as a broad pulse (the integrator), field syncs 310–315
   * lines apart; line syncs followed within 8 µs. The compliance check (the TV screen's warning sign) reports the field
   * structure (625 lines 2:1 interlaced: fields 312.5 lines apart, the second field's sync half a line off the line
   * syncs), the sync, equalizing and broad pulse widths outside their tolerance, the pulses per field sync the
   * sequences make (5 + 5 + 5), and the line zones with a tolerance measured on picture lines (front porch, burst,
   * active line).
   */
  receiver: { lineSyncUs: [3.5, 6.5], equalizingUs: [1.5, 3.5], broadUs: [20, Infinity], fieldLines: [310, 315], captureUs: 8 },
}
