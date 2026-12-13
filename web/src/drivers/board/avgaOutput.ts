import type { OutputCode, StageLevels } from './boardOutput'

/** Output code of the AVGA RGB stream (`OUTPUT.avgaRgb`); the low two code bits carry the two raw sync pin states. */
export const AVGA_RGB_CODE = 16

/** Whether an output code carries packed RGB and sync states for the AVGA monitor. */
export const isAvgaRgbOutput = (code: OutputCode) => (code & 0xf0) === AVGA_RGB_CODE

/** Rec. 601 luma weights of the AVGA composite view. */
const LUMA = { r: 0.299, g: 0.587, b: 0.114 } as const

/** AVGA's composite view (sync on PB2, code bit 1, low = sync tip; picture = luma of the packed RGB24 `level`). */
export const avgaCompositeVoltage = (code: OutputCode, level: number, levels: StageLevels) => {
  if ((code & 2) === 0) return levels.syncTip
  const rgb = level | 0
  const luma = (LUMA.r * ((rgb >>> 16) & 0xff) + LUMA.g * ((rgb >>> 8) & 0xff) + LUMA.b * (rgb & 0xff)) / 255
  return levels.black + luma * (levels.peakWhite - levels.black)
}
