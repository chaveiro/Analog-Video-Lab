import { FFmpeg } from '@ffmpeg/ffmpeg'
import { fetchFile, toBlobURL } from '@ffmpeg/util'
import { canDecodeAac } from './videoSource'

let ffmpeg: FFmpeg | undefined

/** Target format of a conversion; every video driver provides these. */
export type ConversionTarget = {
  readonly rasterWidth: number
  readonly rasterHeight: number
  readonly frameRate: number
  readonly pixelAspect: readonly [number, number]
}

/** Convert any media file to an MP4 at the driver raster size, pixel aspect and frame rate. */
export function convertToStandardMp4(file: File, target: ConversionTarget, onProgress: (n: number) => void): Promise<Blob> {
  // One FFmpeg instance: run conversions one at a time.
  const run = conversionQueue.then(() => convert(file, target, onProgress))
  conversionQueue = run.catch(() => undefined)
  return run
}

let conversionQueue: Promise<unknown> = Promise.resolve()
let conversionId = 0

/** Abort the running conversion: the FFmpeg worker is terminated and reloaded by the next conversion. */
export function cancelConversion(): void {
  ffmpeg?.terminate()
  ffmpeg = undefined
}

/** Message of anything FFmpeg may reject with (Error, FS errno object, string). */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) return String(error.message)
  return String(error)
}

async function convert(file: File, target: ConversionTarget, onProgress: (n: number) => void): Promise<Blob> {
  ffmpeg ??= new FFmpeg()
  const instance = ffmpeg
  const log: string[] = []
  const progressListener = ({ progress }: { progress: number }) => onProgress(Math.max(0, Math.min(1, progress)))
  const logListener = ({ message }: { message: string }) => {
    log.push(message)
    if (log.length > 20) log.shift()
  }
  instance.on('progress', progressListener)
  instance.on('log', logListener)

  const id = ++conversionId
  const input = `input-${id}-` + file.name.replace(/[^a-z0-9_.-]/gi, '_')
  const output = `output-${id}.mp4`
  const { rasterWidth: w, rasterHeight: h, frameRate, pixelAspect: [parW, parH] } = target
  try {
    if (!instance.loaded) {
      // Blob URLs: Vite refuses module imports of files inside public/ (the worker imports the core).
      await instance.load({
        coreURL: await toBlobURL('ffmpeg/ffmpeg-core.js', 'text/javascript'),
        wasmURL: await toBlobURL('ffmpeg/ffmpeg-core.wasm', 'application/wasm'),
      })
    }
    await instance.writeFile(input, await fetchFile(file))
    // Audio is kept (AAC) where the browser can decode it. No +faststart: it rewrites the whole output a
    // second time in wasm memory (large camera clips ran out of memory at ~99%).
    const code = await instance.exec([
      '-i', input,
      '-vf', `scale=${w}:${h}:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=${parW}/${parH},fps=${frameRate}`,
      '-r', String(frameRate), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18',
      '-pix_fmt', 'yuv420p', ...(canDecodeAac() ? ['-c:a', 'aac', '-b:a', '160k'] : ['-an']), output,
    ])
    if (code !== 0) throw new Error(`exit code ${code}`)
    const data = await instance.readFile(output)
    if (typeof data === 'string') throw new Error('unexpected text output')
    return new Blob([new Uint8Array(data)], { type: 'video/mp4' })
  } catch (error) {
    const detail = log.filter((line) => /error|invalid|failed|no such|not found|abort|memory/i.test(line)).pop()
    throw new Error(`FFmpeg conversion of ${file.name} failed: ${errorText(error)}${detail ? ` — ${detail.trim()}` : ''}`, { cause: error })
  } finally {
    instance.off('progress', progressListener)
    instance.off('log', logListener)
    await instance.deleteFile(input).catch(() => undefined)
    await instance.deleteFile(output).catch(() => undefined)
  }
}
