import { useCallback, useEffect, useRef, useState } from 'react'
import { NO_AUDIO_DRIVER, audioDriverNamed } from '../audio-driver/audioDrivers'
import { AUDIO_CHAIN_PROCESSOR, type AudioChainMessage, type AudioChainOptions, type AudioStageState } from '../audio-driver/audioStage'
import workletUrl from '../audio-driver/audioWorklet.ts?worker&url'
import type { LabSnapshot } from '../avr-emulator/labRuntime'
import type { VideoStandardDriver } from '../video-driver/videoDriver'
import { SOURCE, type LabConfig, type LabProgram } from './labConfig'

/**
 * The lab's sound, following the video: the source player's audio goes into a Web Audio graph. Every TV screen
 * gets a chain node (audioWorklet.ts) that runs the source audio through each program on the screen's path
 * (source -> encoder -> decoder, as for the video), each with its audio driver on that board's recorded audio
 * controls. The Original and every TV screen have their own gain, so each can be muted on its own. The source
 * player's mute (☰ Sound) stays the master: it silences the graph's input. A board that makes its own sound (a
 * generator audio driver, e.g. the Phasor's DAC) needs no player: its chains run from silence.
 */

const handlesAudio = (program: LabProgram) => program.audioDriver !== NO_AUDIO_DRIVER
const makesSound = (program: LabProgram) => audioDriverNamed(program.audioDriver)?.generator === true
/** Default when the user has not chosen: the screen of the first program that makes its own sound, else the
 *  Original (as before); the other panels are muted. */
export const defaultAudible = (panel: string, lab?: LabConfig) => panel === (lab?.programs.find(makesSound)?.id ?? SOURCE)
/** A program on the path to `program`'s screen makes its own sound: its chain plays without a source player. */
export function makesSoundPath(lab: LabConfig | undefined, program: Pick<LabProgram, 'chain' | 'id'>): boolean {
  const byId = new Map(lab?.programs.map((each) => [each.id, each]))
  return [...program.chain, program.id].some((id) => { const each = byId.get(id); return each ? makesSound(each) : false })
}
const RAMP_S = 0.02

/** Panels with an audio button: the Original when the firmware handles audio, and each TV screen whose chain does. */
export function audioPanels(lab: LabConfig | undefined): Set<string> {
  const panels = new Set<string>()
  if (!lab?.programs.some(handlesAudio)) return panels
  panels.add(SOURCE)
  const byId = new Map(lab.programs.map((program) => [program.id, program]))
  for (const program of lab.programs) {
    if ([...program.chain, program.id].some((id) => { const each = byId.get(id); return each ? handlesAudio(each) : false })) panels.add(program.id)
  }
  return panels
}

export function useLabAudio({ video, lab, snapshot, driver, audible, sound, scopeAudio }: {
  /** The source player (the Original panel's `<video>`), null for a still image or no source. */
  video: HTMLVideoElement | null
  lab: LabConfig | undefined
  snapshot: LabSnapshot | null
  driver: VideoStandardDriver
  /** Panel (SOURCE or a program id) -> heard; missing = `defaultAudible`. */
  audible: Record<string, boolean>
  /** ☰ Sound (the player is not muted). */
  sound: boolean
  /** The scope shows the panels' audio: every chain keeps running for it. */
  scopeAudio: boolean
}) {
  const contextRef = useRef<AudioContext | null>(null)
  const moduleRef = useRef<Promise<void> | null>(null)
  /** A player can be routed into Web Audio only once: its source node is kept for its lifetime. */
  const sourcesRef = useRef(new WeakMap<HTMLVideoElement, MediaElementAudioSourceNode>())
  /** Per TV screen (program id): its chain node and the program ids of its stages. */
  const chainsRef = useRef(new Map<string, { node: AudioWorkletNode; stages: string[] }>())
  const gainsRef = useRef(new Map<string, GainNode>())
  /** Per panel: an analyser on its audio before the mute gain (the scope shows muted panels too). */
  const analysersRef = useRef(new Map<string, AnalyserNode>())
  const scopeBuffersRef = useRef(new Map<string, Float32Array<ArrayBuffer>>())
  /** Bumped when the graph is (re)built, so gains and controls are applied to the new nodes. */
  const [graph, setGraph] = useState(0)
  const firmwareAudio = lab?.programs.some(handlesAudio) ?? false
  const generatorAudio = lab?.programs.some(makesSound) ?? false
  /** The player goes into the graph: for the firmware's audio, or for the scope's Source audio (any firmware). Media
   *  that plays is readable there: remote links load with CORS (`attachVideoSource`), files are local. */
  const routePlayer = firmwareAudio || scopeAudio

  // Build the graph for the current player and firmware: the Original taps the player, each TV screen its own
  // chain node (every program on the screen's path, run in one worklet so the stages share one sample clock).
  useEffect(() => {
    // Without a player only a firmware that makes its own sound has anything to play.
    if (!video && !generatorAudio) return
    const sources = sourcesRef.current
    // Without firmware audio or the scope's, an unrouted player is left alone (it plays as it always did).
    if (video && !routePlayer && !sources.has(video)) return
    const context = contextRef.current ??= new AudioContext()
    let source: MediaElementAudioSourceNode | null = null
    if (video) {
      source = sources.get(video) ?? null
      if (!source) {
        source = context.createMediaElementSource(video)
        sources.set(video, source)
      }
    }
    const created: AudioNode[] = []
    const chains = chainsRef.current
    const gains = gainsRef.current
    const analysers = analysersRef.current
    // The analyser keeps at least one video frame of audio (40 ms in PAL).
    const frameSamples = Math.ceil((driver.frameCycles / driver.cyclesPerSecond) * context.sampleRate)
    const fftSize = Math.min(32768, 2 ** Math.ceil(Math.log2(Math.max(32, frameSamples))))
    const tap = (panel: string, node: AudioNode) => {
      const gain = context.createGain()
      gain.gain.value = 0
      node.connect(gain).connect(context.destination)
      const analyser = context.createAnalyser()
      analyser.fftSize = fftSize
      node.connect(analyser)
      gains.set(panel, gain)
      analysers.set(panel, analyser)
      created.push(gain, analyser)
    }
    if (source) tap(SOURCE, source)
    let cancelled = false
    if (lab && firmwareAudio) {
      moduleRef.current ??= context.audioWorklet.addModule(workletUrl)
      void moduleRef.current.then(() => {
        if (cancelled) return
        const byId = new Map(lab.programs.map((program) => [program.id, program]))
        for (const program of lab.programs) {
          const stages = [...program.chain, program.id]
          const options: AudioChainOptions = {
            stages: stages.map((id) => ({ id, driver: byId.get(id)?.audioDriver ?? NO_AUDIO_DRIVER })),
            cyclesPerSecond: driver.cyclesPerSecond,
            frameCycles: driver.frameCycles,
          }
          const node = new AudioWorkletNode(context, AUDIO_CHAIN_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: options })
          source?.connect(node)
          created.push(node)
          chains.set(program.id, { node, stages })
          tap(program.id, node)
        }
        setGraph((count) => count + 1)
      }).catch((error: unknown) => console.error('Audio worklet failed to load', error))
    }
    setGraph((count) => count + 1)
    return () => {
      cancelled = true
      source?.disconnect()
      for (const node of created) node.disconnect()
      chains.clear()
      gains.clear()
      analysers.clear()
    }
  }, [video, lab, firmwareAudio, generatorAudio, routePlayer, driver])

  /** Panel heard. A firmware without audio has no audio buttons: the Original (a player already routed into the graph
   *  by an earlier firmware) is then always heard, as an unrouted player would be. */
  const heard = useCallback((panel: string) => firmwareAudio ? (audible[panel] ?? defaultAudible(panel, lab)) : panel === SOURCE, [audible, firmwareAudio, lab])
  /** A chain runs only while its screen is heard (with ☰ Sound on) or the scope shows the audio: muted chains cost no CPU. */
  const chainActive = useCallback((panel: string) => scopeAudio || (sound && heard(panel)), [scopeAudio, sound, heard])

  // Panel gains (a short ramp avoids clicks).
  useEffect(() => {
    const context = contextRef.current
    if (!context) return
    for (const [panel, gain] of gainsRef.current) gain.gain.setTargetAtTime(heard(panel) ? 1 : 0, context.currentTime, RAMP_S)
  }, [heard, graph])

  // Start or idle each chain.
  useEffect(() => {
    for (const [panel, { node }] of chainsRef.current) node.port.postMessage({ type: 'active', on: chainActive(panel) } satisfies AudioChainMessage)
  }, [chainActive, graph])

  // Every stage of a running chain gets its board's audio controls of the last emulated frame.
  useEffect(() => {
    for (const [panel, { node, stages }] of chainsRef.current) {
      if (!chainActive(panel)) continue
      stages.forEach((id, stage) => {
        const board = snapshot?.boards[id]
        const state: AudioStageState = !board ? { type: 'off' }
          : board.audio ? { type: 'controls', time: board.time, at: board.audio.at, values: board.audio.values }
            : { type: 'through' }
        node.port.postMessage({ ...state, stage } satisfies AudioChainMessage)
      })
    }
  }, [snapshot, graph, chainActive])

  // Browsers start an AudioContext suspended until the user interacts with the page.
  useEffect(() => {
    const resume = () => { if (contextRef.current?.state === 'suspended') void contextRef.current.resume() }
    document.addEventListener('pointerdown', resume, true)
    document.addEventListener('keydown', resume, true)
    return () => {
      document.removeEventListener('pointerdown', resume, true)
      document.removeEventListener('keydown', resume, true)
    }
  }, [])

  /** The latest audio of a panel (SOURCE or a program id) for the scope: samples (the newest last) and their rate. */
  const readAudio = useCallback((panel: string): ScopeAudio | null => {
    const analyser = analysersRef.current.get(panel)
    const context = contextRef.current
    if (!analyser || context?.state !== 'running') return null
    let samples = scopeBuffersRef.current.get(panel)
    if (samples?.length !== analyser.fftSize) {
      samples = new Float32Array(analyser.fftSize)
      scopeBuffersRef.current.set(panel, samples)
    }
    analyser.getFloatTimeDomainData(samples)
    return { samples, sampleRate: context.sampleRate }
  }, [])

  return { readAudio }
}

/** Audio for the scope: the newest samples last. */
export type ScopeAudio = { samples: Float32Array; sampleRate: number }
