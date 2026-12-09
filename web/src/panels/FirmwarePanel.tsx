import { useMemo, useState, type CSSProperties } from 'react'
import { sameBytes } from '../emulator/eeprom'
import { BOARDS, FIRMWARE, firmwareEntry, type FirmwareEntry } from '../lab/manifests'
import { JOYSTICK_CONTROLS, keyLabel } from '../drivers/keymap/keymapDriver'
import { MAX_EMULATORS, formatClock, resolveLab, tvNumber, type BoardOverrides, type LabProgram } from '../lab/labConfig'
import { orderWithLastLink, resolveChain } from '../lab/firmwareChain'
import type { Severity } from '../lab/boardChecks'
import type { LabRuntimeApi, LoadedFirmware } from '../lab/useLabRuntime'
import { EepromEditor, FlashImage } from './FirmwareConfig'
import type { PanelChrome } from './panelChrome'
import { ChipIcon } from './icons'
import { PanelBar, PanelHeading } from './PanelHeading'

/** Left-menu item: a firmware folder's details, or the flash / EEPROM of the loaded firmware; none (no firmware loaded
 *  and none picked yet: a prompt to pick one). */
type View = { kind: 'firmware'; folder: string } | { kind: 'flash' } | { kind: 'eeprom' } | { kind: 'none' }
const NO_VIEW: View = { kind: 'none' }

const SEVERITY_MARK: Record<Severity, string> = { ok: '✓', info: '·', warning: '⚠', error: '✗' }
/** No board choice (one constant: the details memoize on it). */
const NO_OVERRIDES: BoardOverrides = {}
/** A route end as the UI names it: TV screens in capitals (`tv1` → TV1), other inputs as written. */
const screenName = (name: string) => (/^tv\d+$/.test(name) ? name.toUpperCase() : name)

/** Programs of each firmware folder still in the loaded chain (removed ones are no longer loaded), out of all its
 *  programs there (a folder chained twice counts twice). */
function loadedFolders(loaded: LoadedFirmware | null): Map<string, { loaded: number; total: number }> {
  const folders = new Map<string, { loaded: number; total: number }>()
  for (const link of loaded?.links ?? []) {
    const count = folders.get(link.folder) ?? { loaded: 0, total: 0 }
    count.total += firmwareEntry(link.folder)?.manifest.firmware.length ?? 0
    folders.set(link.folder, count)
  }
  for (const program of loaded?.lab.programs ?? []) {
    const count = folders.get(program.folder)
    if (count) count.loaded++
  }
  for (const [folder, count] of folders) if (count.loaded === 0) folders.delete(folder)
  return folders
}

/** What "Add to chain" would do with `entry` (on `boards`) after the loaded chain; with none loaded, it loads it
 *  (its source input is the Source TV). */
function chainCheck(loaded: LoadedFirmware | null, entry: FirmwareEntry, boards: BoardOverrides): { allowed: boolean; title: string } {
  const links = [...(loaded?.links ?? []), { folder: entry.folder, boards }]
  const chained = resolveChain(links, loaded ? orderWithLastLink(loaded.order, links) : null)
  if (!chained) return { allowed: false, title: `Firmware ${entry.folder} not found` }
  const count = chained.programs.length
  if (count > MAX_EMULATORS) return { allowed: false, title: `The chain would run ${count} emulators: the lab runs at most ${MAX_EMULATORS}` }
  if (chained.errors) return { allowed: false, title: `Chained, it has ${chained.errors} error${chained.errors > 1 ? 's' : ''}: ${chained.issues.find((each) => each.severity === 'error')?.message ?? 'see its programs'}` }
  if (!loaded) return { allowed: true, title: `No firmware loaded: start a chain with ${entry.manifest.name}, fed by the Source TV` }
  const last = Math.max(0, ...loaded.lab.programs.map((program) => tvNumber(program.output)))
  return { allowed: true, title: `Add ${entry.manifest.name} after ${loaded.lab.entry.manifest.name}: its source input is TV${last}, its screens come after it` }
}

/** The keys that play a program's buttons: `key control (port)`, in keymap order (a line breaks only between keys). */
const keysList = (program: LabProgram) => {
  const keyOf = new Map(Object.entries(program.keys).map(([code, control]) => [control, code]))
  return program.keymap.map(({ port, bit, control }, index) => <span key={`${port}${bit}`}>
    {`${keyLabel(keyOf.get(control) ?? '')} ${JOYSTICK_CONTROLS[control]} (P${port}${bit})${index < program.keymap.length - 1 ? ',' : ''}`}
  </span>)
}

/** Checks of one program on its board: pins (firmware vs board vs MCU) and who handles each board signal. */
function ProgramCard({ program, onBoardChange }: { program: LabProgram; onBoardChange: (board: string) => void }) {
  const { manifest } = program
  const handled = program.signals.filter((signal) => signal.handler !== null).length
  return <section className="fw-program">
    <header>
      <strong>{program.name}</strong><code>{program.id}</code>
      <span className="fw-route" title="Video input → TV screen (its title)">{screenName(manifest.input)} → {screenName(program.output)} · {program.title}</span>
    </header>
    <dl className="fw-facts">
      <div><dt>MCU</dt><dd>{manifest.mcu}{!program.mcu && ' (no emulator profile)'}</dd></div>
      <div><dt>Clock</dt><dd>{formatClock(manifest.clockHz)}</dd></div>
      <div><dt>Board driver</dt><dd>{program.boardDriver || '—'}</dd></div>
      <div><dt>Video driver</dt><dd>{program.videoDriver || '—'}</dd></div>
      <div><dt>Audio driver</dt><dd>{program.audioDriver}</dd></div>
      <div><dt>Keymap driver</dt><dd>{program.keymapDriver}</dd></div>
      {program.keymap.length > 0 && <div><dt>Keys</dt><dd className="fw-keys">{keysList(program)}</dd></div>}
      <div><dt>Flash</dt><dd>{manifest.hex}</dd></div>
      <div><dt>EEPROM</dt><dd>{manifest.eeprom ?? 'erased'}</dd></div>
    </dl>
    <label className="fw-board">
      <span>Board</span>
      <select value={program.boardId} onChange={(event) => onBoardChange(event.target.value)}>
        {[...BOARDS].map(([id, board]) => <option key={id} value={id}>{board.name}{id === manifest.board ? ' (firmware default)' : ''}</option>)}
        {!BOARDS.has(program.boardId) && <option value={program.boardId}>{program.boardId} (missing)</option>}
      </select>
      {!program.defaultBoard && <button className="eeprom-action" onClick={() => onBoardChange(manifest.board)}>Firmware default</button>}
    </label>
    {program.issues.length > 0 && <ul className="fw-issues">
      {program.issues.map((issue) => <li key={issue.message} className={issue.severity}>{SEVERITY_MARK[issue.severity]} {issue.message}</li>)}
    </ul>}
    {program.pins.length > 0 && <details className="fw-details">
      <summary>Pins: firmware.json vs {program.board?.name ?? program.boardId} board.json vs {manifest.mcu}</summary>
      <div className="fw-table-scroll"><table className="fw-table">
        <thead><tr><th>Port</th><th>Firmware</th><th>Board</th><th>Dir</th><th>Check</th><th>Description (board.json)</th></tr></thead>
        <tbody>{program.pins.map((pin) => <tr key={pin.port} className={pin.severity}>
          <td><code>{pin.port}</code></td><td>{pin.firmware ?? '—'}</td><td>{pin.board ?? '—'}</td><td>{pin.dir ?? ''}</td><td className="fw-check">{SEVERITY_MARK[pin.severity]} {pin.note}</td>
          <td className="fw-description" title={pin.description}>{pin.description ?? ''}</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
    {program.signals.length > 0 && <details className="fw-details">
      <summary>Board signals · {handled} / {program.signals.length} handled by the emulator or the drivers</summary>
      <div className="fw-table-scroll"><table className="fw-table">
        <thead><tr><th>Signal</th><th>Where</th><th>Handled by</th><th>Note</th></tr></thead>
        <tbody>{program.signals.map((signal) => <tr key={`${signal.where} ${signal.signal}`} className={signal.severity}>
          <td>{signal.signal}</td><td><code>{signal.where}</code></td>
          <td>{signal.handler ? `${signal.handler}${signal.support ? ` · ${signal.support.role}` : ''}` : '—'}</td>
          <td className="fw-check">{SEVERITY_MARK[signal.severity]} {signal.note}</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
  </section>
}

/** A firmware folder: description, the checks of each program on the chosen boards, Load and Chain. */
function FirmwareDetails({ entry, overrides, onOverridesChange, loadedHere, nothingLoaded, loading, onLoad, chain, onChain }: {
  entry: FirmwareEntry
  overrides: BoardOverrides
  onOverridesChange: (overrides: BoardOverrides) => void
  /** This folder is the loaded firmware, on the same boards. */
  loadedHere: boolean
  /** No firmware is loaded: Load glows to ask for a click. */
  nothingLoaded: boolean
  loading: boolean
  onLoad: () => void
  /** "Add to chain": whether it can be chained after the loaded firmware, and why not / what it does. */
  chain: { allowed: boolean; title: string }
  onChain: () => void
}) {
  const lab = useMemo(() => resolveLab(entry, overrides), [entry, overrides])
  const programs = [...lab.programs].sort((a, b) => a.index - b.index)
  const summary: { severity: Severity; text: string } = lab.errors
    ? { severity: 'error', text: `${lab.errors} error${lab.errors > 1 ? 's' : ''} · cannot run` }
    : lab.warnings ? { severity: 'warning', text: `${lab.warnings} warning${lab.warnings > 1 ? 's' : ''} · runs with the board's wiring` }
      : { severity: 'ok', text: 'Every pin and signal matches' }
  const changeBoard = (program: LabProgram, board: string) => {
    const next = { ...overrides }
    if (board === program.manifest.board) delete next[program.id]
    else next[program.id] = board
    onOverridesChange(next)
  }

  return <div className="fw-details">
    <div className="fw-head">
      <div>
        <h3>{entry.manifest.name}</h3>
        <code>{entry.path}/</code>
        <p>{entry.manifest.description}</p>
      </div>
      <div className="fw-load">
        <span className={`fw-badge ${summary.severity}`}>{SEVERITY_MARK[summary.severity]} {summary.text}</span>
        <button className={`firmware-load${nothingLoaded && !loading ? ' attention' : ''}`} disabled={lab.errors > 0 || loading} onClick={onLoad}
          title={lab.errors ? 'Fix the errors first' : 'Load this firmware on the chosen boards (flash and EEPROM from firmware.json)'}>
          <ChipIcon mark="load" className="firmware-icon" />{loadedHere ? 'Reload' : 'Load'}
        </button>
        <button className="firmware-chain" disabled={!chain.allowed || loading} onClick={onChain} title={chain.title}><ChipIcon mark="load" chain className="firmware-icon" />Add to chain</button>
      </div>
    </div>
    {lab.issues.length > 0 && <ul className="fw-issues">
      {lab.issues.map((issue) => <li key={issue.message} className={issue.severity}>{SEVERITY_MARK[issue.severity]} {issue.message}</li>)}
    </ul>}
    <div className="fw-programs">
      {programs.map((program) => <ProgramCard key={program.id} program={program} onBoardChange={(board) => changeBoard(program, board)} />)}
    </div>
  </div>
}

/**
 * Firmware: the firmware folders of the repository (found at build time), each with its programs, the board
 * each runs on (changeable) and the pin / signal checks, and Load; then the flash images and EEPROMs of the
 * loaded firmware.
 */
export function FirmwarePanel({ runtime, expanded, onExpandedChange, sectionProps, headerProps, onClose }: PanelChrome & {
  runtime: LabRuntimeApi
  /** The panel body (menu and details) is shown; the toolbar's Load Firmware expands it. */
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}) {
  const { loaded, loading, runningEeprom, running } = runtime
  const open = expanded
  /** Firmware folders with programs in the loaded chain (partly when some were removed with their TV's ×). */
  const folders = useMemo(() => loadedFolders(loaded), [loaded])
  /** The first loaded firmware folder, or none (no firmware loaded: nothing picked). */
  const firstLoaded = (): View => {
    const folder = folders.keys().next().value
    return folder === undefined ? NO_VIEW : { kind: 'firmware', folder }
  }
  const [view, setView] = useState<View>(firstLoaded)
  // The loaded firmware changed (page start, Load, Chain, a program removed, unloaded): the menu shows a loaded one,
  // the first of the chain after a first load, unless the one shown is still loaded; unloaded, the flash and EEPROM
  // tools go (a firmware being looked at stays).
  const loadedKey = [...folders.keys()].join(',')
  const [shownKey, setShownKey] = useState(loadedKey)
  if (loadedKey !== shownKey) {
    setShownKey(loadedKey)
    const stale = folders.size
      ? view.kind === 'none' || (view.kind === 'firmware' && (shownKey === '' || !folders.has(view.folder)))
      : view.kind !== 'firmware'
    if (stale) setView(firstLoaded())
  }
  /** Board choices per firmware folder, while the user explores (the loaded firmware's are the start). */
  const [choices, setChoices] = useState<Record<string, BoardOverrides>>({})
  const boardsFor = (folder: string) => choices[folder] ?? loaded?.links.find((link) => link.folder === folder)?.boards ?? NO_OVERRIDES
  // In TV screen order, as on the page.
  const programs = useMemo(() => [...(loaded?.lab.programs ?? [])].sort((a, b) => tvNumber(a.output) - tvNumber(b.output)), [loaded?.lab])
  const pending = programs.some((program) => runningEeprom?.[program.id] && loaded && !sameBytes(loaded.eeprom[program.id], runningEeprom[program.id]))
  const entry = view.kind === 'firmware' ? FIRMWARE.find((each) => each.folder === view.folder) : undefined
  const entryBoards = entry ? boardsFor(entry.folder) : NO_OVERRIDES
  // Resolving the chain checks every pin: once per change, not on every emulator snapshot.
  const chain = useMemo(() => entry ? chainCheck(loaded, entry, entryBoards) : null, [loaded, entry, entryBoards])
  const sameBoards = (a: BoardOverrides, b: BoardOverrides) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

  const load = (folder: string) => {
    const wasRunning = programs.some((program) => running[program.id])
    void runtime.loadFirmware(folder, boardsFor(folder), wasRunning)
  }
  // The emulators loaded run on; the chained ones start if they run.
  const chainTo = (folder: string) => void runtime.chainFirmware(folder, boardsFor(folder))

  const boards = [...new Set(programs.map((program) => program.board?.name ?? program.boardId))].join(', ')
  return <section aria-label="Firmware" {...sectionProps}>
    <header {...headerProps}><PanelBar corner={<>
      <button className="details-toggle" aria-expanded={open} aria-controls="firmware-body" aria-label={open ? 'Hide firmware' : 'Show firmware'} title={open ? 'Hide firmware' : 'Show firmware'} onClick={() => onExpandedChange(!open)}>{open ? '▲' : '▼'}</button>
      <button className="panel-close" aria-label="Close firmware loader" title="Close (reopen from ☰)" onClick={onClose}>×</button>
    </>}>
      <PanelHeading icon={<ChipIcon mark="load" className="panel-icon" />} title="Firmware Loader">{loaded
        ? `${loaded.lab.entry.manifest.name} · ${programs.length} emulator${programs.length > 1 ? 's' : ''} on ${boards}${loaded.lab.warnings ? ` · ${loaded.lab.warnings} warning${loaded.lab.warnings > 1 ? 's' : ''}` : ''}`
        : loading ? 'Loading…' : 'No firmware loaded'}</PanelHeading>
    </PanelBar></header>
    {open && <div className="panel-body" id="firmware-body">
      <nav className="panel-menu" aria-label="Firmware" aria-orientation="vertical">
        {/* Nothing loaded: the list glows, as the toolbar's Load Firmware does, to ask for a pick. */}
        <div className={`tab-group${loaded ? '' : ' attention'}`}>
          <span>Available firmware</span>
          {FIRMWARE.map((each) => {
            const active = view.kind === 'firmware' && view.folder === each.folder
            const count = folders.get(each.folder)
            const partial = count !== undefined && count.loaded < count.total
            return <button key={each.folder} className={active ? 'active' : ''} aria-current={active} title={each.path} onClick={() => setView({ kind: 'firmware', folder: each.folder })}>
              {each.manifest.name}{count && <i className={`tab-loaded${partial ? ' partial' : ''}`}
                title={partial ? `Partly loaded: ${count.loaded} of its ${count.total} programs in the chain` : 'Loaded'} />}
            </button>
          })}
        </div>
        {loaded && <div className="tab-group">
          <span>Tools</span>
          <button className={view.kind === 'flash' ? 'active' : ''} aria-current={view.kind === 'flash'} onClick={() => setView({ kind: 'flash' })}>FLASH Images</button>
          <button className={view.kind === 'eeprom' ? 'active' : ''} aria-current={view.kind === 'eeprom'} onClick={() => setView({ kind: 'eeprom' })}>
            EEPROM Load / Edit{pending && <i className="tab-pending" title="Edited, not yet applied to the running AVR" />}
          </button>
        </div>}
      </nav>
      <div className="panel-content">
        {view.kind === 'none' && <div className="firmware-pick">Select a firmware</div>}
        {entry && chain && <FirmwareDetails key={entry.folder} entry={entry} overrides={entryBoards}
          onOverridesChange={(overrides) => setChoices((current) => ({ ...current, [entry.folder]: overrides }))}
          loadedHere={loaded?.links.length === 1 && loaded.links[0].folder === entry.folder && loaded.lab.programs.length === entry.manifest.firmware.length && sameBoards(loaded.links[0].boards, entryBoards)}
          nothingLoaded={!loaded}
          loading={loading} onLoad={() => load(entry.folder)}
          chain={chain} onChain={() => chainTo(entry.folder)} />}
        {view.kind === 'firmware' && !entry && <div className="core-empty">No firmware folder {view.folder}.</div>}
        {view.kind === 'flash' && loaded && <div className="firmware-selection" style={{ '--columns': Math.min(3, programs.length) } as CSSProperties}>
          {programs.map((program) => <FlashImage key={program.id} program={program} folder={program.folder} source={loaded.hexSource[program.id] ?? ''} hex={loaded.hex[program.id] ?? ''}
            onReload={() => void runtime.reloadProgramHex(program.id)}
            onUpload={async (file) => runtime.setProgramHex(program.id, await file.text(), file.name)} />)}
        </div>}
        {view.kind === 'eeprom' && loaded && <div className="firmware-eeprom-tab" style={{ '--columns': Math.min(2, programs.length) } as CSSProperties}>
          {programs.map((program) => <EepromEditor key={program.id} name={`${program.name} EEPROM`} fileName={`${program.id}-eeprom`}
            value={loaded.eeprom[program.id]} onChange={(bytes) => runtime.setProgramEeprom(program.id, bytes)}
            running={runningEeprom?.[program.id] ?? null} onApply={() => runtime.applyEeprom(program.id)} />)}
        </div>}
      </div>
    </div>}
  </section>
}
