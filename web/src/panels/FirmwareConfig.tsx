import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { sameBytes } from '../avr-emulator/avrBoard'
import { createEepromHex } from '../avr-emulator/ihex'
import { eepromFromHex } from '../lab/useLabRuntime'
import type { LabProgram } from '../lab/labConfig'

/** Bytes per EEPROM row, widest first: the editor uses the widest that fits its width (4 only where 8 do not fit,
 *  e.g. two editors side by side in a narrow window, or a phone). */
const EEPROM_ROWS = [64, 32, 16, 8, 4]
/** Width of a row of `bytes` cells: the address (20 px) and 30 px cells, 3 px apart (App.css `.eeprom-row`); with
 *  ASCII, the row's text first (6 px per character at 10 px monospace, + 8 px padding, + a 3 px gap). */
const eepromRowWidth = (bytes: number, ascii: boolean) => 20 + bytes * 33 + (ascii ? bytes * 6 + 11 : 0)

const hex2 = (value: number) => value.toString(16).padStart(2, '0').toUpperCase()
/** The byte as an ASCII character: printable 0x20..0x7E as is, anything else as a dot. */
const asciiOf = (value: number) => value >= 0x20 && value <= 0x7e ? String.fromCharCode(value) : '·'

function EepromByte({ value, onChange, label }: { value: number; onChange: (value: number) => void; label: string }) {
  const formatted = hex2(value)
  const [draft, setDraft] = useState(formatted)
  const [editing, setEditing] = useState(false)

  return <input
    className="eeprom-byte"
    aria-label={label}
    title={label}
    spellCheck={false}
    value={editing ? draft : formatted}
    maxLength={2}
    onFocus={(event) => { setEditing(true); setDraft(formatted); event.currentTarget.select() }}
    onChange={(event) => {
      const next = event.target.value.replace(/[^0-9a-f]/gi, '').slice(0, 2).toUpperCase()
      setDraft(next)
      if (next.length === 2) {
        onChange(Number.parseInt(next, 16))
        event.currentTarget.select()
      }
    }}
    onBlur={() => {
      setEditing(false)
      if (/^[0-9A-F]{1}$/.test(draft)) {
        onChange(Number.parseInt(draft.padStart(2, '0'), 16))
      } else if (!/^[0-9A-F]{2}$/.test(draft)) {
        setDraft(formatted)
      }
    }}
  />
}

/** Editor of one program's EEPROM: bytes, Intel HEX text, upload / save and apply to the running AVR. */
export function EepromEditor({ name, fileName, value, onChange, running, onApply }: {
  /** Title, e.g. "Encoder EEPROM". */
  name: string
  /** Download name without extension. */
  fileName: string
  value: Uint8Array<ArrayBuffer>
  onChange: (bytes: Uint8Array<ArrayBuffer>) => void
  /** EEPROM held by the running AVR; null when the firmware is not running. */
  running: Uint8Array | null
  onApply: () => void
}) {
  const size = value.length
  const [hexDraft, setHexDraft] = useState<string | null>(null)
  const [hexError, setHexError] = useState('')
  const pending = running !== null && !sameBytes(value, running)
  /** Bytes per row (one of `EEPROM_ROWS`), as many as the editor's width holds. */
  const [perRow, setPerRow] = useState(8)
  /** Show each row's bytes as ASCII text, left of the row. */
  const [ascii, setAscii] = useState(true)
  const bytesRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = bytesRef.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      setPerRow(EEPROM_ROWS.find((bytes) => eepromRowWidth(bytes, ascii) <= width) ?? EEPROM_ROWS[EEPROM_ROWS.length - 1])
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [ascii])
  const state = running === null
    ? { className: 'idle', text: 'AVR not running · loaded on next start' }
    : pending
      ? { className: 'pending', text: 'Edited · not yet in the running AVR' }
      : { className: 'applied', text: 'In sync with the running AVR' }

  const readHex = (text: string) => {
    try {
      onChange(eepromFromHex(text, size))
      setHexDraft(null)
      setHexError('')
    } catch (error) {
      setHexError(error instanceof Error ? error.message : 'Invalid Intel HEX')
    }
  }

  const downloadEeprom = () => {
    const blob = new Blob([createEepromHex(value)], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${fileName}.eep.hex`
    link.click()
    URL.revokeObjectURL(url)
  }

  return <div className="eeprom">
    <div className="eeprom-title"><strong>{name}</strong><span>{size} bytes</span></div>

    <div className="eeprom-toolbar">
      <label className="eeprom-action">Import<input type="file" accept=".hex,.eep,.txt" onChange={async (event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) readHex(await file.text()) }} /></label>
      <button className="eeprom-action" onClick={downloadEeprom}>Export</button>
      <button className="eeprom-apply" disabled={!pending} onClick={onApply} title="Write these bytes into the running AVR's EEPROM; the firmware sees them on its next EEPROM read">Apply to running AVR</button>
      <button className="eeprom-action eeprom-ascii" aria-pressed={ascii} onClick={() => setAscii(!ascii)}
        title={ascii ? 'Hide the ASCII text of each row' : 'Show the ASCII text of each row'}>ASCII</button>
      <span className={`eeprom-state ${state.className}`}>{state.text}</span>
    </div>

    <div className={ascii ? 'bytes with-ascii' : 'bytes'} ref={bytesRef} style={{ '--bytes': perRow } as CSSProperties}>
      {Array.from({ length: Math.ceil(size / perRow) }, (_, row) => row * perRow).map((rowStart) => <div className="eeprom-row" key={rowStart}>
        {ascii && <span className="eeprom-ascii-text" aria-hidden="true">{[...value.slice(rowStart, rowStart + perRow)].map(asciiOf).join('')}</span>}
        <span className="eeprom-row-address">{hex2(rowStart)}</span>
        {[...value.slice(rowStart, rowStart + perRow)].map((byte, offset) => {
          const address = rowStart + offset
          return <EepromByte key={address} label={`${name} byte 0x${hex2(address)}`} value={byte}
            onChange={(nextByte) => { const next = value.slice(); next[address] = nextByte & 0xff; onChange(next) }} />
        })}
      </div>)}
    </div>

    <details className="eeprom-hex">
      <summary>
        <strong>Intel HEX</strong>
        {hexDraft !== null && <span className="eeprom-state pending">Edited text · not applied to the bytes</span>}
      </summary>
      <div className="eeprom-hex-head">
        <button className="eeprom-action" disabled={hexDraft === null} onClick={() => { setHexDraft(null); setHexError('') }}>Revert</button>
        <button className="eeprom-apply" disabled={hexDraft === null} onClick={() => hexDraft !== null && readHex(hexDraft)} title={`Parse this Intel HEX into the ${size} EEPROM bytes above`}>Apply HEX</button>
      </div>
      <textarea spellCheck={false} aria-label={`${name} Intel HEX`} value={hexDraft ?? createEepromHex(value)} onChange={(event) => { setHexDraft(event.target.value); setHexError('') }} />
    </details>
    {hexError && <p className="eeprom-hex-error">{hexError}</p>}
  </div>
}

/** Flash image of one program: the file named in firmware.json, or an uploaded Intel HEX. */
export function FlashImage({ program, source, hex, folder, onReload, onUpload }: {
  program: LabProgram
  /** Where the image in use came from. */
  source: string
  /** The Intel HEX in use (what the board runs), for download. */
  hex: string
  folder: string
  onReload: () => void
  onUpload: (file: File) => void
}) {
  const fromManifest = source === program.manifest.hex
  const downloadHex = () => {
    const url = URL.createObjectURL(new Blob([hex], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = source.split(/[\\/]/).pop() || `${program.id}.hex`
    link.click()
    URL.revokeObjectURL(url)
  }
  return <div className="firmware-choice">
    <div className="firmware-choice-title"><h3>{program.name}</h3><span>{program.manifest.mcu} · {program.mcu?.flashWords ?? '?'} words</span></div>
    <p className="firmware-choice-source" title={fromManifest ? `firmware/${folder}/${source}` : source}>{fromManifest ? <>firmware/{folder}/<b>{source}</b></> : <>Uploaded <b>{source}</b></>}</p>
    <div className="firmware-choice-actions">
      <button className="default-firmware" disabled={fromManifest} onClick={onReload} title={`Use ${program.manifest.hex} from firmware.json`}>Use {program.manifest.hex}</button>
      <label className="upload-firmware">Import HEX<input type="file" accept=".hex,.eep,.txt" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onUpload(file) }} /></label>
      <button className="upload-firmware" disabled={!hex} onClick={downloadHex} title={`Download the Intel HEX ${program.name} runs (${source})`}>Export HEX</button>
    </div>
  </div>
}
