import type { CompositeStandard } from '../composite/compositeStandard'

/**
 * PAL B/G (ITU-R BT.470 / BT.1700, 625 lines, 50 fields): every PAL number of the lab lives here.
 */
export const PAL: CompositeStandard = {
  name: 'PAL',
  lines: 625,
  frameRate: 25,
  lineUs: 64,
  /** 10 ticks per µs: a 10 MHz MCU clock runs one CPU cycle per tick; a 64 µs line = 640 ticks. */
  ticksPerUs: 10,
  /** BT.601 625-line raster; 64:45 pixel aspect for a 16:9 picture. */
  raster: { width: 720, height: 576, pixelAspect: [64, 45] },
  /** 1 V p-p, no setup: black = blanking. Burst ±150 mV around blanking (300 mV p-p). */
  levels: { syncTip: 0, blanking: 0.3, black: 0.3, peakWhite: 1, burstAmplitude: 0.15 },
  lineTiming: [
    ['front-porch', 1.5],
    ['sync-tip', 4.7],
    ['breezeway', 0.6],
    ['color-burst', 2.5],
    ['back-porch', 1.6],
    ['active-video', 52.6],
    ['right-blanking', 0.5],
  ],
  equalizingPulseUs: 2.35,
  broadPulseUs: 27.3,
  /** Pre- and post-equalizing pulses: 5 + 5 per field, around each field sync. */
  equalizingSequence: [[623.5, 625], [3.5, 5], [311, 313.5], [316, 318.5]],
  /** Broad pulses: lines 1, 2 + first half of 3 (field 1); second half of 313 + lines 314, 315 (field 2). */
  fieldSyncSequence: [[1, 3.5], [313.5, 315]],
  /**
   * Colour-burst blanking (Bruch blanking): 9 lines per field without burst. The window follows a 4-field cycle
   * (field 1: 623–6, 2: 310–318, 3: 622–5, 4: 311–319); a single 625-line frame models fields 1 and 2.
   */
  burstBlanking: [[623, 625], [1, 6], [310, 318]],
  vbiLines: [[6, 22]],
  /** Picture lines of field 1 and field 2: 288 each, interlaced into the 576 raster rows. */
  fields: [[23, 310], [336, 622]],
  colour: {
    /** 283.75 periods per line: 4.43361875 MHz (without the 25 Hz offset). */
    subcarrierPerLine: 283.75,
    alternatingV: true,
    /** Rec. 601 luma weights. */
    luma: { r: 0.299, g: 0.587, b: 0.114 },
    matrix: { rV: 1.14, gU: -0.395, gV: -0.581, bU: 2.032 },
  },
  /**
   * A real TV's sync separator and vertical integrator accept far more than the norm (home computers' and consoles'
   * 312 / 313-line progressive fields, regenerated or shortened pulses): line syncs 3.5–6.5 µs, equalizing
   * pulses 1.5–3.5 µs, any sync-level pulse of 20 µs or more as a broad pulse (the integrator), field syncs 310–315
   * lines apart; line syncs followed within 8 µs.
   */
  receiver: { lineSyncUs: [3.5, 6.5], equalizingUs: [1.5, 3.5], broadUs: [20, Infinity], fieldLines: [310, 315], captureUs: 8 },
  /**
   * The norm (strict PAL):
   * - line sync 4.7 ± 0.2 µs, front porch 1.5 ± 0.3 µs, line blanking 12 ± 0.3 µs;
   * - colour burst 10 ± 1 cycles, from 5.6 ± 0.1 µs after 0H;
   * - field sync: 5 equalizing pulses of 2.35 ± 0.1 µs, 5 broad pulses of 27.3 µs (serrations 4.7 ± 0.2 µs),
   *   5 equalizing pulses, one every half line;
   * - 625 lines, 2:1 interlaced: fields of 312.5 lines, the second field's sync half a line off the line syncs.
   * The compliance check (TV screen chip) covers the field structure, the sync pulse widths and the pulses per field
   * sync; not the porches, the line blanking or the burst.
   */
  norm: { lineSyncUs: 0.2, equalizingUs: 0.1, broadUs: 0.2, equalizingPulsesPerField: 5, broadPulsesPerField: 5 },
}
