import { isCompositeDriver, type CompositeVideoDriver, type ForeignSource, type SourceInput, type VideoStandardDriver } from './videoDriver'

/**
 * A source made by another standard's encoder (the Source TV's standard is chosen on its own), or a board of another
 * standard than the lab's in a chain: the boards, their TV screens and the scope get that signal as it is, supported or
 * not. Each sample of the lab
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

/** A source raster (RGBA, `width` × `height`) on another standard's raster (`to`), nearest pixel: what a board or a
 *  screen of that standard samples (the same picture); as is when the sizes match. */
export function rasterFor(pixels: Uint8ClampedArray, width: number, height: number, to: { rasterWidth: number; rasterHeight: number }): Uint8ClampedArray {
  const { rasterWidth, rasterHeight } = to
  if (width === rasterWidth && height === rasterHeight) return pixels
  const out = new Uint8ClampedArray(rasterWidth * rasterHeight * 4)
  // Rows actually given (never past the array, whatever size it claims).
  const rows = Math.min(height, Math.floor(pixels.length / 4 / width))
  if (rows <= 0) return out
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, width * rows)
  const target = new Uint32Array(out.buffer)
  for (let y = 0; y < rasterHeight; y++) {
    const row = Math.min(rows - 1, Math.floor(((y + 0.5) * rows) / rasterHeight)) * width
    for (let x = 0; x < rasterWidth; x++) target[y * rasterWidth + x] = words[row + Math.min(width - 1, Math.floor(((x + 0.5) * width) / rasterWidth))]
  }
  return out
}

/** `source` (a raster on `from`'s raster, or an encoded frame of standard `from`) as a board or screen of standard `to`
 *  takes it: as is on the same standard, else on its raster or resampled onto its sample grid. */
export function sourceOn(source: SourceInput, from: VideoStandardDriver, to: VideoStandardDriver): SourceInput {
  if (from === to) return source
  if (source.encoded) {
    return { pixels: null, encoded: isCompositeDriver(from) && isCompositeDriver(to) ? encodedFrameFor(source.encoded, from, to) : null }
  }
  return { pixels: source.pixels && rasterFor(source.pixels, from.rasterWidth, from.rasterHeight, to), encoded: null }
}
