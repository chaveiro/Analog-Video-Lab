import { useEffect, useState, type CSSProperties } from 'react'
import type { LabSnapshot, RunState } from '../avr-emulator/labRuntime'
import { tvNumber, type LabConfig } from '../lab/labConfig'
import type { VideoStandardDriver } from '../video-driver/videoDriver'
import { FirmwareCoreStatus, RunControls, RuntimeMetrics, type UiFps } from './FirmwareStatus'
import type { PanelChrome } from './panelChrome'
import { ChipIcon } from './icons'
import { PanelBar, PanelHeading } from './PanelHeading'

type EmulatorTab = 'runtime' | 'cpu'

const TABS: { id: EmulatorTab; label: string }[] = [
  { id: 'runtime', label: 'Runtime' },
  { id: 'cpu', label: 'CPU stats' },
]

/**
 * Firmware emulator: run controls of every program of the loaded firmware in the header; a collapsible area
 * with the running status (runtime metrics, CPU state of each program's board) as left-menu items. Loading
 * firmware, flash images and EEPROMs are in the Firmware Loader panel.
 */
export function FirmwareEmulatorPanel({
  lab, driver, snapshot, running, onToggle, onReset, uiFps, onUiFpsChange, droppedFrames, onCpuStats,
  sectionProps, headerProps, onClose,
}: PanelChrome & {
  lab: LabConfig | null
  driver: VideoStandardDriver
  snapshot: LabSnapshot | null
  running: RunState
  /** Start or pause one program. */
  onToggle: (id: string) => void
  onReset: () => void
  uiFps: UiFps
  onUiFpsChange: (fps: UiFps) => void
  droppedFrames: number
  /** The CPU stats view opens or closes: the boards' CPU state is taken only while it is shown. */
  onCpuStats?: (shown: boolean) => void
}) {
  const [configOpen, setConfigOpen] = useState(false)
  const [tab, setTab] = useState<EmulatorTab>('runtime')
  const cpuShown = configOpen && tab === 'cpu'
  useEffect(() => {
    onCpuStats?.(cpuShown)
    return () => onCpuStats?.(false)
  }, [cpuShown, onCpuStats])
  // In TV screen order (tv1, tv2, ...), as on the page.
  const programs = [...(lab?.programs ?? [])].sort((a, b) => tvNumber(a.output) - tvNumber(b.output))
  const mcus = [...new Set(programs.map((program) => program.manifest.mcu))].join(', ') || 'AVR'
  const audio = [...new Set(programs.map((program) => program.audioDriver))].join(', ') || 'none'

  return <section aria-label="MCU emulator" {...sectionProps}>
    <header {...headerProps}><PanelBar corner={<>
      <button className="details-toggle" aria-expanded={configOpen} aria-controls="firmware-emulator-body" aria-label={configOpen ? 'Hide status' : 'Show status'} title={configOpen ? 'Hide status' : 'Show status'} onClick={() => setConfigOpen((open) => !open)}>{configOpen ? '▲' : '▼'}</button>
      <button className="panel-close" aria-label="Close MCU emulator" title="Close (reopen from ☰)" onClick={onClose}>×</button>
    </>} tools={<RunControls programs={programs} running={running} onToggle={onToggle} onReset={onReset} />}>
      <PanelHeading icon={<ChipIcon mark="run" className="panel-icon" />} title="MCU Emulator">{lab ? `${lab.entry.manifest.name} · ${programs.length} × ${mcus} emulator${programs.length > 1 ? 's' : ''} · ${driver.name} video driver · audio driver ${audio}` : 'No firmware loaded'}</PanelHeading>
    </PanelBar></header>
    {configOpen && <div className="panel-body" id="firmware-emulator-body">
      <nav className="panel-menu" aria-label="MCU emulator sections" aria-orientation="vertical">
        <div className="tab-group">
          <span>Running status</span>
          {TABS.map(({ id, label }) => <button key={id} className={tab === id ? 'active' : ''} aria-current={tab === id} onClick={() => setTab(id)}>{label}</button>)}
        </div>
      </nav>
      <div className="panel-content">
        {tab === 'runtime' && <RuntimeMetrics programs={programs} snapshot={snapshot} uiFps={uiFps} onUiFpsChange={onUiFpsChange} droppedFrames={droppedFrames} />}
        {tab === 'cpu' && <div className="firmware-status-grid" style={{ '--columns': Math.min(2, Math.max(1, programs.length)) } as CSSProperties}>
          {programs.map((program) => <FirmwareCoreStatus key={program.id} program={program} part={snapshot?.boards[program.id]} />)}
          {programs.length === 0 && <div className="core-empty">Load a firmware in the Firmware Loader panel.</div>}
        </div>}
      </div>
    </div>}
  </section>
}
