import { memo } from 'react'
import type { SourcePreset } from './videoSource'

/**
 * Preset links grouped by their playlist group; picking one loads it at once.
 * Memoized: the list can hold about a thousand entries and the app re-renders on every firmware snapshot.
 */
export const SourcePresetSelect = memo(function SourcePresetSelect({ presets, value, disabled, onSelect }: {
  presets: SourcePreset[]
  /** Url of the entry being shown, or '' (a typed link or a file). */
  value: string
  disabled: boolean
  onSelect: (url: string) => void
}) {
  const groups = new Map<string, SourcePreset[]>()
  for (const preset of presets) {
    const list = groups.get(preset.group)
    if (list) list.push(preset); else groups.set(preset.group, [preset])
  }

  return <select className="source-presets" value={value} disabled={disabled || presets.length === 0} aria-label="Preset links"
    title="Pick a preset link: it loads at once" onChange={(event) => { if (event.target.value) onSelect(event.target.value) }}>
    <option value="">{presets.length ? `Presets (${presets.length})…` : 'No presets'}</option>
    {[...groups].map(([group, list]) => <optgroup key={group} label={group}>
      {list.map((preset) => <option key={preset.url} value={preset.url}>{preset.label}</option>)}
    </optgroup>)}
  </select>
})
