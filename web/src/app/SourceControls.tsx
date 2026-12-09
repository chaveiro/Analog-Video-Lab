import { SourcePresetSelect } from '../source/SourcePresetSelect'
import type { SourceMedia } from './useSourceMedia'

/** The Source TV's Select source menu, one labelled row each: Preset (dropdown), URL (text box, Load), File (Open).
 *  It closes once the chosen source shows (Esc closes it at once). */
export function SourceControls({ source }: { source: SourceMedia }) {
  const { converting, sourceUrl } = source
  return <>
    <div className="source-preset">
      <span className="source-link-label">Preset</span>
      <SourcePresetSelect presets={source.sourcePresets} value={source.selectedPresetUrl} disabled={converting} onSelect={source.selectPreset} />
    </div>
    <form className="source-link" onSubmit={(event) => {
      event.preventDefault()
      source.openLink(new FormData(event.currentTarget).get('link')?.toString() ?? '')
    }} onKeyDown={(event) => { if (event.key === 'Escape') source.setMenuOpen(false) }}>
      <span className="source-link-label">URL</span>
      <input ref={source.linkInputRef} name="link" type="text" disabled={converting} defaultValue={sourceUrl.startsWith('blob:') ? '' : sourceUrl}
        placeholder="Video / .m3u8 / image link or local path" aria-label="Video link" />
      <button type="submit" className="load" disabled={converting}>Load</button>
    </form>
    <div className="source-file">
      <span className="source-link-label">File</span>
      <button className="source-button" disabled={converting} title="Open a local video file (or drop one on the toolbar)" onClick={() => source.fileInputRef.current?.click()}>Open</button>
    </div>
  </>
}
