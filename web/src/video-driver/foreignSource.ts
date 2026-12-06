import type { CompositeVideoDriver, ForeignSource } from './videoDriver'

/**
 * A source made by another standard's encoder (the Source TV's standard is chosen on its own): the boards, their TV
 * screens and the scope of the lab's standard get that signal as it is, supported or not. Each sample of the lab
 * standard's frame (its 4 fsc grid) takes the other encoder's sample at the same time from the frame start, the
 * other frame repeating at its own rate; a lab frame therefore starts the other frame anew.
 */

/** `from`'s encoder seen by `to`'s boards, scope and screens. */
export const foreignSource = (from: CompositeVideoDriver, to: CompositeVideoDriver): ForeignSource => ({
  from: from.composite,
  ratio: (from.composite.samplesPerFrame * from.frameRate) / (to.composite.samplesPerFrame * to.frameRate),
})

/** Sample of the foreign frame at sample `index` of the lab standard's frame. */
export const foreignIndex = (source: ForeignSource, index: number) => Math.floor(index * source.ratio) % source.from.samplesPerFrame

/** A foreign encoded frame as one frame of the lab standard (`samples` long): what its boards and screens take. */
export function resampleForeign(frame: Float32Array, source: ForeignSource, samples: number): Float32Array {
  const out = new Float32Array(samples)
  for (let index = 0; index < samples; index++) out[index] = frame[foreignIndex(source, index)]
  return out
}

/** The encoded frame `frame` of standard `from` as standard `to` takes it: as is for the same one, else resampled;
 *  null when either has no composite signal. */
export function encodedFrameFor(frame: Float32Array, from: CompositeVideoDriver | undefined, to: CompositeVideoDriver | undefined): Float32Array | null {
  if (!from || !to) return null
  return from === to ? frame : resampleForeign(frame, foreignSource(from, to), to.composite.samplesPerFrame)
}
