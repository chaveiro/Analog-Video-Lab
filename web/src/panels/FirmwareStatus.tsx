import { EEPROM_KEY_BYTES, type AvrRun, type CoreRunState, type FirmwareCore } from '../avr-emulator/avrRuntime'
import { MUX, MUX_MASK } from '../video-driver/videoDriver'

const hex = (value: number, width = 2) => value.toString(16).padStart(width, '0').toUpperCase()

/** Snapshot (UI refresh) rates; the firmware itself always runs in real time. */
const UI_FPS_OPTIONS = [50, 25, 15, 10, 5, 1] as const
export type UiFps = (typeof UI_FPS_OPTIONS)[number]

/** Board pins as used by encoder.asm / decoder.asm (PB2, PB5, PB6 are decoder-only). */
const PORT_BIT_NAMES: Record<'PORTB' | 'PORTD', string[]> = {
  PORTB: ['AIN0 comparator +', 'AIN1 comparator −', 'Data window (Q9)', 'VCXO pull osc0', 'Clamp (4066)', 'VCXO pull osc1', 'SCART switch', 'VCO stable'],
  PORTD: ['unused', 'unused', 'unused', 'MUX (4051) A', 'MUX (4051) B', 'MUX (4051) C', 'unused', 'n/a'],
}

const MUX_INPUT_NAMES: Record<number, string> = {
  [MUX.video]: 'X0 vn normal video',
  [MUX.black]: 'X1 pr black',
  [MUX.invertedBurst]: 'X2 bi inverted burst',
  [MUX.invertedVideo]: 'X4 vi inverted video',
  [MUX.sync]: 'X5 sy sync',
}

function PortValue({ label, value }: { label: 'PORTB' | 'PORTD'; value: number }) {
  const pin = label === 'PORTD' ? 'PD' : 'PB'
  const muxCode = value & MUX_MASK
  return <div className="port-status">
    <div className="port-head">
      <strong>{label} <code>0x{hex(value)}</code></strong>
      {label === 'PORTD' && <span>Mux (4051) {MUX_INPUT_NAMES[muxCode] ?? `X${muxCode >> 3} unused`}</span>}
    </div>
    <div className="port-bits">
      {PORT_BIT_NAMES[label].map((description, bit) => {
        const high = ((value >> bit) & 1) === 1
        return <span className={high ? 'high' : ''} key={bit} title={`${pin}${bit}: ${description}`}><b>{bit}</b>{description}<i>{high ? '1' : '0'}</i></span>
      })}
    </div>
  </div>
}

/** CPU state of one core: registers, SREG, ports (4051 mux input) and the EEPROM key it holds. */
export function FirmwareCoreStatus({ title, status, valid, writes }: {
  title: string
  status: AvrRun['encoderStatus'] | undefined
  valid: boolean
  writes: number
}) {
  const sregLabels = ['C', 'Z', 'N', 'V', 'S', 'H', 'T', 'I']
  return <section className="core-status">
    <header><div><h3>{title}</h3><span className={valid ? 'running valid' : 'running'}>{valid ? 'VALID VIDEO' : status ? 'NO VALID VIDEO' : 'NOT RUN'}</span></div><code>{writes} port writes</code></header>
    {status ? <>
      <div className="cpu-metrics">
        <div><span>PC</span><code>0x{hex(status.pc, 4)}</code></div>
        <div><span>Opcode</span><code>0x{hex(status.opcode, 4)}</code></div>
        <div><span>Cycles</span><code>{status.cycles}</code></div>
        <div title="AT90S1200 3-level hardware stack: depth / deepest / overflows (oldest return address lost)"><span>HW stack</span><code>{status.stackDepth} / {status.maxStackDepth}{status.stackOverflows ? ` · ${status.stackOverflows} overflow` : ''}</code></div>
        <div title="Crystal error plus VCXO pull from PB3"><span>Clock</span><code>{status.clockErrorPpm >= 0 ? '+' : ''}{status.clockErrorPpm.toFixed(0)} ppm</code></div>
        <div title="Watchdog timeouts (no wdr within the WDTCR period)"><span>WDT resets</span><code>{status.watchdogResets}</code></div>
        <div><span>TIMER0</span><code>0x{hex(status.timer)}</code></div>
        <div><span>TIFR/TIMSK</span><code>0x{hex(status.tifr)} / 0x{hex(status.timsk)}</code></div>
        <div title={`Key bytes K0–K${EEPROM_KEY_BYTES - 1} = EEPROM 0x00–0x${hex(EEPROM_KEY_BYTES - 1)} loaded in this AVR (used by keymix; all FF = standard mode)`}>
          <span>EEPROM key</span><code className="key-bytes">{status.eepromKey.map((byte) => hex(byte)).join(' ')}</code>
        </div>
      </div>
      <div className="sreg"><strong>SREG</strong>{sregLabels.map((label, bit) => <span className={((status.sreg >> bit) & 1) ? 'high' : ''} key={label}>{label}<i>{((status.sreg >> bit) & 1).toString()}</i></span>)}</div>
      <PortValue label="PORTB" value={status.portB} />
      <PortValue label="PORTD" value={status.portD} />
      <details className="register-bank"><summary>32 AVR registers</summary><div>{status.registers.map((value, index) => <span key={index}><b>R{index}</b><code>0x{hex(value)}</code></span>)}</div></details>
    </> : <div className="core-empty">Run firmware to inspect CPU state.</div>}
  </section>
}

/** Start / pause each core, and reset both (starting both at once is in the page toolbar). */
export function RunControls({ running, onToggle, onReset }: {
  running: CoreRunState
  /** Start or pause one core, or both when `core` is omitted. */
  onToggle: (core?: FirmwareCore) => void
  onReset: () => void
}) {
  return <div className="run-controls">
    <button className={`run core${running.encoder ? ' active' : ''}`} aria-pressed={running.encoder} title={running.encoder ? 'Pause the encoder core (state kept)' : 'Run the encoder core'} onClick={() => onToggle('encoder')}>{running.encoder ? '⏸ Encoder' : '▶ Encoder'}</button>
    <button className={`run core${running.decoder ? ' active' : ''}`} aria-pressed={running.decoder} title={running.decoder ? 'Pause the decoder core (state kept)' : 'Run the decoder core'} onClick={() => onToggle('decoder')}>{running.decoder ? '⏸ Decoder' : '▶ Decoder'}</button>
    <button className="run reset" onClick={onReset} aria-label="Reset both firmware cores" title="Reset both firmware cores (firmware and EEPROM reload on the next start)">↺ Reset</button>
  </div>
}

/** Emulator throughput: firmware / UI frame rates, drops and mux switches per frame. */
export function RuntimeMetrics({ avrRun, uiFps, onUiFpsChange, droppedFrames, droppedCycles }: {
  avrRun: AvrRun | null
  uiFps: UiFps
  onUiFpsChange: (fps: UiFps) => void
  droppedFrames: number
  droppedCycles: number
}) {
  return <div className="firmware-runtime-metrics">
    <div><span>Firmware frame rate</span><strong>{avrRun ? `${avrRun.firmwareFps.toFixed(1)} fps` : 'Not running'}</strong></div>
    <label title="How often the UI redraws firmware snapshots; the firmware keeps running in real time"><span>UI refresh rate</span>
      <select value={uiFps} onChange={(event) => onUiFpsChange(Number(event.target.value) as UiFps)}>
        {UI_FPS_OPTIONS.map((fps) => <option key={fps} value={fps}>{fps} fps</option>)}
      </select>
    </label>
    <div><span>Dropped UI frames</span><strong>{droppedFrames}</strong></div>
    <div><span>Dropped CPU cycles</span><strong>{droppedCycles}</strong></div>
    <div title="4051 mux switches (PORTD writes) in the latest frame"><span>Mux switches / frame (enc / dec)</span><strong>{(avrRun?.enc.codes.length ?? 0)} / {(avrRun?.dec.codes.length ?? 0)}</strong></div>
  </div>
}
