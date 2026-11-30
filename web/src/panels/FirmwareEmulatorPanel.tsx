import { useState } from 'react'
import { sameBytes, type AvrRun, type CoreRunState, type FirmwareCore } from '../avr-emulator/avrRuntime'
import { videoDriver } from '../video-driver/videoStandard'
import { EepromEditor, FirmwareSelection } from './FirmwareConfig'
import { FirmwareCoreStatus, RunControls, RuntimeMetrics, type UiFps } from './FirmwareStatus'
import type { PanelChrome } from './panelChrome'

type EmulatorTab = 'firmware' | 'encoder-eeprom' | 'decoder-eeprom' | 'runtime' | 'cpu'

const TAB_GROUPS: { title: string; tabs: { id: EmulatorTab; label: string }[] }[] = [
  {
    title: 'Running status',
    tabs: [
      { id: 'runtime', label: 'Runtime' },
      { id: 'cpu', label: 'CPU stats' },
    ],
  },
  {
    title: 'Configuration',
    tabs: [
      { id: 'firmware', label: 'Firmware HEX' },
      { id: 'encoder-eeprom', label: 'Encoder EEPROM' },
      { id: 'decoder-eeprom', label: 'Decoder EEPROM' },
    ],
  }
]

const eepromCore = (tab: EmulatorTab): FirmwareCore | null => tab === 'encoder-eeprom' ? 'encoder' : tab === 'decoder-eeprom' ? 'decoder' : null

/**
 * Firmware emulator: run controls in the header; a collapsible area with the configuration
 * (flash HEX, EEPROMs) and running status (runtime metrics, CPU state of both cores) as left-menu items.
 */
export function FirmwareEmulatorPanel({
  avrRun, running, onToggle, onReset, uiFps, onUiFpsChange, droppedFrames, droppedCycles,
  hex, onSelectDefault, onUpload, eeprom, onEepromChange, runningEeprom, onApplyEeprom,
  sectionProps, headerProps, onClose,
}: PanelChrome & {
  avrRun: AvrRun | null
  running: CoreRunState
  /** Start or pause one core, or both when `core` is omitted. */
  onToggle: (core?: FirmwareCore) => void
  onReset: () => void
  uiFps: UiFps
  onUiFpsChange: (fps: UiFps) => void
  droppedFrames: number
  droppedCycles: number
  /** Selected firmware HEX per core ('' while loading). */
  hex: Record<FirmwareCore, string>
  onSelectDefault: (core: FirmwareCore) => void
  onUpload: (file: File, core: FirmwareCore) => void
  eeprom: Record<FirmwareCore, Uint8Array<ArrayBuffer>>
  onEepromChange: (core: FirmwareCore, bytes: Uint8Array<ArrayBuffer>) => void
  /** EEPROM held by the running AVRs; null while the firmware is not running. */
  runningEeprom: Record<FirmwareCore, Uint8Array> | null
  onApplyEeprom: (core: FirmwareCore) => void
}) {
  const [configOpen, setConfigOpen] = useState(false)
  const [tab, setTab] = useState<EmulatorTab>('runtime')
  const pending = (core: FirmwareCore) => runningEeprom !== null && !sameBytes(eeprom[core], runningEeprom[core])
  const core = eepromCore(tab)

  return <section aria-label="Firmware emulator" {...sectionProps}>
    <header {...headerProps}>
      <div><h2>Firmware Emulator</h2><p>AT90S1200 emulator · Software analog model · Loaded with {videoDriver.name} driver.</p></div>
      <RunControls running={running} onToggle={onToggle} onReset={onReset} />
      <button className="details-toggle" aria-expanded={configOpen} aria-controls="firmware-emulator-body" aria-label={configOpen ? 'Hide configuration' : 'Show configuration'} title={configOpen ? 'Hide configuration' : 'Show configuration'} onClick={() => setConfigOpen((open) => !open)}>{configOpen ? '▲' : '▼'}</button>
      <button className="panel-close" aria-label="Close firmware emulator" title="Close (reopen from ☰)" onClick={onClose}>×</button>
    </header>
    {configOpen && <div className="panel-body" id="firmware-emulator-body">
      <nav className="panel-menu" aria-label="Firmware emulator sections" aria-orientation="vertical">
        {TAB_GROUPS.map((group) => <div className="tab-group" key={group.title}>
          <span>{group.title}</span>
          {group.tabs.map(({ id, label }) => {
            const tabCore = eepromCore(id)
            return <button key={id} className={tab === id ? 'active' : ''} aria-current={tab === id} onClick={() => setTab(id)}>
              {label}{tabCore && pending(tabCore) && <i className="tab-pending" title="Edited, not yet applied to the running AVR" />}
            </button>
          })}
        </div>)}
      </nav>
      <div className="panel-content">
        {tab === 'firmware' && <FirmwareSelection hex={hex} onSelectDefault={onSelectDefault} onUpload={onUpload} />}
        {core && <div className="firmware-eeprom-tab">
          <EepromEditor key={core} core={core} value={eeprom[core]} onChange={(bytes) => onEepromChange(core, bytes)} running={runningEeprom?.[core] ?? null} onApply={() => onApplyEeprom(core)} />
        </div>}
        {tab === 'runtime' && <RuntimeMetrics avrRun={avrRun} uiFps={uiFps} onUiFpsChange={onUiFpsChange} droppedFrames={droppedFrames} droppedCycles={droppedCycles} />}
        {tab === 'cpu' && <div className="firmware-status-grid">
          <FirmwareCoreStatus title="Encoder firmware" status={avrRun?.encoderStatus} valid={avrRun?.validEncoder ?? false} writes={avrRun?.encoderWrites ?? 0} />
          <FirmwareCoreStatus title="Decoder firmware" status={avrRun?.decoderStatus} valid={avrRun?.validDecoder ?? false} writes={avrRun?.decoderWrites ?? 0} />
        </div>}
      </div>
    </div>}
  </section>
}
