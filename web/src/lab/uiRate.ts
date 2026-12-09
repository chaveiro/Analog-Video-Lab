import type { VideoStandardDriver } from '../drivers/video/videoDriver'

/** UI refresh rate: the standard's field or frame rate (PAL 50 / 25, NTSC 59.94 / 29.97), or a fixed rate. */
export type UiRate = 'field' | 'frame' | 15 | 10 | 5 | 1
export const UI_RATES: readonly UiRate[] = ['field', 'frame', 15, 10, 5, 1]
export const DEFAULT_UI_RATE: UiRate = 'frame'

/** Frames a second of `rate` on `driver`'s standard. */
export const uiRateFps = (rate: UiRate, driver: VideoStandardDriver): number =>
  rate === 'field' ? driver.frameRate * 2 : rate === 'frame' ? driver.frameRate : rate

/** The rate a page link's `fps=<n>` asks for: a fixed rate, else field rate (≥ 45: 50, 59.94, 60) or frame rate (≥ 20:
 *  25, 29.97, 30); null for none. */
export function uiRateOf(fps: number | null): UiRate | null {
  if (fps === null) return null
  const fixed = UI_RATES.find((rate) => rate === fps)
  return fixed ?? (fps >= 45 ? 'field' : fps >= 20 ? 'frame' : null)
}
