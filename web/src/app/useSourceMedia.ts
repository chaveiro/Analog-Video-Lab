import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { round } from '../core/math'
import type { VideoStandardDriver } from '../drivers/video/videoDriver'
import { cancelConversion, convertToStandardMp4 } from '../source/media'
import { loadImagePixels } from '../source/sourceRaster'
import { attachVideoSource, isHlsUrl, isImageUrl, loadSourcePresets, localPathFileName, parseMediaUrl, type SourcePreset } from '../source/videoSource'
import { LINK_MODE, LINK_SOURCE } from './pageLink'
import { storeSource, storedSource } from './storage'

/** Mute / unmute the source player (a DOM element, outside React state). */
function setMuted(video: HTMLVideoElement, muted: boolean) {
  video.muted = muted
}

/**
 * The source media: the presets (public/config/sources.json), a link (video, HLS, still image) or a local file
 * (converted with FFmpeg WASM), the Source TV's player, and its frames sampled on the source standard's raster for the
 * boards, the screens and the scope (`postSource`, `sourcePixelsRef`). Also the source's sound (☰ Sound, the autoplay
 * fallback), and the state of the Select source menu (open, the source showing or failed).
 */
export function useSourceMedia({ setStatus, sourceDriver, sourceActive, sourcePixelsRef, postSource, uiFps, soundOn, setSoundOn, autoLoad }: {
  setStatus: (message: string) => void
  /** The source's standard: its raster is sampled (a still image is loaded again on another one). */
  sourceDriver: VideoStandardDriver
  /** The Source TV is loaded (shown, or the firmware takes the source): otherwise nothing is sampled. */
  sourceActive: boolean
  /** The latest source frame, kept for a new firmware worker. */
  sourcePixelsRef: { current: Uint8ClampedArray | null }
  /** Hands a new frame (null: none) to the firmware worker. */
  postSource: (pixels: Uint8ClampedArray | null) => void
  /** UI refresh rate: a video is sampled at most this often. */
  uiFps: number
  soundOn: boolean
  setSoundOn: (on: boolean) => void
  /** ☰ Auto-load source: show the link used last (else the first preset) when the page opens. */
  autoLoad: boolean
}) {
  const [sourceUrl, setSourceUrl] = useState('')
  const [sourceLabel, setSourceLabel] = useState('')
  /** Preset links for the link box (public/config/sources.json). */
  const [sourcePresets, setSourcePresets] = useState<SourcePreset[]>([])
  /** The Source TV's player: plays the source and is sampled for the firmware. */
  const [sourceVideo, setSourceVideo] = useState<HTMLVideoElement | null>(null)
  /** Latest source frame shown by the scope, readouts and output canvases (live while a video plays). */
  const [sourcePixels, setSourcePixels] = useState<Uint8ClampedArray | null>(null)
  const [conversionProgress, setConversionProgress] = useState(0)
  const [converting, setConverting] = useState(false)
  /** Synchronous guards: a second click arrives before React re-renders. */
  const convertingRef = useRef(false)
  const cancelledRef = useRef(false)
  /** The Source TV's Select source menu (presets, URL, File) is open over its picture. */
  const [menuOpen, setMenuOpen] = useState(false)
  /** The source a frame was read from (an image's pixels, or a video's first sampled frame): while it is the current
   *  source, the source plays. Until then the Select source button asks for attention, and the menu stays open. */
  const [liveUrl, setLiveUrl] = useState<string | null>(null)
  const sourceLive = sourceUrl !== '' && liveUrl === sourceUrl
  /** The source that failed to load (bad link, unreadable pixels, media or HLS error; '' = a file whose conversion
   *  failed): while it is the current source and nothing shows, the Select source button has a red border. */
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const sourceFailed = failedUrl === sourceUrl && !sourceLive
  /** The source player was muted by the autoplay fallback (not by the user). */
  const autoMutedRef = useRef(false)
  const soundRef = useRef(soundOn)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)
  // The latest values for the sampling loop and the callbacks (they outlive a render).
  const sourceDriverRef = useRef(sourceDriver)
  const uiFpsRef = useRef(uiFps)
  const postSourceRef = useRef(postSource)
  useEffect(() => {
    sourceDriverRef.current = sourceDriver
    uiFpsRef.current = uiFps
    postSourceRef.current = postSource
  })
  /** A still image source is loaded again on another source raster (a video is sampled on the current one). */
  const stillDriver = isImageUrl(sourceUrl) ? sourceDriver : null

  /** Convert a local video file to the source standard's MP4, then play it. */
  const openFile = async (file: File) => {
    if (convertingRef.current) return
    convertingRef.current = true
    cancelledRef.current = false
    setConverting(true)
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    const format = `${sourceDriver.rasterWidth}×${sourceDriver.rasterHeight}`
    setStatus(`Converting ${file.name} to ${sourceDriver.name} ${format}/${round(sourceDriver.frameRate, 2)}p…`)
    setConversionProgress(0)
    try {
      const mp4 = await convertToStandardMp4(file, sourceDriver, setConversionProgress)
      setSourceUrl(URL.createObjectURL(mp4))
      setSourceLabel(`MP4 · ${format} · ${round(sourceDriver.frameRate, 2)} fps`)
      setStatus(`Media converted to ${sourceDriver.name} ${format} MP4`)
    } catch (error) {
      setSourceUrl('')
      setSourceLabel('')
      setConversionProgress(0)
      // A cancelled conversion is no failure.
      setFailedUrl(cancelledRef.current ? null : '')
      setStatus(cancelledRef.current
        ? `Conversion of ${file.name} cancelled`
        : error instanceof Error ? error.message : `Media conversion failed: ${String(error)}`)
    } finally {
      convertingRef.current = false
      setConverting(false)
    }
  }
  /** Stop the file conversion running. */
  const cancelOpenFile = () => {
    cancelledRef.current = true
    cancelConversion()
  }

  /** Show a still image, or play a remote video or HLS (.m3u8) link directly; frames are scaled to the raster when
   *  sampled. Returns whether a source was loaded. */
  const openLink = (text: string, presets: SourcePreset[] = sourcePresets): boolean => {
    // Typed local paths cannot be read by a page: open the file picker so the user selects that file.
    const localName = localPathFileName(text)
    if (localName !== null) {
      setStatus(`Browsers cannot open typed paths — select ${localName || 'the file'} in the dialog, or drop it on the toolbar`)
      fileInputRef.current?.click()
      return false
    }
    const url = parseMediaUrl(text)
    if (!url) {
      setStatus('Enter an http(s) video, .m3u8 or image link, or a local file path')
      return false
    }
    // The source already showing: nothing to reload (the effect below would not run again to close the menu).
    if (url.href === sourceUrl) {
      if (sourceLive) setMenuOpen(false)
      return true
    }
    if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl)
    setSourceUrl(url.href)
    storeSource(url.href)
    const preset = presets.find((entry) => entry.url === url.href)
    const image = isImageUrl(url.href)
    const kind = image ? 'Still image' : isHlsUrl(url.href) ? 'HLS stream' : 'Video link'
    // Two lines (preset, then kind / host; the Source TV adds the standard's format), plain text shown with
    // `white-space: pre-line`.
    setSourceLabel(`${preset ? `${preset.group} · ${preset.label}` : ''}\n${kind}: ${url.hostname}`)
    setStatus(`${image ? 'Showing' : 'Playing'} ${preset?.label ?? url.hostname}`)
    return true
  }

  /** Preset dropdown: put the link in the link box and load it. */
  const pickPreset = (url: string, presets?: SourcePreset[]) => {
    if (linkInputRef.current) linkInputRef.current.value = url
    openLink(url, presets)
  }
  // Stable callback for the memoized dropdown; it calls the latest `pickPreset` (the menu closes once it shows).
  const pickPresetRef = useRef(pickPreset)
  useEffect(() => { pickPresetRef.current = pickPreset })
  const selectPreset = useCallback((url: string) => pickPresetRef.current(url), [])
  /** Entry being shown, selected in the dropdown ('' for a typed link, a file or no source). */
  const selectedPresetUrl = useMemo(
    () => sourcePresets.some((preset) => preset.url === sourceUrl) ? sourceUrl : '',
    [sourcePresets, sourceUrl],
  )
  /** Default source, loaded as if picked in the dropdown unless a source was already chosen: a page link's `source`
   *  (a link without one loads none: its Source TV says NO SOURCE until one is picked), else, with ☰ Auto-load source
   *  on, the link loaded last in this browser or the first config entry. */
  const loadDefaultSource = (presets: SourcePreset[]) => {
    const url = LINK_MODE ? LINK_SOURCE : autoLoad ? storedSource() ?? presets[0]?.url : null
    if (url && !sourceUrl && !convertingRef.current) pickPreset(url, presets)
  }
  const loadDefaultSourceRef = useRef(loadDefaultSource)
  useEffect(() => { loadDefaultSourceRef.current = loadDefaultSource })

  // Preset links from the config; then the default source (the last link used, or the first preset).
  useEffect(() => {
    let cancelled = false
    loadSourcePresets().then((presets) => {
      if (cancelled) return
      setSourcePresets(presets)
      loadDefaultSourceRef.current(presets)
    })
    return () => { cancelled = true }
  }, [])

  // Sampling: the image's pixels once, a video's frames at its frame rate (capped by the UI refresh rate).
  useEffect(() => {
    let cancelled = false
    let lastSample = 0

    // A new source starts from no frame, as when the page opens (the default grey picture): until its first frame
    // arrives, the screens, the scope and the firmware do not keep the previous source's last frame.
    if (sourcePixelsRef.current) {
      sourcePixelsRef.current = null
      setSourcePixels(null)
      postSourceRef.current(null)
    }
    /** The new source shows: the Select source menu closes (a failed one keeps it open). */
    const live = () => {
      setLiveUrl(sourceUrl)
      setMenuOpen(false)
    }
    /** The new source failed: the Select source button turns red (until a source shows). */
    const failed = (message: string) => {
      setFailedUrl(sourceUrl)
      setStatus(message)
    }

    // No source yet, or the Source TV unloaded (hidden and not needed): nothing to sample.
    if (!sourceUrl || !sourceActive) return

    // Still frame: an image link (e.g. a test card), loaded again on another source standard's raster.
    if (stillDriver) {
      loadImagePixels(sourceUrl, stillDriver).then((pixels) => {
        if (cancelled) return
        if (!pixels) failed('Cannot read the image pixels: load error, or the link does not allow cross-origin (CORS) access')
        setSourcePixels(pixels)
        if (pixels) {
          sourcePixelsRef.current = pixels.slice()
          postSourceRef.current(pixels)
          live()
        }
      })
      return () => { cancelled = true }
    }

    const video = sourceVideo
    if (!video) return () => { cancelled = true }
    const detach = attachVideoSource(video, sourceUrl, failed)
    // A media error (bad link, unsupported format), also after it showed: nothing plays any more.
    const lost = () => {
      setLiveUrl(null)
      setFailedUrl(sourceUrl)
    }
    video.addEventListener('error', lost)
    const sampleCanvas = document.createElement('canvas')
    const context = sampleCanvas.getContext('2d', { willReadFrequently: true })

    let lastFrameTime = -1
    /** The source standard's raster changed: sample again at once, also a paused video. */
    let rasterChanged = false
    const sample = (now: number) => {
      if (cancelled) return
      // The source standard's raster (the Source TV's encoder choice changes it while the video plays on).
      const { rasterWidth: width, rasterHeight: height, frameRate } = sourceDriverRef.current
      if (sampleCanvas.width !== width || sampleCanvas.height !== height) {
        sampleCanvas.width = width
        sampleCanvas.height = height
        rasterChanged = true
      }
      // Sample new video frames at the frame rate, capped by the UI refresh rate.
      const interval = 1000 / Math.min(frameRate, uiFpsRef.current)
      if ((rasterChanged || (now - lastSample >= interval && video.currentTime !== lastFrameTime)) && context && video.readyState >= 2) {
        rasterChanged = false
        try {
          context.drawImage(video, 0, 0, width, height)
          const pixels = context.getImageData(0, 0, width, height).data
          sourcePixelsRef.current = pixels
          setSourcePixels(pixels)
          postSourceRef.current(pixels)
          if (lastFrameTime < 0) live()
        } catch {
          failed('Cannot read video pixels: the link does not allow cross-origin (CORS) access')
          return
        }
        lastFrameTime = video.currentTime
        lastSample = now
      }
      requestAnimationFrame(sample)
    }

    // A new source follows the Sound setting (picking it is a click, so sound is usually allowed).
    setMuted(video, !soundRef.current)
    autoMutedRef.current = false
    video.play().catch((error: unknown) => {
      // Autoplay with sound is blocked until the user has interacted with the page: play muted so the
      // firmware still gets frames; the first click or key press on the page unmutes it.
      if (cancelled || !(error instanceof DOMException && error.name === 'NotAllowedError') || video.muted) return
      video.muted = true
      autoMutedRef.current = true
      video.play().then(() => setStatus('Playing muted until you click the page (browser autoplay rule)')).catch(() => undefined)
    })
    requestAnimationFrame(sample)
    return () => {
      cancelled = true
      video.removeEventListener('error', lost)
      video.pause()
      detach()
    }
  }, [sourceUrl, sourceVideo, stillDriver, setStatus, sourceActive, sourcePixelsRef])

  // The first click or key press after the autoplay fallback muted the source turns the sound on; the
  // player's own mute button switches the Sound setting.
  useEffect(() => {
    const video = sourceVideo
    if (!video) return
    const unmute = () => {
      if (!autoMutedRef.current) return
      autoMutedRef.current = false
      video.muted = false
    }
    const follow = () => { if (!autoMutedRef.current) setSoundOn(!video.muted) }
    document.addEventListener('pointerdown', unmute, true)
    document.addEventListener('keydown', unmute, true)
    video.addEventListener('volumechange', follow)
    return () => {
      document.removeEventListener('pointerdown', unmute, true)
      document.removeEventListener('keydown', unmute, true)
      video.removeEventListener('volumechange', follow)
    }
  }, [sourceVideo, setSoundOn])

  // Sound setting: apply it to the player.
  useEffect(() => {
    soundRef.current = soundOn
    if (!sourceVideo) return
    autoMutedRef.current = false
    setMuted(sourceVideo, !soundOn)
  }, [soundOn, sourceVideo])

  return {
    sourceUrl, sourceLabel, sourcePresets, selectedPresetUrl, selectPreset, sourceVideo, setSourceVideo, sourcePixels,
    sourceLive, sourceFailed, menuOpen, setMenuOpen, converting, conversionProgress, isConverting: () => convertingRef.current,
    openFile, cancelOpenFile, openLink, fileInputRef, linkInputRef,
  }
}

export type SourceMedia = ReturnType<typeof useSourceMedia>
