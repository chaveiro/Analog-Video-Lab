import type { BoardSnapshot, PortState } from '../emulator/avrBoard'
import type { LabSnapshot, RunState } from '../runtime/labRuntime'
import { formatClock, type LabProgram } from '../lab/labConfig'
import { round } from '../core/math'
import { UI_RATES, uiRateFps, type UiRate } from '../lab/uiRate'
import type { VideoStandardDriver } from '../drivers/video/videoDriver'

const hex = (value: number, width = 2) => value.toString(16).padStart(width, '0').toUpperCase()

/** Port bits named by the board (board.json signal and description); the firmware's own name when it differs. */
function PortValue({ program, port }: { program: LabProgram; port: PortState }) {
  const bits = program.mcu?.ports.find((each) => each.name === port.name)?.bits ?? 8
  return <div className="port-status">
    <div className="port-head">
      <strong>PORT{port.name} <code>0x{hex(port.value)}</code></strong>
      <span>DDR{port.name} 0x{hex(port.ddr)}</span>
    </div>
    <div className="port-bits">
      {Array.from({ length: bits }, (_, bit) => {
        const name = `P${port.name}${bit}`
        const pin = program.board?.pins.find((each) => each.port === name)
        const expected = program.manifest.pins[name]
        const high = ((port.value >> bit) & 1) === 1
        const title = `${name}: ${pin ? `${pin.signal} (${pin.dir}) — ${pin.description}` : 'not wired'}${expected && expected !== pin?.signal ? ` · firmware expects ${expected}` : ''}`
        return <span className={`${high ? 'high' : ''}${expected && expected !== pin?.signal ? ' mismatch' : ''}`} key={bit} title={title}><b>{bit}</b>{pin?.signal ?? '—'}<i>{high ? '1' : '0'}</i></span>
      })}
    </div>
  </div>
}

/** CPU state of one program's board: registers, SREG, ports (named by the board) and the mux input selected. */
export function FirmwareCoreStatus({ program, part }: { program: LabProgram; part: BoardSnapshot | undefined }) {
  const sregLabels = ['C', 'Z', 'N', 'V', 'S', 'H', 'T', 'I']
  const status = part?.status
  const valid = part?.valid ?? false
  const muxInput = status?.muxChannel === null || status?.muxChannel === undefined ? null
    : program.board?.mux?.inputs.find((input) => input.channel === `X${status.muxChannel}`)
  return <section className="core-status">
    <header>
      <div><h3>{program.name}</h3><span className={valid ? 'running valid' : 'running'}>{valid ? 'VALID VIDEO' : status ? 'NO VALID VIDEO' : 'NOT RUN'}</span></div>
      <code>{part?.writes ?? 0} port writes</code>
    </header>
    <p className="core-chip">{program.manifest.mcu} · {formatClock(program.manifest.clockHz)} · {program.board?.name ?? program.boardId} board · {program.title} ({program.output})</p>
    {status ? <>
      <div className="cpu-metrics">
        <div><span>PC</span><code>0x{hex(status.pc, 4)}</code></div>
        <div><span>Opcode</span><code>0x{hex(status.opcode, 4)}</code></div>
        <div><span>Cycles</span><code>{status.cycles}</code></div>
        <div title={`${program.manifest.mcu} hardware stack: depth / deepest / overflows (oldest return address lost)`}><span>HW stack</span><code>{status.stackDepth} / {status.maxStackDepth}{status.stackOverflows ? ` · ${status.stackOverflows} overflow` : ''}</code></div>
        <div title="Crystal error plus the board's VCXO pull"><span>Clock</span><code>{status.clockErrorPpm >= 0 ? '+' : ''}{status.clockErrorPpm.toFixed(0)} ppm</code></div>
        <div title="Watchdog timeouts (no wdr within the WDTCR period)"><span>WDT resets</span><code>{status.watchdogResets}</code></div>
        <div><span>TIMER0</span><code>0x{hex(status.timer)}</code></div>
        <div><span>TIFR/TIMSK</span><code>0x{hex(status.tifr)} / 0x{hex(status.timsk)}</code></div>
        <div><span>EEAR/EEDR</span><code>0x{hex(status.eear)} / 0x{hex(status.eedr)}</code></div>
      </div>
      <div className="sreg"><strong>SREG</strong>{sregLabels.map((label, bit) => <span className={((status.sreg >> bit) & 1) ? 'high' : ''} key={label}>{label}<i>{((status.sreg >> bit) & 1).toString()}</i></span>)}</div>
      {status.muxChannel !== null && <div className="mux-status" title={muxInput?.description}>
        <strong>Mux ({program.board?.mux?.part ?? 'mux'})</strong> X{status.muxChannel} {muxInput ? muxInput.signal : 'open'}
      </div>}
      {status.ports.map((port) => <PortValue key={port.name} program={program} port={port} />)}
      <details className="register-bank"><summary>32 AVR registers</summary><div>{status.registers.map((value, index) => <span key={index}><b>R{index}</b><code>0x{hex(value)}</code></span>)}</div></details>
    </> : <div className="core-empty">Run firmware to inspect CPU state.</div>}
  </section>
}

/** Start / pause each program, and reset them all (starting all at once is in the page toolbar). */
export function RunControls({ programs, running, onToggle, onReset }: {
  programs: readonly LabProgram[]
  running: RunState
  /** Start or pause one program. */
  onToggle: (id: string) => void
  onReset: () => void
}) {
  return <div className="run-controls">
    {programs.map((program) => {
      const on = Boolean(running[program.id])
      // Paused: it glows (the toolbar's `.run.attention`) to ask for a click.
      return <button key={program.id} className={`run core${on ? ' active' : ' attention'}`} aria-pressed={on} title={on ? `Pause ${program.name} (state kept)` : `Run ${program.name}`} onClick={() => onToggle(program.id)}>{on ? '⏸' : '▶'} {program.name}</button>
    })}
    <button className="run reset" onClick={onReset} aria-label="Reset every emulator" title="Reset every emulator (firmware and EEPROM reload on the next start)">↺ Reset</button>
  </div>
}

/** Emulator throughput: firmware / UI frame rates, drops and mux switches per frame of each program. The UI refresh
 *  rate (snapshots; the firmware always runs in real time) offers the standard's field and frame rates. */
export function RuntimeMetrics({ programs, driver, snapshot, uiRate, onUiRateChange, droppedFrames }: {
  programs: readonly LabProgram[]
  driver: VideoStandardDriver
  snapshot: LabSnapshot | null
  uiRate: UiRate
  onUiRateChange: (rate: UiRate) => void
  droppedFrames: number
}) {
  return <div className="firmware-runtime-metrics">
    <div><span>Firmware frame rate</span><strong>{snapshot ? `${snapshot.firmwareFps.toFixed(1)} fps` : 'Not running'}</strong></div>
    <label title="How often the UI redraws firmware snapshots; the firmware keeps running in real time"><span>UI refresh rate</span>
      <select value={String(uiRate)} onChange={(event) => onUiRateChange(UI_RATES.find((rate) => String(rate) === event.target.value) ?? uiRate)}>
        {UI_RATES.map((rate) => <option key={rate} value={String(rate)}>
          {round(uiRateFps(rate, driver), 2)} fps{typeof rate === 'string' ? ` (${driver.name} ${rate} rate)` : ''}
        </option>)}
      </select>
    </label>
    <div><span>Dropped UI frames</span><strong>{droppedFrames}</strong></div>
    <div><span>Dropped CPU cycles</span><strong>{snapshot?.droppedCycles ?? 0}</strong></div>
    <div title="Mux switches in the latest frame, per program"><span>Mux switches / Frame<br />({programs.map((program) => program.name).join(' / ')})</span>
      <strong>{programs.map((program) => snapshot?.boards[program.id]?.timeline.codes.length ?? 0).join(' / ')}</strong></div>
  </div>
}
