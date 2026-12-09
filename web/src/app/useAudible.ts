import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SOURCE, type LabConfig, type LabProgram } from '../lab/labConfig'
import { audioPanels, defaultAudible, makesSoundPath } from '../lab/useLabAudio'
import type { RunState } from '../runtime/labRuntime'
import type { PanelAudio } from '../panels/VideoPanel'
import { LINK_AUDIO } from './pageLink'
import { storeAudible, storedAudible, type Audible } from './storage'

/**
 * Which panels are heard: the Source TV and every TV screen whose path handles audio have a sound button; one panel is
 * heard at a time; the choice is remembered per firmware (`storage.ts`). Also whether the browser still holds the sound
 * back (no click or key press yet) while a panel would be heard.
 */
export function useAudible({ lab, screens, running, sourceVideo, soundOn, setSoundOn }: {
  lab: LabConfig | undefined
  screens: readonly LabProgram[]
  running: RunState
  sourceVideo: HTMLVideoElement | null
  /** ☰ Sound (the source player's mute: the master). */
  soundOn: boolean
  setSoundOn: (on: boolean) => void
}) {
  /** Sound per panel (SOURCE or a program id): the stored choice applies only to the firmware it was made for. */
  const [audibleState, setAudibleState] = useState<Audible>(storedAudible)
  const firmwareKey = lab?.entry.folder ?? null
  const audible = useMemo(() => audibleState.firmware === firmwareKey || audibleState.firmware === '*' ? audibleState.audible : {},
    [audibleState, firmwareKey])
  const setAudible = useCallback((next: Record<string, boolean>) => setAudibleState({ firmware: firmwareKey, audible: next }), [firmwareKey])
  useEffect(() => storeAudible(audibleState), [audibleState])

  /** Panels with a sound button. */
  const withAudio = useMemo(() => audioPanels(lab), [lab])
  // A page link naming the heard panel: that one only (the defaults would add another, e.g. a sound generator's).
  const linkAudioAppliedRef = useRef(false)
  useEffect(() => {
    if (!LINK_AUDIO || linkAudioAppliedRef.current || withAudio.size === 0) return
    linkAudioAppliedRef.current = true
    setAudible(Object.fromEntries([...withAudio].map((panel) => [panel, panel === LINK_AUDIO])))
  }, [withAudio, setAudible])

  /** A panel is heard (its choice, else the default). */
  const heard = (panel: string) => audible[panel] ?? defaultAudible(panel, lab)
  /** The sound button of a panel, or undefined when it has none. */
  const panelAudio = (panel: string): PanelAudio | undefined => withAudio.has(panel) ? {
    on: heard(panel),
    onToggle: () => {
      const on = !heard(panel)
      // One panel is heard at a time: unmuting one mutes the others (no doubled sound).
      setAudible(on ? Object.fromEntries([...withAudio].map((each) => [each, each === panel])) : { ...audible, [panel]: false })
      // ☰ Sound mutes the player that feeds every panel: switching a panel on switches it on too.
      if (on) setSoundOn(true)
    },
  } : undefined

  /** No click or key press on the page yet: browsers hold sound back until then (autoplay rule). */
  const [awaitingGesture, setAwaitingGesture] = useState(() => !(navigator.userActivation?.hasBeenActive ?? false))
  useEffect(() => {
    if (!awaitingGesture) return
    const done = () => setAwaitingGesture(false)
    document.addEventListener('pointerdown', done, true)
    document.addEventListener('keydown', done, true)
    return () => {
      document.removeEventListener('pointerdown', done, true)
      document.removeEventListener('keydown', done, true)
    }
  }, [awaitingGesture])
  /** A screen would be heard now: the source video (always heard without an audio firmware), or a TV screen whose
   *  sound is on and that has sound (the source's audio through its boards, or a running board that makes sound). */
  const wantsSound = soundOn && (
    (sourceVideo !== null && (!withAudio.has(SOURCE) || heard(SOURCE)))
    || screens.some((program) => withAudio.has(program.id) && heard(program.id)
      && (sourceVideo !== null || (makesSoundPath(lab, program) && running[program.id]))))

  return { audible, withAudio, heard, panelAudio, wantsSound, awaitingGesture, dismissGesture: () => setAwaitingGesture(false) }
}
