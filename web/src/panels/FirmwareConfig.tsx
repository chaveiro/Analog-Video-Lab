import { useState } from 'react'
import { EEPROM_KEY_BYTES, EEPROM_SIZE, erasedEeprom, sameBytes, type FirmwareCore } from '../avr-emulator/avrRuntime'
import { createEepromHex, parseEepromHex } from '../avr-emulator/ihex'

const EEPROM_ROW = 8

const hex2 = (value: number) => value.toString(16).padStart(2, '0').toUpperCase()
const isKeyByte = (address: number) => address < EEPROM_KEY_BYTES

/** Intel HEX text → 64 EEPROM bytes (missing bytes stay erased). */
function eepromFromHex(text: string): Uint8Array<ArrayBuffer> {
  const bytes = erasedEeprom()
  bytes.set(parseEepromHex(text).slice(0, EEPROM_SIZE))
  return bytes
}

function EepromByte({ value, onChange, label }: { value: number; onChange: (value: number) => void; label: string }) {
  const formatted = hex2(value)
  const [draft, setDraft] = useState(formatted)
  const [editing, setEditing] = useState(false)

  return <input
    className="eeprom-byte"
    aria-label={label}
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

/** Editor of one core's 64-byte EEPROM: key bytes, Intel HEX text, upload / save and apply to the running AVR. */
export function EepromEditor({ core, value, onChange, running, onApply }: {
  core: FirmwareCore
  value: Uint8Array<ArrayBuffer>
  onChange: (bytes: Uint8Array<ArrayBuffer>) => void
  /** EEPROM held by the running AVR; null when the firmware is not running. */
  running: Uint8Array | null
  onApply: () => void
}) {
  const name = core === 'encoder' ? 'Encoder EEPROM' : 'Decoder EEPROM'
  const [hexDraft, setHexDraft] = useState<string | null>(null)
  const [hexError, setHexError] = useState('')
  const pending = running !== null && !sameBytes(value, running)
  const state = running === null
    ? { className: 'idle', text: 'AVR not running · loaded on next start' }
    : pending
      ? { className: 'pending', text: 'Edited · not yet in the running AVR' }
      : { className: 'applied', text: 'In sync with the running AVR' }

  const readHex = (text: string) => {
    try {
      onChange(eepromFromHex(text))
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
    link.download = `${core}-eeprom.eep.hex`
    link.click()
    URL.revokeObjectURL(url)
  }

  return <div className="eeprom">
    <div className="eeprom-toolbar">
      <label className="eeprom-action">Upload EEPROM<input type="file" accept=".hex,.eep,.txt" onChange={async (event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) readHex(await file.text()) }} /></label>
      <button className="eeprom-action" onClick={downloadEeprom}>Save EEPROM</button>
      <span className={`eeprom-state ${state.className}`}>{state.text}</span>
      <button className="eeprom-apply" disabled={!pending} onClick={onApply} title="Write these bytes into the running AVR's EEPROM; the firmware sees them on its next EEPROM read">Apply to running AVR</button>
    </div>

    <div className="eeprom-title"><strong>{name}</strong><span>{EEPROM_SIZE} bytes</span></div>
    <p className="eeprom-legend">
      <b>K0–K{EEPROM_KEY_BYTES - 1}</b> = EEPROM 0x00–0x{hex2(EEPROM_KEY_BYTES - 1)}: the shared key, read by <code>keymix</code> on every data line
      to derive the {core === 'encoder' ? 'scrambling' : 'descrambling'} code. It must match between encoder and decoder;
      FF FF FF FF (erased) = standard mode, no key. Other bytes are not used by the firmware.
    </p>

    <div className="bytes">
      {Array.from({ length: EEPROM_SIZE / EEPROM_ROW }, (_, row) => row * EEPROM_ROW).map((rowStart) => <div className="eeprom-row" key={rowStart}>
        {[...value.slice(rowStart, rowStart + EEPROM_ROW)].map((byte, offset) => {
          const address = rowStart + offset
          const key = isKeyByte(address)
          return <div className={`eeprom-address${key ? ' key' : ''}`} key={address} title={key ? `0x${hex2(address)} · key byte K${address} (keymix)` : `0x${hex2(address)} · not used by the firmware`}>
            <span>{key ? `K${address}` : hex2(address)}</span>
            <EepromByte label={`${name} byte 0x${hex2(address)}${key ? ` (key K${address})` : ''}`} value={byte}
              onChange={(nextByte) => { const next = value.slice(); next[address] = nextByte & 0xff; onChange(next) }} />
          </div>
        })}
      </div>)}
    </div>

    <div className="eeprom-hex">
      <div className="eeprom-hex-head">
        <strong>Intel HEX</strong>
        {hexDraft !== null && <span className="eeprom-state pending">Edited text · not applied to the bytes</span>}
        <button className="eeprom-action" disabled={hexDraft === null} onClick={() => { setHexDraft(null); setHexError('') }}>Revert</button>
        <button className="eeprom-apply" disabled={hexDraft === null} onClick={() => hexDraft !== null && readHex(hexDraft)} title="Parse this Intel HEX into the 64 EEPROM bytes above">Apply HEX</button>
      </div>
      <textarea spellCheck={false} aria-label={`${name} Intel HEX`} value={hexDraft ?? createEepromHex(value)} onChange={(event) => { setHexDraft(event.target.value); setHexError('') }} />
      {hexError && <p className="eeprom-hex-error">{hexError}</p>}
    </div>
  </div>
}

/** Flash HEX of both cores: default firmware or an uploaded Intel HEX file. */
export function FirmwareSelection({ hex, onSelectDefault, onUpload }: {
  /** Selected firmware HEX per core ('' while loading). */
  hex: Record<FirmwareCore, string>
  onSelectDefault: (core: FirmwareCore) => void
  onUpload: (file: File, core: FirmwareCore) => void
}) {
  return <div className="firmware-selection">
    {(['encoder', 'decoder'] as const).map((core) => <div className="firmware-choice" key={core}>
      <div className="firmware-choice-title"><h3>{core === 'encoder' ? 'Encoder' : 'Decoder'} HEX</h3><span>{hex[core] ? 'Selected' : 'Loading'}</span></div>
      <div className="firmware-choice-actions">
        <button className="default-firmware" onClick={() => onSelectDefault(core)}>Use default {core} HEX</button>
        <label className="upload-firmware">Upload {core} HEX<input type="file" accept=".hex,.eep,.txt" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onUpload(file, core) }} /></label>
      </div>
    </div>)}
  </div>
}
