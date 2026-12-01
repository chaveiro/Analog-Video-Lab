import type { HlsConfig } from 'hls.js'

const TS_PACKET = 188
const TS_SYNC = 0x47
/** PMT stream types hls.js maps to an audio track (MPEG audio, AAC, private PES AC-3/EC-3, SAMPLE-AES). */
const TS_AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x06, 0x0f, 0x11, 0x81, 0x87, 0xc1, 0xc2, 0xcf])
/** Reserved stream type: ignored by the demuxer. */
const TS_IGNORED_STREAM_TYPE = 0x00

/**
 * Hide the audio streams of an MPEG-TS segment in place: their PMT entries get a reserved stream type,
 * so the demuxer creates a video-only track. Section lengths are unchanged; hls.js does not check the CRC.
 */
export function hideTsAudio(bytes: Uint8Array): void {
  let pmtPid = -1
  for (let packet = 0; packet + TS_PACKET <= bytes.length && bytes[packet] === TS_SYNC; packet += TS_PACKET) {
    const payloadStart = (bytes[packet + 1] & 0x40) !== 0
    const pid = ((bytes[packet + 1] & 0x1f) << 8) | bytes[packet + 2]
    const adaptation = (bytes[packet + 3] >> 4) & 0x03
    if (!payloadStart || (pid !== 0 && pid !== pmtPid) || adaptation === 0x02) continue
    let offset = packet + 4
    if (adaptation === 0x03) offset += bytes[offset] + 1
    offset += bytes[offset] + 1 // pointer field
    const sectionEnd = Math.min(packet + TS_PACKET, offset + 3 + (((bytes[offset + 1] & 0x0f) << 8) | bytes[offset + 2]) - 4)

    if (pid === 0) {
      // PAT: PMT PID of the first program.
      for (let entry = offset + 8; entry + 4 <= sectionEnd; entry += 4) {
        if (((bytes[entry] << 8) | bytes[entry + 1]) !== 0) {
          pmtPid = ((bytes[entry + 2] & 0x1f) << 8) | bytes[entry + 3]
          break
        }
      }
      continue
    }

    // PMT: elementary stream entries after the program info descriptors.
    let entry = offset + 12 + (((bytes[offset + 10] & 0x0f) << 8) | bytes[offset + 11])
    while (entry + 5 <= sectionEnd) {
      if (TS_AUDIO_STREAM_TYPES.has(bytes[entry])) bytes[entry] = TS_IGNORED_STREAM_TYPE
      entry += 5 + (((bytes[entry + 3] & 0x0f) << 8) | bytes[entry + 4])
    }
  }
}

/** Parse a user-entered media link; only http(s) is accepted. */
export function parseMediaUrl(text: string): URL | null {
  try {
    const url = new URL(text.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

export function isHlsUrl(url: string): boolean {
  return /\.m3u8($|[?#])/i.test(url)
}

/** Still-image link (e.g. a test card): shown as a static frame instead of being played. */
export function isImageUrl(url: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|svg)($|[?#])/i.test(url)
}

/** Config link: absolute, or relative to this site (e.g. `media/test-cards/pal-test-card.png`); http(s) only. */
function resolveConfigUrl(text: string): URL | null {
  try {
    const url = new URL(text.trim(), document.baseURI)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

/** Preset link offered by the source preset dropdown, listed under `group`; `url` is absolute. */
export type SourcePreset = { group: string; label: string; url: string }

/** The browser decodes AAC audio in MP4 / MSE (not in builds without proprietary codecs, e.g. VS Code's Electron). */
export function canDecodeAac(): boolean {
  const type = 'audio/mp4; codecs="mp4a.40.2"'
  const mse = globalThis.MediaSource ?? (globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource
  return mse?.isTypeSupported(type) ?? document.createElement('audio').canPlayType(type) !== ''
}

/** Group of the config `sources` in the preset dropdown. */
const CONFIG_SOURCES_GROUP = 'Sources'

/**
 * Runtime config (served from `public/`, editable without a rebuild):
 * `{ "sources": [{ "label", "url" }], "playlists": [{ "label", "url" }] }`.
 * `sources` are videos, HLS streams or still images (e.g. the test card); urls may be relative to this site.
 * `playlists` are M3U / M3U8 channel lists (e.g. IPTV playlists), fetched and read as they are.
 */
const SOURCE_PRESETS_URL = 'config/sources.json'

type ConfigLink = { label: string; url: string }

/** `{ label, url }` entries of a config list with an http(s) url (absolute or site-relative, stored absolute); others are skipped. */
function configLinks(list: unknown): ConfigLink[] {
  if (!Array.isArray(list)) return []
  return list.flatMap((entry: unknown) => {
    const { label, url } = (entry ?? {}) as Partial<Record<'label' | 'url', unknown>>
    const resolved = typeof url === 'string' ? resolveConfigUrl(url) : null
    if (!resolved) return []
    return [{ label: typeof label === 'string' && label.trim() ? label.trim() : resolved.href, url: resolved.href }]
  })
}

/** Entries of an M3U playlist: each `#EXTINF` name, its `group-title` (else `playlistLabel`) and the http(s) url that follows. */
function parseM3uPlaylist(text: string, playlistLabel: string): SourcePreset[] {
  const presets: SourcePreset[] = []
  let title = ''
  let group = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#EXTINF')) {
      title = line.slice(line.indexOf(',', line.lastIndexOf('"') + 1) + 1).trim()
      group = /group-title="([^"]*)"/.exec(line)?.[1]?.trim() ?? ''
    } else if (line && !line.startsWith('#')) {
      const url = parseMediaUrl(line)
      if (url) presets.push({ group: group || playlistLabel, label: title || line, url: url.href })
      title = ''
      group = ''
    }
  }
  return presets
}

/** Playlist entries, or none when the playlist cannot be fetched. */
async function loadPlaylist({ label, url }: ConfigLink): Promise<SourcePreset[]> {
  try {
    const response = await fetch(url)
    return response.ok ? parseM3uPlaylist(await response.text(), label) : []
  } catch {
    return []
  }
}

/**
 * Preset source links: the config `sources`, then the entries of each config playlist.
 * Invalid entries are skipped, duplicate urls kept once; a missing config or playlist gives none.
 */
export async function loadSourcePresets(): Promise<SourcePreset[]> {
  try {
    const response = await fetch(SOURCE_PRESETS_URL)
    if (!response.ok) return []
    const config = await response.json() as { sources?: unknown; playlists?: unknown }
    const playlists = await Promise.all(configLinks(config.playlists).map(loadPlaylist))
    const sources = configLinks(config.sources).map((link) => ({ group: CONFIG_SOURCES_GROUP, ...link }))
    const presets = [...sources, ...playlists.flat()]
    const byUrl = new Map<string, SourcePreset>()
    for (const preset of presets) if (!byUrl.has(preset.url)) byUrl.set(preset.url, preset)
    return [...byUrl.values()]
  } catch {
    return []
  }
}

/**
 * File name of a typed local path (`K:\dir\clip.mov`, `\\server\share\clip.mov`, `file:///…`, `/home/…`),
 * or null for anything else. Pages cannot read local paths; the user has to pick or drop the file.
 */
export function localPathFileName(text: string): string | null {
  const path = text.trim().replace(/^"(.*)"$/, '$1')
  if (!/^([a-z]:[\\/]|\\\\|file:|\/)/i.test(path)) return null
  const name = path.split(/[\\/]/).pop() ?? ''
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

/**
 * Point `video` at `url`: HLS playlists go through hls.js (Media Source Extensions, loaded on demand,
 * video only); native HLS is used only where MSE is missing (iOS Safari). Anything else is a plain `src`.
 * Remote media must allow CORS, otherwise canvas reads of its frames are blocked.
 * Returns a function that detaches and frees the source.
 */
export function attachVideoSource(video: HTMLVideoElement, url: string, onError?: (message: string) => void): () => void {
  let detached = false
  let destroyHls: (() => void) | null = null
  if (!url.startsWith('blob:')) video.crossOrigin = 'anonymous'

  // Chrome/Electron now report native HLS too, but their player stops when the audio cannot be decoded.
  const hasMse = 'MediaSource' in globalThis || 'ManagedMediaSource' in globalThis
  if (isHlsUrl(url) && (hasMse || !video.canPlayType('application/vnd.apple.mpegurl'))) {
    import('hls.js').then(({ default: Hls }) => {
      if (detached) return
      if (!Hls.isSupported()) {
        video.src = url // native HLS fallback
        return
      }
      // Streams play with audio. Some browsers (e.g. VS Code's Electron) claim AAC support but cannot
      // decode it, and the undecodable track stops the whole pipeline: after a fatal media error the
      // stream restarts video only, with a loader that hides the audio streams from the transport stream
      // program map.
      const BaseLoader = Hls.DefaultConfig.loader
      class VideoOnlyLoader extends BaseLoader {
        load(...[context, config, callbacks]: Parameters<InstanceType<typeof BaseLoader>['load']>) {
          super.load(context, config, {
            ...callbacks,
            onSuccess: (response, stats, loaderContext, networkDetails) => {
              if (response.data instanceof ArrayBuffer) hideTsAudio(new Uint8Array(response.data))
              callbacks.onSuccess(response, stats, loaderContext, networkDetails)
            },
          })
        }
      }
      const start = (withAudio: boolean) => {
        const hls = new Hls(withAudio ? {} : { fLoader: VideoOnlyLoader as unknown as NonNullable<HlsConfig['fLoader']> })
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return
          if (withAudio && data.type === Hls.ErrorTypes.MEDIA_ERROR && !detached) {
            hls.destroy()
            start(false)
            return
          }
          onError?.(`HLS ${data.type}: ${data.details}`)
        })
        hls.loadSource(url)
        hls.attachMedia(video)
        destroyHls = () => hls.destroy()
      }
      start(canDecodeAac())
    }).catch(() => onError?.('HLS player failed to load'))
  } else {
    video.src = url
  }

  return () => {
    detached = true
    destroyHls?.()
    video.removeAttribute('src')
    video.load()
  }
}
