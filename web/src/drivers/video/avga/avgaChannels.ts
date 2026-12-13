import { isAvgaRgbOutput } from '../../board/avgaOutput'
import { OUTPUT, type StageLevels } from '../../board/boardOutput'
import type { OutputChain, OutputTimeline } from '../../board/outputTimeline'

/** The AVGA board's own channels, for the scope: each is plotted as a DC-level generator on the composite scale. */
export const AVGA_CHANNELS = [
  { id: 'red', label: 'R', color: '#ff6b6b' },
  { id: 'green', label: 'G', color: '#6bff8a' },
  { id: 'blue', label: 'B', color: '#6b9bff' },
  { id: 'sync', label: 'Sync PB2', color: '#f2d45c' },
  { id: 'vsync', label: 'VSync PB1', color: '#d58cff' },
] as const
export type AvgaChannel = (typeof AVGA_CHANNELS)[number]['id']

/** Volts of `channel` for one AVGA output: a colour on the picture scale (black .. peak white), a sync pin high at
 *  black and low at the sync tip. */
function channelVoltage(channel: AvgaChannel, code: number, packed: number, levels: StageLevels): number {
  const rgb = packed | 0
  const colors = { red: (rgb >>> 16) & 0xff, green: (rgb >>> 8) & 0xff, blue: rgb & 0xff }
  if (channel === 'sync') return code & 2 ? levels.black : levels.syncTip
  if (channel === 'vsync') return code & 1 ? levels.black : levels.syncTip
  return levels.black + (colors[channel] / 255) * (levels.peakWhite - levels.black)
}

/** `timeline` (AVGA RGB) as the DC levels of one channel; null for a timeline of another board. */
export function avgaChannelTimeline(timeline: OutputTimeline, channel: AvgaChannel, levels: StageLevels): OutputTimeline | null {
  if (!timeline.codes.some(isAvgaRgbOutput)) return null
  return {
    ...timeline,
    codes: new Uint8Array(timeline.codes.length).fill(OUTPUT.levelDac),
    levels: Float32Array.from(timeline.codes, (code, index) => channelVoltage(channel, code, timeline.levels[index], levels)),
    pair: undefined,
    wave: undefined,
    generator: true,
  }
}

/** A chain whose last stage is AVGA's, as one channel's chain; null when it is not. */
export const avgaChannelChain = (chain: OutputChain, channel: AvgaChannel, levels: StageLevels): OutputChain | null => {
  const last = chain[chain.length - 1]
  const timeline = last && avgaChannelTimeline(last, channel, levels)
  return timeline ? [timeline] : null
}
