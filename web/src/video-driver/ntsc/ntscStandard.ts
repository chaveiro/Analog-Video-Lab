import type { CompositeStandard } from '../composite/compositeStandard'

/** Luma (SMPTE 170M, as BT.601): E'Y = 0.299 E'R + 0.587 E'G + 0.114 E'B. */
const LUMA = { r: 0.299, g: 0.587, b: 0.114 }
/** Colour difference scaling (SMPTE 170M): E'U = 0.493 (E'B − E'Y), E'V = 0.877 (E'R − E'Y). NTSC transmits them as
 *  E'I / E'Q, the same signal turned 33°; see `colour`. */
const DIFFERENCE = { u: 0.493, v: 0.877 }

/** Levels: 140 IRE = 1 V p-p (sync tip −40 IRE, blanking 0, set-up / black 7.5, white 100 IRE). */
const IRE = 1 / 140
const BLANKING = 40 * IRE

/**
 * Horizontal frequency fH = 4.5 MHz / 286 (15 734.27 Hz); the subcarrier is 227.5 fH (3.579545 MHz), so a line is
 * exactly 910 samples at 4 fsc (14.318 MHz).
 */
const TICKS_PER_US = 315 / 22
const LINE_US = 910 / TICKS_PER_US
/** Line blanking 10.9 ± 0.2 µs: front porch 1.5 + 0H to the end of blanking 9.4. */
const LINE_BLANKING_US = 10.9

/**
 * 525-line NTSC (NTSC-M) as SMPTE 170M defines it, the 525-line counterpart of `pal/palStandard.ts`: every NTSC number
 * of the lab lives here. Lines are numbered from the first pre-equalizing pulse of field 1 (line 1), as in the
 * standard. Where the lab departs from it, the comment says so.
 */
export const NTSC: CompositeStandard = {
  name: 'NTSC',
  /** 525 lines a frame, 2:1 interlaced, 59.94 fields a second (30 / 1.001 frames). */
  lines: 525,
  frameRate: 30000 / 1001,
  /** H = 1 / fH ≈ 63.556 µs. */
  lineUs: LINE_US,
  /** The source time axis runs at 4 fsc (14.318 MHz): 910 ticks a line, one per sample of the encoder's grid. */
  ticksPerUs: TICKS_PER_US,
  /** 480 active lines (240 a field, the BT.601 525-line raster without its first and last half lines), shown over
   *  the active line as for PAL; 32:27 pixel aspect for a 16:9 picture (8:9 for 4:3). */
  raster: { width: 720, height: 480, pixelAspect: [32, 27] },
  /** Sync tip 0 V, blanking 0.286 V, black (7.5 IRE set-up) 0.339 V, white 1 V; burst 40 IRE p-p, ±0.143 V. */
  levels: { syncTip: 0, blanking: BLANKING, black: BLANKING + 7.5 * IRE, peakWhite: 1, burstAmplitude: 20 * IRE },
  /**
   * Line timing (0H = the half-amplitude point of the sync's leading edge) and tolerances:
   * - front porch 1.5 ± 0.1 µs;
   * - line sync 4.7 ± 0.1 µs;
   * - breezeway: the burst starts 19 cycles (5.3 µs) after 0H, 0.6 µs after the sync;
   * - burst 9 ± 1 cycles (2.51 µs: 2.23–2.79 µs);
   * - back porch to the end of line blanking (10.9 ± 0.2 µs from its start): 1.6 µs;
   * - active line H − 10.9 µs ≈ 52.66 µs (52.46–52.86 µs).
   */
  lineTiming: [
    { zone: 'front-porch', us: 1.5, tolerance: [1.4, 1.6] },
    { zone: 'sync-tip', us: 4.7, tolerance: [4.6, 4.8] },
    { zone: 'breezeway', us: 0.6 },
    { zone: 'color-burst', us: 9 * (4 / TICKS_PER_US), tolerance: [8 * (4 / TICKS_PER_US), 10 * (4 / TICKS_PER_US)] },
    { zone: 'back-porch', us: LINE_BLANKING_US - 1.5 - 4.7 - 0.6 - 9 * (4 / TICKS_PER_US) },
    { zone: 'active-video', us: LINE_US - LINE_BLANKING_US, tolerance: [LINE_US - LINE_BLANKING_US - 0.2, LINE_US - LINE_BLANKING_US + 0.2] },
  ],
  /** Equalizing pulses 2.3 ± 0.1 µs; vertical (broad) pulses H / 2 − the 4.7 ± 0.1 µs serration ≈ 27.08 µs. */
  equalizingPulse: { us: 2.3, tolerance: [2.2, 2.4] },
  broadPulse: { us: LINE_US / 2 - 4.7, tolerance: [LINE_US / 2 - 4.8, LINE_US / 2 - 4.6] },
  /** 3 H of equalizing pulses (6, one every half line) before and after each field sync: field 1 lines 1–3 and
   *  7–9, field 2 from the middle of line 263 (half a line off the line syncs). */
  equalizingSequence: [[1, 3], [7, 9], [263.5, 266.5], [269.5, 272.5]],
  /** 3 H of serrated vertical sync pulses: field 1 lines 4–6, field 2 from the middle of line 266. */
  fieldSyncSequence: [[4, 6], [266.5, 269.5]],
  /** No burst over the 9 lines of the equalizing and vertical sync intervals of each field. */
  burstBlanking: [[1, 9], [264, 272]],
  /** Lines of the vertical blanking interval after the field sync (closed captions on line 21 and the like). */
  vbiLines: [[10, 22], [273, 285]],
  /** Picture lines of field 1 and field 2: 240 each (480), interlaced into the raster rows. The 486-line BT.601
   *  raster would add lines 21, 22 and 263 (half) of field 1, 283 (half), 284, 285 of field 2. */
  fields: [[23, 262], [286, 525]],
  colour: {
    /** fsc = 455 / 2 fH: 227.5 periods a line, so the subcarrier turns half a period from one line to the next. */
    subcarrierPerLine: 227.5,
    /** No V switch and no delay line (that is PAL). */
    alternatingV: false,
    luma: LUMA,
    differenceWeights: DIFFERENCE,
    matrix: {
      rV: 1 / DIFFERENCE.v,
      gU: -LUMA.b / (DIFFERENCE.u * LUMA.g),
      gV: -LUMA.r / (DIFFERENCE.v * LUMA.g),
      bU: 1 / DIFFERENCE.u,
    },
    /**
     * The burst at 180° to the U axis (−(B − Y)). NTSC sends E'I (1.3 MHz) and E'Q (0.5 MHz), the colour difference
     * axes turned 33°; the lab's encoder and receivers stay on U / V with one bandwidth (1.3 MHz): the same hues,
     * Q's narrower bandwidth not modelled.
     */
    burstPhaseDeg: 180,
  },
  /** The lab's studio encoder: luma flat to 4.2 MHz (the NTSC-M channel), colour difference −3 dB at 1.3 MHz (I). */
  encoder: { lumaMHz: 4.2, chromaMHz: 1.3 },
  /**
   * A real TV's sync separator and vertical integrator, as for PAL: line syncs 3.5–6.5 µs, equalizing pulses
   * 1.5–3.5 µs, any sync-level pulse of 20 µs or more as a broad pulse, field syncs 260–265 lines apart (interlaced
   * 262.5, or the 262 / 263-line progressive fields of computers and consoles); line syncs followed within 8 µs.
   */
  receiver: { lineSyncUs: [3.5, 6.5], equalizingUs: [1.5, 3.5], broadUs: [20, Infinity], fieldLines: [260, 265], captureUs: 8 },
}
