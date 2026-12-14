---
name: analog-video-lab
description: "Use when developing the Analog Video Lab web app (web/): a browser PAL / NTSC signal laboratory that loads any firmware.json / board.json from the repository and runs up to five AVR emulators in real time. Covers the config-driven, board-agnostic design (registries of MCU profiles, board drivers, video drivers, audio drivers, keymap drivers / virtual joystick keys), manifest discovery and validation, the AVR board runtime (profiles, timers, EEPROM, board driver outputs, event log), worker architecture and protocol, signal chains (source / none / tvN / program inputs, tvN outputs), the composite video drivers PAL / NTSC (mux signal model, TV receiver model, composite receiver for generator boards, chains of boards of several standards), audio playback (worklet chains, generator audio), TV screens, scope, Firmware and MCU Emulator panels, Documentation / About panels, sources (test cards, images, files, HLS, M3U via sources.json), performance and Docker / Pages deployment. For adding or documenting a board or firmware project use the avl-board-firmware skill."
---

# Analog Video Lab (web)

## Principle: configuration-driven, board-agnostic

- The lab has **no code for any particular board or firmware**. It discovers every `hardware/*/board.json` and
  `firmware/*/firmware.json` (and the images they name) at build time and runs any of them. What a manifest may use
  is whatever the registries support:
  - MCU profiles (`emulator/mcu.ts`, firmware.json `mcu`): `AT90S1200`, `ATmega88`, `ATmega16`, `ATmega168`;
  - board drivers (`drivers/board/boardDrivers.ts`, board.json `boardDriver`): `mux-4051`, `dac-phasor`, `dac-avr-ntsc`, `dac-avga` (RGBI outputs + raw sync pins),
    `resistor-sum` (pins through board.json pin `ohms` into 75R; `seriesResistors`: a handled pin without `ohms` warns);
  - video drivers (`drivers/video/videoDrivers.ts`, `videoDriver`): `pal`, `ntsc` (the AVR NTSC board), `avga` (RGB monitor
    with recovered sync timing; RGB is not composite); `vga` is a placeholder (`PLANNED_VIDEO_DRIVERS`: a board naming it gets
    the error "Video driver vga (...) is not implemented yet");
  - audio drivers (`drivers/audio/audioDrivers.ts`, `audioDriver`): `none`, `spectralInversion-cv11`,
    `spectralInversion-v6`, `r2rDac-phasor` (Phasor, AVR TV Game, AVGA);
  - keymap drivers (`drivers/keymap/keymapDrivers.ts`, board.json `keymapDriver`, default `none`): `buttons-to-gnd`
    (signals `button<Name>`); firmware.json `keymap` (port → joystick control `up down left right a b start select`)
    and `keys` (control → `KeyboardEvent.code`; defaults `DEFAULT_KEYS`: arrows, KeyZ, KeyX, Enter, ShiftRight).
    `resolveLab` → `LabProgram.keymap` (`KeymapPin`: port, bit, control index) / `keys` (code → control);
    `RuntimeProgram.keymap` → `avrBoard` hooks PINx of those ports (`pinLevel(pressed, pullUp)`; an output pin reads
    its latch). UI: `useJoystickKeys(lab, setControls)` (window keydown / keyup, skips form fields, sliders and
    Ctrl / Alt / Meta, `preventDefault` on mapped keys, releases on blur) → labWorker `controls` (bits) → every
    boardWorker `controls` (also sent to boards created later) → `board.setControls`. The touch joystick panel
    (planned) must post the same control bits. Firmware card and MCU Emulator header list the keys (`keyLabel`);
  - inputs `source`, `none`, `tv1`..`tv5` or a program id; outputs `tv1`..`tv5`; 1–5 programs.
- Never add a special case for one firmware or board: extend a registry with a generic profile or driver (the
  `avl-board-firmware` skill says when). Names, titles, signals and descriptions shown in the UI come only from the
  manifests. The only firmware name in code is the default to load first (`DEFAULT_FIRMWARE` =
  `v41-encoder+decoder`, falling back to the first folder). Page links live in `pageLink.ts` (URL hash, read once at load; `' '` read back as `'+'`): `firmware` (folder or comma chain; started at once), `boards` (`link:program:board`), `order` (the programs left in the chain after dragging / × of TV screens, in screen order; none = as wired), `open` (firmware, emulator|mcu, scope, source, documentation|docs, about, all, none; `linkShows`), `closed`, `view` (`id:tv|raw-color|bw`), `audio`, `source`, `layout`, `fps` (read only: Copy link leaves it out). Any of them puts the page in `LINK_MODE`: nothing read from or written to localStorage (`useStoredFlag`, stored firmware / source / audible are skipped), app defaults for what the link omits. `pageLink(setup)` builds the link for ☰ **Copy link** (no `blob:` sources, no running state; an unloaded Source TV (`!sourceActive`) gives no `source=` and is never the `audio=` panel; a link without `source=` loads none: `loadDefaultSource` takes only `LINK_SOURCE` in `LINK_MODE`, never the first preset). Unknown firmware -> status message, then the default firmware.
- TV screen reorder (`App.tsx` `tvHandle` / `tvDropZone`, `useLabRuntime.reorderScreens`): drag a TV header onto the left / right half of another TV; `linearOrder` (`labConfig.ts`) rewires all programs as one chain source -> TV1 -> TV2 ... (input `none` kept) and renumbers outputs; the lab is rebuilt from `chainEntry(links)` keeping `hex` / `eeprom`. Stored with the firmware (`StoredFirmware.order`, written on every move / × and load; a reload loads the chain with it, falling back to the firmware's wiring if it no longer fits) and in Copy link `order=`. A TV's × = `useLabRuntime.removeScreen` (`order` without it: `LoadedFirmware.order` is the complete list of the programs left, in screen order, or null = as wired; `arrangeChain(entry, order)` → `linearOrder` keeps only the listed ones; chaining appends the new firmware's programs, `orderWithLastLink`; last screen's × unloads the firmware (`loaded` null, worker stopped; stored as `NO_FIRMWARE` `{folder: 'none'}`: the page opens without firmware, no default); reloading the firmware restores); toolbar TV buttons only hide / show (`closedTvs`). The video row moves by its ⠿ grip (`VideoPanel` `grip`).
- Boards of several standards in one chain (e.g. avr-ntsc → overlay on V41): `resolveLab` warns, does not block.
  `lab.videoDriver` = the source-side board's standard = the shared time axis (labWorker / labRuntime steps, the
  scope, the Source TV model, audio controls). `RuntimeProgram.videoDriver` + `views` (`labStandards(lab)` minus its
  own): `createBoard(config, axis)` runs the board on its own driver and converts at its edges by
  `toOwn = own.cyclesPerSecond / axis.cyclesPerSecond` (run until / length, `feedInput` cycles, `takeWrites` cycles,
  `time()`, snapshot `at` / `time`, audio `at`; 1 on the lab's standard: bit-exact). `BoardSnapshot.views[name]` =
  its timeline on another standard's axis (`events.timeline(at, frame / scale)` then `scaleTimeline`; clock / seam
  scaled). renderWorker draws a screen's chain with `views[id][view.driver] ?? timelines[id]`; App passes each screen
  its program's driver, the scope uses `chainTimelines(snapshot, program, lab standard)`. Sources per board standard:
  `sourceOn(source, from, to)` (`foreignSource.ts`: raster rescaled with `rasterFor`, encoded frame resampled) in
  labWorker (`boardSource(name)`, cached per standard) and labRuntime; renderWorker rescales the model raster.
  labWorker ignores a model raster not on the lab's raster (`source` message: the frame last sampled for another
  standard's encoder, posted as Model is picked) and the boards keep their source until the next frame; `rasterFor`
  never reads past the rows it is given.
  Regression `mixed/` keys.
- Live rewiring (no emulator reset): reorder, remove and Add to chain go through `useLabRuntime.rewire(next)` -> labWorker `rewire` request with the new `runtimePrograms`. labWorker applies it between steps (`pendingRewire`: no new step until `steps` is empty): kept board workers get boardWorker `rewire` (`Board.setInputStages`, the `VideoInput` class in avrBoard.ts holding the upstream stages; stages restart as plain video until the new upstream switches arrive), new ones are created (`createBoardWorker`, running if any board runs; a new board skips the time before it like a paused one), removed ones terminated with their renderer port. Program ids are stable across these changes (chainEntry only renames later links), so boards are matched by id; TV panels are keyed by program id. Only Load firmware / page load resets the emulators (`loadChain`). `EVENT_HISTORY_FRAMES` = 8: upstream boards may run chain depth + 2 steps (each up to a frame) ahead of the snapshot time.
- Unsupported configurations are reported, not guessed: the Firmware Loader panel shows every pin / signal check, and
  errors (unknown MCU, board, driver, invalid inputs / outputs, more than five programs) block loading.

## Repository and documentation

- Repository: <https://github.com/chaveiro/Analog-Video-Lab>. Published image:
  `ghcr.io/chaveiro/analog-video-lab`; site <https://chaveiro.github.io/Analog-Video-Lab/>.
- Layout: `web/` (the lab), `hardware/<board>/` and `firmware/<folder>/` (manifests, READMEs, sources, images:
  see the `avl-board-firmware` skill), `docs/img/` (README screenshot `analog-video-lab.png`), `deployment/` (Docker).
- Docs to keep in sync with lab changes: root `README.md` (project, lab features, Docker one-liner; navigation to
  `firmware/README.md` and `hardware/README.md`), `web/README.md` (developer documentation with Mermaid diagrams:
  signal chain, supported configurations, threads, per-frame sequence, worker protocol, emulation, drivers, signal
  model, sources, code map), `deployment/README.md`, this skill and `avl-board-firmware` (its supported-configuration
  table) when a profile or driver is added.

## Authority

- Real firmware executed on the emulated AVR (avr8js) is the source of truth for firmware behaviour; its only
  inputs are the simulated source PAL raster and the analog signals the drivers derive from it.
- Never claim real PAL / analog hardware equivalence where only AVR8js and a software waveform model exist.

## Signal pipeline

Every chain is explicit and directional; nothing downstream of the source is drawn from the source picture:

```text
Static image or decoded media frame
  -> 625-line PAL raster (video driver)
  -> clean composite source signal
  -> board 1 video input (comparator / digital inputs)  -> firmware 1 -> board driver output (mux timeline)
  -> board 2 video input (the composite through board 1) -> firmware 2 -> board driver output
  -> ...                                                  -> TV screen raster + scope trace per program
```

A board whose board driver is a `generator` (`input: "none"`, e.g. `dac-phasor`) makes its own composite:

```text
firmware port writes + timer outputs -> board driver (DAC levels, level pairs)
  -> composite timeline (snapshot: generator, clock, seam) -> TV receiver -> TV raster
     (screen view `decoding`: 'model' = modelReceiver (spans, default) | 'exact' = compositeReceiver (sampled))
  -> scope trace (signalAt over the same timeline)
```

- A program's chain is the list of programs upstream of it (source first); its screen and trace are the clean
  composite through every chain stage, then its own. Never short-cut a stage or hard-code an output image.
- Stages after a generator apply their mux on its composite.
- Generator screens (`lab/labConfig.ts` `generatedPath`: a board driver with `generator` on the path) have a
  **Model / PAL** (NTSC) button (`PanelView.decoding`, default `'model'`, page link `view=<id>:tv-color-exact`,
  render worker `RenderView.decoding` -> `drawFrame(..., key, decoding)`; the driver's default is `'exact'`, so
  existing callers and regression keys keep the sampled receiver; the model ones are keyed `... model`). Mux-only
  chains ignore it (they follow the Source TV's Model / PAL / NTSC).
- Model receiver (`composite/modelReceiver.ts`): `chainSpans.ts` turns the generator timeline (unwrapped from the
  seam, `first` = seam − frame) and the later stages into spans {level, re, im} (`spanOf` per output code: DC levels,
  `levelPair` / `levelWave` Fourier component at the subcarrier when the period is a whole number of subcarrier
  periods; the subcarrier is the generator's own when `clock.period` × 4 is within 0.1 % of the standard's: the
  Phasor's crystal differs, the nominal one turned the hue at the seam); syncs from span levels (pulses < 1 µs
  ignored, gaps < 0.5 µs joined); `spanWindow.ts` prefix integrals (P, CQ = ∫ level e^(−jωt), CZ = ∫ Z) give exact
  windows (burst gate 7 periods; pixels one period, `rowWindows` incremental, a window inside one span is that span);
  colour frames draw windows (the Phasor's carrier is DC switching at 4 fsc: span by span it showed as grey stripes)
  with the PAL delay line (previous line's row of windows cached, rows split at line syncs in raw view so each pixel
  uses its own line's V switch); frames without burst draw raw spans (sharp). Shares `frameLock.ts` (fieldsOf,
  holdFields, forEachRow, nearestLine) and `receiverCommon.ts` with the exact receiver. A new generator board output
  code needs a `spanOf` case. VM: TV Game 6 ms (exact 20–50), Phasor / Phasor→overlay / AVR NTSC 11–15 ms (exact
  25–45), decode included.

## Code map (`web/src`)

Folders are layers, lowest first: `core` → `drivers/{board,video,audio,keymap}` → `emulator` → `runtime` (workers,
labRuntime, audio worklet) → `lab` / `source` → `panels` → `app`; a module imports only its own layer or lower ones
(`tests/layers.mjs`, first step of `npm test`; a new folder needs a layer there). Shared types go down to the lower
layer; what a lower layer needs from a higher one is injected (e.g. `FirmwareStore` into `useLabRuntime`). The call flow
of a firmware load and the driver selection are diagrams in web/README.md "Loading a firmware: call flow".

| File | Role |
|---|---|
| `lab/manifests.ts` | Build-time discovery (`import.meta.glob`) of `firmware/*/firmware.json`, `hardware/*/board.json` and the firmware images (`firmware/*/**/*.hex`, lazy `?raw` chunks, loaded from the paths in firmware.json, subfolders allowed; nothing under `web/public`). Manifest types. Default firmware `v41-encoder+decoder`. |
| `lab/labConfig.ts` | `resolveLab(entry, boardOverrides)`: programs (≤ 5) with board, MCU profile, chain (upstream program ids, source first; `input` `source` or `none` = no upstream), wiring, checks (pins firmware vs board vs MCU, board signals vs emulator / board / audio driver, mux codes, ids / inputs / outputs / drivers, planned video drivers). `runtimePrograms`, `chainTimelines`, `formatClock`. |
| `lab/firmwareChain.ts`, `lab/boardChecks.ts` | Split out of `labConfig.ts`: `chainEntry`, `linearOrder`, `arrangeChain`, `orderWithLastLink`, `resolveChain` (several folders as one chain, TV order); `checkPins`, `checkSignals`, `checkKeymap` with `Severity` / `Issue` / `PinCheck` / `SignalCheck` (the Firmware Loader's checks). |
| `lab/wiring.ts`, `drivers/board/boardWiring.ts` | `BoardWiring` / `PortBit` / `MuxChannelWiring` types live with the board driver contract (`drivers/board/boardWiring.ts`: drivers and emulator use them); `boardWiring(board, audioControls)` (lab): board.json → plain-data wiring (board driver name, port pin → signal, input pins, mux select port bits, channel → output code via `muxInputCode` + DAC, VCXO pull, audio control bits). |
| `core/` | The lowest layer, no dependencies: `math.ts` (`clamp`, `round`), `signals.ts` (`SignalRole`, `SignalSupport`: the roles every driver family declares), `ports.ts` (`parsePortPin`). |
| `lab/signals.ts` | `EMULATOR_SIGNALS` (crystalIn / crystalOut / vcxoPull). |
| `drivers/board/boardDriver.ts`, `mux4051.ts`, `dacPhasor.ts`, `dacAvrNtsc.ts`, `dacAvga.ts`, `avgaOutput.ts` (AVGA output vocabulary: code, RGBI luma, voltage as composite; `boardOutput.ts` only delegates), `boardDrivers.ts` | Board driver contract (`create(wiring, mcu)` → `BoardOutput`: `active`, `watchedPorts`, optional `watchedDdrs` (DDR writes recorded: pins switched driven / input), `watchesTimers`, optional `edgePins` (timer pins recorded at every edge, e.g. a PWM sync), `writeDelayCycles`, `output(state)`: code / level / level2 / period / duty / origin / slots / wave in CPU cycles, `channel()`; `BoardMcu` gives `ports`, `ddr(index)`, `wave(pin)`, `cycle()` (the CPU cycle the output is taken at); `generator` = output never depends on the video input; `signals`; optional `comparator(plus, minus, levels)` / `digitalInput(signal, levels)` → `InputSlicer` against the video driver's `levels`), the drivers (`mux-4051`: board.json mux input names → output codes (`muxInputCode`), select lines → the channel's code / `levelDac` volts / `open`, sync slicer comparator, `syncLine` / `whiteLevel` (90 % white) inputs, observed outputs; `dac-phasor`: two nibble R-2R DACs into diode-gated emitter followers picked by Timer1 OC1A / OC1B → `levelPair`; circuit values in `hardware/phasor/README.md`), registry by board.json `boardDriver`. |
| `drivers/board/boardOutput.ts`, `outputTimeline.ts` | The board vocabulary the video driver reads: `OUTPUT` codes (video, black, invertedBurst, invertedVideo, sync, levelDac, open, levelPair, levelWave), `VideoLevels` / `StageLevels`, the one stage rule (`isFixedOutput` / `fixedVoltage` / `isInvertingOutput` / `mirroredVoltage` / `stageVoltage`) and `levelPairAt`; output timelines (`OutputTimeline`, `OutputChain`, `EMPTY_TIMELINE`, `switchIndexAt`, `pairLevelAt`, `chainOutputAt`, `lastGeneratorStage`). |
| `lab/useLabRuntime.ts` | Hook: load a firmware (images from firmware.json; remembered through the `FirmwareStore` the app passes in), drive `labWorker.ts`, snapshots, run state, flash / EEPROM per program. |
| `drivers/video/videoDriver.ts`, `videoDrivers.ts` | Driver contract (`VideoStandardDriver`: `cyclesPerSecond`, raster, positions, `drawFrame(chain, key)` → `ReceiverLock` {vertical, notes}; optional `composite`: `CompositeSignalModel` = `levels`, `lineZones`, `signalAt(chain, line, u, pixels, source: SourceSignal)`, `inputVoltageAtCycle(source: SourceInput, ...)`, `encode(pixels, colorMode)` – scope and board video inputs need it, `isCompositeDriver`; `SourceSignal` = `'model' | ColorMode` (the encoder's), `SourceInput` = { pixels, encoded } (`NO_SOURCE`); `drawFrame(ctx, chain, source: SourceInput, displayMode, colorMode, key, decoding?: TvDecoding)`: a chain without generator on an `encoded` source is decoded by the composite receiver (the driver never encodes for a screen: the frame comes from the page's source encoder); view / sample types; `PlannedVideoDriver`) and the registry by board.json `videoDriver` (`VIDEO_DRIVERS`, `PLANNED_VIDEO_DRIVERS`). |
| `drivers/video/composite/` | Composite machinery on a `CompositeStandard` (pure data: timing, levels, field sync, colour, `receiver` = what a real TV accepts; every duration is a `Duration` `{ us, tolerance? }` (line zones `LineZoneTiming`, `equalizingPulse`, `broadPulse`): the standard's tolerance sits next to the value it applies to, read only by the compliance check; pulses per field sync come from the sequences, `timing.fieldSyncPulses`): `compositeTiming` (time axis, zones, line classes, `inSync` / `inSyncSince`, `lineSyncUs`, `levels` with the sync slice, `CLEAN` parts + `cleanPart` / `cleanPartAt`), `compositeRaster` (raster / screen rows), `compositeSignal` (the one clean-composite model `cleanVoltage`, or the encoder's samples for an encoder `SourceSignal`; stages on samples via the board stage helpers, `signalAt`, `inputVoltageAtCycle` (an `encoded` frame wins: sample `floor(cycle · 1135 / 640)`), `encode` (null pixels = mid-grey raster); the model burst = `timing.burstVoltage`, the encoder's), `compositeEncoder` (studio encoder, BT.1700 Table 1: Y' Kaiser-windowed sinc resampler flat to `encoder.lumaMHz` 6 MHz, 40 dB stopband from the raster image (18 taps); U' / V' Gaussian −3 dB at `encoder.chromaMHz` 1.3 MHz (10 taps); C = U' sin ± V' cos on the 4 fsc grid (one term per sample), +V on odd lines; burst at ±`colour.burstPhaseDeg` 135°; Y + C added (S-Video style, no notch); B&W = Y' only, no burst; structure per colour mode built once, picture lines filtered sample-major, each sample's taps in two accumulator chains (even / odd), `pictureRange` folded into the weights (direct R'G'B' kernels would be 3 × 18 multiply-adds a sample instead of 18 + 10: slower); `sampleAt` = the frame's sample without encoding (the same `pictureVoltage`: regression checks equality); ~50 ms colour / 33 ms B&W per frame on the VM), `syncSeparator` (one sync separator for both TV screens: `classify`, `fieldSyncs` with pre / post equalizing counts, `fieldSpacingHolds`, `compliance`), `muxSync` + `muxRenderer` (TV of chains on the source: sync map, H per line / AFC, picture from the source raster; clean rows cached per line pattern), `compositeReceiver` (TV of generator chains and of any chain on the encoded source (`ReceiverHead` = { generator } | { encoded }: the encoded frame is copied on the nominal grid, rotated to start `ENCODED_START_LINES` 9.25 after a field sync (VBI: no sync group or picture line split; found on the first decode and kept per key; the frame repeats, so picture ranges and line prediction wrap), then every chain stage applied); per-line clamp = back porch over the samples within `PORCH_RANGE_V` 0.25 V of tip + sync depth (V41 decoder puts 1.0 V / 0 V pulses there); a burst the nominal gate misses (V41 decoder syncs 2.4 µs early) is searched over 5 µs after the sync (Phasor unchanged): 4fsc sampling on the board clock, seam-aware fields, progressive = line-doubled, burst-locked U / V, burst gate of 8 cycles after each sync's trailing edge (centred on the standard's burst; a longer fixed window under-read the Phasor's early 10-cycle burst and ACC over-saturated), ACC, no luma AGC, luma notch, U / V low-pass ~1 MHz at half rate ([1 4 6 4 1] / 16 + interpolation; removes edge rainbow fringes), delay line when `alternatingV`; identical rows copied in drawFrame), `verticalHold` (picture roll, shared), `compositeDriver` (`createCompositeDriver(standard)`). |
| `drivers/video/avga/` | `avgaDriver.ts` (RGB monitor: multiscan raster from the measured lines, `format` label, extra half-line pulse of the 2nd field not a line, Raw view delegates to the PAL or NTSC driver, by line time, and returns `compositeView`), `avgaSync.ts` (sync pulses, `avgaPalCompatible`, `avgaRetimed`: scale the time axis about the stage seam for the PAL / NTSC view, applied by `compositeDriver` to the AVGA stage and every stage after it), `avgaChannels.ts` (optional R/G/B/sync scope traces) |
| `drivers/video/pal/`, `ntsc/`, `vga/` | `palStandard.ts` (every PAL number, each with its ITU-R BT.1700 Part B table / figure reference: `docs/BT.1700 PAL Specification.pdf`; the tolerances next to each value), `palDriver.ts` = `createCompositeDriver(PAL)`; `ntscStandard.ts` (NTSC-M, SMPTE 170M: 525 lines, 30000/1001 frames, `ticksPerUs` 315/22 = 4 fsc so 910 ticks = 910 samples a line, 7.5 IRE set-up, burst 180°, no V switch, field sync 6 + 6 + 6 half lines from line 4, 720×480, raster pixel aspect 32:27; U / V with one 1.3 MHz bandwidth for I / Q), `ntscDriver.ts` = `createCompositeDriver(NTSC)`; VGA placeholder. Standard-neutral rules the NTSC work added to the shared code (all no-ops for PAL): `compositeTiming` rounds `lineCycles` (µs × ticks a µs is a float a hair off 910); the receiver clamps on blanking and adds `black − blanking` (set-up) for picture black, counts picture lines from `fieldSyncSequence[0][0]` (PAL 1, NTSC 4), and ends its burst search at the active line (`min(5 µs, back porch)`); displays round frame rate / line length and the standard notes' tolerances (`math.round`); `encodedRotation` anchors a repeating encoded frame on the first field's sync (+ 9.25 lines), so the frame's own end, where a repeated frame's subcarrier jumps (NTSC ½ cycle, PAL ¾), falls after both pictures (anchored on field 2, one field's chroma inverted against the mean-burst reference: alternate rows in complementary hues); the regression asserts a frame rotated by 20 lines decodes identically. |
| `drivers/audio/audioDriver.ts`, `spectralInversion-cv11.ts`, `spectralInversion-v6.ts`, `r2rDac-phasor.ts`, `rcCharge.ts`, `audioDrivers.ts`, `audioStage.ts`, `runtime/audioWorklet.ts` | Audio driver contract (controls, signals, optional `generator`, `createProcessor()` → `step(from, to, duration, ends, bits, count, out)`: control segments at exact times, out = end + mean), the drivers (circuit models documented in their boards' READMEs), the shared exact RC charge, registry by board.json `audioDriver` name (`none`); the AudioWorklet (`lab-audio-chain`, one per TV screen) running the source audio through every program on the screen's path; `lab/useLabAudio.ts` builds the Web Audio graph and posts each board's controls per snapshot (see [Audio playback](#audio-playback)). |
| `emulator/mcu.ts` | MCU profiles by firmware.json `mcu` (today AT90S1200, ATmega88, ATmega16, ATmega168; Timer1 `interrupts` and `sleep` where modelled): flash / SRAM / EEPROM sizes (`eearh`), ports, comparator pins, I/O addresses, `ioEnd` cleared at reset, Timer0 (overflow, optional CTC compare), optional Timer1 (OC1A / OC1B), watchdog base, interrupt / EEPROM timing. |
| `emulator/avrBoard.ts`, `eventLog.ts`, `ihex.ts`, `eeprom.ts` (`erasedEeprom`, `eepromFromHex`, `sameBytes`) | `createBoard(BoardConfig, driver)`: avr8js core with the profile's timing (Timer0 mode cached by its register hooks; Timer1 PWM waveforms from registers with TEMP 16-bit writes, TCNT1 write phase = end of the 2-cycle store), the board driver's output recorded on watched port / timer writes (`levelPair` period and origin converted to source time, `writeDelayCycles` after the OUT), VCXO, audio controls, comparator / digital inputs from the board driver against the video driver's `levels`, upstream replay (`VideoInput`; a `levelPair` passes on as its mean), history in `EventLog` typed columns (frame timeline = rotation, no sort; at the seam (`at` mod frame) the output in force one frame earlier is added as a switch when it differs from the newest one: else the newest frame's output ran on into the older part, and on V41 lines whose inversion changes per field a snapshot taken mid-frame showed a short white / negative segment on one random line), snapshots (generator timelines add `generator`, `clock` {period, origin}, `seam`). Intel HEX parsing. |
| `runtime/labRuntime.ts` | `createLabRuntime(programs, driver)`: every board in one thread (headless parity checks); `LabSnapshot`, `RuntimeProgram`, `RunState`. |
| `runtime/labWorker.ts` | Firmware worker: real-time loop, dispatches each step to a board once its upstream boards finished it, pairs all boards at the last completed step, feeds render ports. `BoardConfig.feeds` (start; `rewire` sends it too; labRuntime the same): only a board some program's `chain` includes collects output switches for `takeWrites` (a lone Phasor skipped ~10% emulation; bit-exact). Source: `source` message {pixels, signal}; model → boards get the raster; encoder → boards get the page source encoder's frame of the current signal and driver (`encoder` port, `EncodedFrame`; the last one kept in `encodedFrame` so a frame arriving before its `source` message still applies; `setBoardSource`, copies; `start` carries the current one). |
| `runtime/boardWorker.ts` | One board per worker (one per program); source as `SourceBuffers` {pixels, encoded}. |
| `runtime/renderWorker.ts` | One per TV screen: draws its chain (program ids from the source) on an OffscreenCanvas; skips drawing while the panel's `IntersectionObserver` reports it off screen (`visible` message). The Source TV on PAL has one (screen `source`, empty chain, no channel / timelines: draws on source / view messages); `view.signal`. Every render worker subscribes to the page's source encoder (`encoder` port, subscriber `screen:<id>`) and draws an encoder signal only with its frame of that colour mode and driver (`sourceOf`; none yet: no draw). Lock to the UI: a vertical change at once, changed notes at most every `NOTES_INTERVAL_MS` 1 s (they can differ every frame: ~25 panel re-renders/s before); `ScreenCanvas` sets state only on lock changes. With an encoder signal no raster goes to the render workers or the firmware worker (`postSource` sends `pixels: null`; the model is re-sent on the signal change); a `source` message redraws only `model` views. A draw whose lock has `vertical === false` arms `rollTimer`
(`ROLL_REDRAW_MS` 40): with no new data (all boards paused on a still image) the rolling picture is drawn again (roll
is time-based in `verticalHold`); any draw re-arms or clears it. Receiver: missed bursts searched only if ≥ `MIN_BURST_LINES` at the gates or a `SEARCH_PROBE` (every 8th missed line) finds one (B&W gates 5.5 → 1 ms); chroma in two passes (demod with per-line parity, then low-pass + delay + interpolation with registers; bit-exact). Decode phases (ms, VM, colour): sample+syncs 2.7, luma 5.5, gates 0.8, chroma 9.5; draw 7. |
| `runtime/encoderWorker.ts`, `lab/useSourceEncoder.ts` | The page's source encoder: App calls `encode(driver, pixels, colorMode)` on every source frame while the signal is not `model`; one request in flight, the latest frame waits (`EncoderDone` paces it). Subscribers (`subscribe` id + port / `unsubscribe`: the firmware worker `firmware`, every screen `screen:<id>`) each get a copy of every `EncodedFrame` {driver, colorMode, frame}; a new subscriber gets the last one at once. One encode per source frame for the whole page (was one per screen + one for the boards). |
| `source/videoSource.ts`, `sourceRaster.ts`, `media.ts` | Source handling: hls.js / native playback, `sources.json` + M3U playlists, still images, FFmpeg WASM conversion. |
| `app/App.tsx` + hooks | `App.tsx`: TV screens (one per program, by tvN) and their show / hide state, scope traces, toolbar (TV buttons), ☰ Copy link, page-link set-up (from `pageLink.ts`), panel layout. Its state lives in `useSourceMedia` (presets, link / file, player, frame sampling on the source raster, autoplay / ☰ Sound), `useAudible` (heard panels per firmware, sound hint), `useSectionDrag` (section order, drop slots, `chrome`), `useTvDrag` (TV reorder → `lab.reorderScreens`), `storage.ts` (`useStoredFlag`, last source, heard panels); `AppMenu.tsx` (☰ items), `SourceControls.tsx` (Select source rows). |
| `main.tsx`, `app/App.css`, `index.css` | React entry; all lab styles (`App.css`; `index.css` = base / template defaults). |
| `panels/` | `VideoPanel` (Source TV or a TV screen, Lost Sync countdown; warning sign states; `ScreenCanvas` = a render-worker screen, `onConnect` only for firmware outputs; Source TV `SourceViewToggles`: `PAL` button (`.inactive` = dimmed while the signal model is on) with Color / B&W on its left while on; a playing video source always gets an Audio / Muted button (`panelAudio(SOURCE)`, else ☰ Sound `soundOn`)), `sourceView.ts` (`SourceView` {encoded, colorMode} → `sourceSignalOf`; App state, session only), screen shape: `ScreenAspect` '4:3' | '16:9' per VideoPanel (local state, session only; `AspectButton` left of Color in `PanelViewToggles` / `SourceViewToggles`; the Source TV takes `nearestAspect` of its media on load (img natural size, video `loadedmetadata`; the still image stays mounted `hidden` in PAL mode for that); section style `--screen-ratio` drives `.screen` aspect-ratio, the panel width rule and full screen; pictures `object-fit: fill` (the raster stretched to the screen: 16:9 = anamorphic); `RasterCursor` viewBox from the ratio), `ScopePanel` (dynamic traces; `signal`), `FirmwarePanel` (+ `FirmwareConfig`: flash image card, EEPROM editor), `FirmwareEmulatorPanel` (+ `FirmwareStatus`), `DocumentationPanel` (+ `Markdown.tsx`, `markdownParse.ts`), `AboutPanel`, `panelChrome`. |
| `source/SourcePresetSelect.tsx` | Memoized preset dropdown (about a thousand entries). |
| `drivers/video/foreignSource.ts` | Another standard's encoded source on the boards' time base: `foreignSource(from, to)`, `foreignIndex`, `resampleForeign`, `encodedFrameFor`, `rasterFor` (raster on another raster), `sourceOn` (a `SourceInput` on another standard) (labWorker, renderWorker, scope `foreign`). |
| `lab/uiRate.ts` | UI refresh rate relative to the standard (`'field'` / `'frame'` / fixed; `uiRateFps`, `uiRateOf` for the link's `fps`). |
| `lab/firmwareStore.ts`, `app/pageLink.ts` | `createFirmwareStore(enabled)` → `FirmwareStore` {read, write, writeChain} (localStorage `analog-video-lab:firmware`); App creates it with `!LINK_MODE` and passes it to `useLabRuntime` (lab never imports app/). `pageLink.ts`: the page link. |
| `scripts/make-test-cards.mjs` | Generates the test cards (`npm run test-cards`). |

## Sources

- Presets come from `web/public/config/sources.json` (served from `public/`, editable without a rebuild):
  `sources` (videos, HLS streams, still images; urls absolute or site-relative) and `playlists` (M3U / M3U8
  channel lists, fetched and read as they are, grouped by `group-title`).
- The **first `sources` entry is the default picture**, loaded exactly as if picked in the dropdown, unless ☰
  **Auto-load source** is off (`autoLoad`); a link loaded before in this browser (preset or typed, not a file:
  local storage `analog-video-lab:source`, saved by `setSourceLink`) opens instead. There is no
  built-in test card in the driver; with no source the Source TV panel shows NO SOURCE.
- ☰ **Auto-start emulators** (`autoStart`) starts the loaded firmware's programs once per page load, when the
  firmware (the one remembered in `analog-video-lab:firmware`, else `v41-encoder+decoder`) has loaded. Sound, Auto-load, Auto-start and the Scope panel's open state are `useStoredFlag` settings: local storage
  `analog-video-lab:{sound,auto-load,auto-start,scope}`, on unless stored as `off`.
- Still images (`.png`, `.jpg`, ...) are sampled once into the raster and repeated every frame.
- Changing the source (link, preset, file) first drops the sampled frame (App.tsx sampling effect, only when a frame
  was held): `postSource(null)` / `source` messages with `pixels: null` reach the lab worker, board workers
  (`setSource(NO_SOURCE)`-like: pixels null) and render workers, so screens, scope and firmware go back to the start-up default grey picture
  instead of keeping the previous source's last frame while the new one loads.
- A link or file is played once, by the Source TV panel's `<video>`; that element is also sampled for the firmware.
- The Source TV panel's `<video>` follows the ☰ **Sound** setting (`soundOn`, local storage `analog-video-lab:sound`, on by default; the player's mute button updates it through `volumechange`). With Sound on, when autoplay with sound is blocked it plays muted until the first click / key press on the page (`autoMutedRef`, ignored by the `volumechange` sync), and every new source tries with sound again.
- HLS uses hls.js with audio; after a fatal media error (undecodable audio, e.g. AAC in VS Code's Electron) that stream restarts video only (audio streams hidden in the TS segments); native HLS only without MSE. Local file conversion keeps audio as AAC where `canDecodeAac()`.
- Local files are converted in the browser with FFmpeg WASM to the raster size and frame rate; typed local paths open the file picker.
- Remote media must allow CORS or its pixels cannot be sampled; browsers cannot send playlist `#EXTVLCOPT` headers (origin, referrer, user-agent) or ClearKey DRM.
- Test cards (`public/media/test-cards/`): PAL test card (first `sources` entry, the default), EBU 100/0/75/0 bars, Philips circle (PM5544 style), 16:9 widescreen circle (PM5644 style, anamorphic and letterbox), FuBK style, grey scale + multiburst + PLUGE, crosshatch; NTSC (720×480): SMPTE colour bars (EG 1, −4 IRE PLUGE stripe as black) and grey scale + multiburst (0.5–4.2 MHz incl. 3.58) + PLUGE (`ntscCards`, `measurementCard` shared with PAL). Generated by `scripts/make-test-cards.mjs` (pure Node, 3×3 supersampling) except `pal-test-card.png`. Gratings use real frequencies for 720 pixels over the 52.6 µs active line (0.8–4.8 MHz on the Philips cards); circles are round for the display aspect. Recreate patterns only: no logos, photos or station names.

## Video driver responsibilities (`drivers/video/`)

### Source raster and clean composite

- The source raster is the source standard's (`sourceDriver` in App: the Source TV encoder's, else the boards'
  `driver`; PAL 720×576, NTSC 720×480). A still image is a repeated identical frame (loaded again when that standard
  changes); video frames are sampled at most at its frame rate and the UI rate, the sampler reading the raster from
  `sourceDriverRef` (a standard change resizes and samples at once, no player restart; the encode effect skips a
  frame still on the old raster; labWorker ignores a model frame not on the lab's raster, e.g. the encoder-raster
  frame `useLabRuntime` re-sends when Model is picked, and `rasterFor` never reads past the rows it is given). PAL: 625 lines, 50 interlaced fields, 64 µs per line; field 1 = lines 1-312, field 2 = 313-625.
- The driver generates field sync, equalizing pulses, vertical blanking, burst and active video from the raster
  (luminance into the active video windows). A composite standard is data (`CompositeStandard`) for
  `createCompositeDriver`; another kind of signal implements `VideoStandardDriver` (registered in `videoDrivers.ts`);
  panels, scope, workers and the board runtime only talk to the driver.
- A board's video input (e.g. pin 20 of a SCART connector) receives the composite of its chain at the board's own
  time: `composite.inputVoltageAtCycle` (allocation-free); the board driver's comparator (`syncComparatorPlus` / `Minus`) and
  digital inputs (`syncLine`, `whiteLevel`) slice it against the driver's `composite.levels`. The Source TV panel shows the
  source raster, not scope data. Its source standard button (`SourceView.encoder`: null = **Model**, else a
  `COMPOSITE_STANDARDS` name; session only) cycles Model → PAL → NTSC; with an encoder it shows that composite as
  the composite receiver decodes it (the `<video>` plays on `hidden`), the boards read the encoded frame and the scope
  plots its plain samples; the TV screens of mux chains are decoded from the encoded frame through their stages by
  the composite receiver (the picture model only in Model mode). Color / B&W
  = the encoder's colour mode. The encoder's standard is independent of the boards': a firmware's boards get the
  source whatever its standard ("even if not supported"). Another standard's frame is resampled onto the boards'
  4 fsc grid by `drivers/video/foreignSource.ts` (`foreignSource(from, to)` = `{ from: composite, ratio }`,
  `foreignIndex`, `resampleForeign`, `encodedFrameFor`): labWorker `updateSource` and renderWorker `sourceOf` (cached
  per frame) use it; the scope passes `foreign` to `composite.signalAt` (on-the-fly `encodedSample(pixels, colorMode,
  index)`, equal to the resampled frame). Each boards' frame restarts the foreign frame (a limitation). Without a
  firmware `driver` follows the encoder picked (scope, TVs, UI rate in that standard).

### Board outputs and the analog model

- Firmware drives board outputs; the board runtime records them through the board driver as board output codes
  (`OUTPUT` in `drivers/board/boardOutput.ts`: video, black, invertedBurst, invertedVideo, sync, levelDac, open,
  levelPair), never raw port values, and never infers image transformations in React state.
- One stage rule (`boardOutput.ts`), used by the scope, the board inputs, both renderers and the sync map: fixed
  inputs (sync, black, `levelDac` = a board DC level carried in the timeline), the inverting path (black ↔ peak white
  mirror), others pass; `levelWave` = a periodic step wave (`wave`: up to `MAX_WAVE_SLOTS` levels, slots, period, phase; `levelWaveAt`; boards downstream and paused screens see its mean, `isPeriodicOutput`); `levelPair` = two levels alternated by a timer (`pair`: second level, period, duty, phase;
  `levelPairAt` / `pairLevelAt` / `chainOutputAt`); `open` passes the input and is not valid video.
- The model distinguishes sync tip, back porch, burst, black, normal and inverted video. Comparator thresholds are
  emulator values until calibrated against a real board.

### PAL model values (`drivers/video/pal/palStandard.ts`)

- 625 lines, 25 frames / 50 fields per second, 64 µs lines; levels: sync tip 0 V, blanking = black 0.3 V, peak white 1.0 V, burst ±150 mV.
- Horizontal timing (µs, ITU-R BT.1700 625 PAL): front porch 1.5 (c 1.2 +0.32, chosen so blanking a = 12), sync 4.7, breezeway 0.9 (burst at 0H + 5.6), burst 2.25 (10 cycles), back porch 2.65, active video 52 (0H to picture 10.5); no right-blanking zone.
- Equalizing pulses 2.35 µs, broad pulses 27.3 µs; burst blanking per BT.1700 Fig. 8; VBI lines 6–22; picture lines 23–310 and 336–622 interlaced into 576 rows.
- Sync slice 0.15 V (midway sync tip / blanking, `levels.syncSlice`): the boards' sync slicers and the TV sync separator; `whiteLevel` at 90 % white (0.93 V, mux4051). Chroma of source chains is visual only (`muxRenderer`: an odd number of inverting stages on the picture inverts it, a negative; on the line's burst, chroma is decoded inverted, each channel 2·Y − channel; both: normal hues on an inverted luma; no hue error otherwise). The signal model's burst (PAL off) is the encoder's: `timing.burstVoltage(line, k)` on the shared 4 fsc grid (`timing.samplesPerLine` = 4 × `subcarrierPerLine`, `phaseOf`, `sampleOf`): the real subcarrier (PAL 283.75 periods a line, 4.43359375 MHz) with continuous phase and the ±burst phase switch; the model carries no chroma on the picture; the scope plots one point per canvas pixel, so the cycles alias when zoomed out (a 5 µs view shows them). PAL on: the studio encoder's 1135-sample / 4 fsc frame. Generator chains (Phasor) are decoded from their real subcarrier by `compositeReceiver.ts` (283.75 periods per line, 1135 samples).
- Receiver (real TV, both TV screens, `receiver`): line syncs 3.5–6.5 µs, equalizing 1.5–3.5 µs, broad ≥ 20 µs (vertical integrator), field syncs 310–315 lines apart (interlaced or progressive), line syncs followed within 8 µs. Tolerances (each `Duration`'s `tolerance`; a warning sign first in the TV screen's panel tools opens a window listing the notes, Close / Esc; `ReceiverLock.notes` → render worker `lock` message → `FirmwareOutputCanvas` `onNotes` (only on change) → `VideoPanel` → `StandardNotesDialog`): 4.7 ± 0.2, 2.35 ± 0.1, 27.3 ± 0.1 µs, 5 + 5 + 5 equalizing / broad / equalizing pulses per field sync, interlaced 312.5-line fields; line zones with a tolerance (not sync-tip) as medians of every 24th picture line: `muxSync.measureLineTiming` (front porch, burst on lines that carry one, active line, from `partAt` through the chain's stages), `compositeReceiver` the burst only (subcarrier amplitude over one period above half the line's burst size); `compliance(..., zones, resolutionUs)`: a duration within its tolerance ± the measurement resolution (the receiver passes its sample period) fits. Measured (model source): V41 encoder 4.1 µs line syncs, V41 decoder 1.0 µs porch / 52.4 µs, CV11 0.6 / 53.5 µs, overlay 51.9 µs active, Phasor burst 2.42 µs (standard). The Phasor's fields are 312 lines (measured), progressive, with 6 pre-equalizing pulses.
- Source time axis: `cyclesPerSecond` = 10 000 000 (10 per µs); a board runs `cyclesPerSecond / clockHz` source cycles per CPU cycle.
- Board signals are all declared by board drivers (`signals`): mux inputs and selects, comparator pair, digital inputs, observed outputs (`clamp`, `dataWindow`, `scartSwitch`, `vcxoLocked`); the video driver declares none.

## AVR board emulation (`emulator/avrBoard.ts`, `mcu.ts`)

- avr8js `CPU` per program, flash (profile size: AT90S1200 512 words, ATmega88 4096, ATmega16 8192) programmed over erased `0xFFFF`; the MCU
  profile (by firmware.json `mcu`) holds sizes, ports, I/O addresses, timers, stack depth and timing quirks.
- EEPROM (profile size, 64 / 512 bytes) via `EEAR` (+ `EEARH`) / `EECR` / `EEDR`, 4-cycle read stall.
- Timer0 at CK with the overflow interrupt, or CTC (count 0..OCR0A, compare-A interrupt as it clears); a `TCNT0` write wins over the count of the writing instruction. Timer1 (ATmega88) fast PWM 14 / 15: OC1A / OC1B waveforms from the registers, read by board drivers (no per-cycle work).
- Timer2 (profile `timer2`, ATmega88 / 168) is only the OC2B pin as a sound source, and only where the audio driver reads that pin (AVGA PD3 = `audioDac5`): CTC, toggle at OCR2B, prescaler from CS, DDRD enables the pin; toggles go to the audio events lazily (`flushTimer2`, before register / DDR writes and at the end of `run`). PORT writes to that pin are not sound (the tutorial's pixel data).
- Timer1 OCR1A / OCR1B are double buffered in the fast PWM modes (taken at BOTTOM; OCR1A as TOP changes the period there); an ICR1 write keeps the count. Profiles with `timer1.interrupts` (ATmega16) get compare-A / B and overflow interrupts: `scheduleTimer1` puts the next Timer1 event (enabled interrupt, buffered value, an `edgePins` edge) in `core.nextEvent`, `onEvent` handles every event the CPU has passed after each step (interrupt flags, buffers, edge recordings at their exact cycle). The timer interrupt mask / flag registers are hooked per register for every timer interrupt in them (TIMSK / TIFR shared on the ATmega16).
- Timer1 normal (WGM 0) and CTC (WGM 4, TOP = OCR1A written at once, origin re-based so the count goes on) count too
  (`t1Counting`), no pin outputs; TOV1 not raised in CTC (`t1OverflowAt0`); a TCCR1B write keeps the count; TCNT1L
  reads return the count (`t1Count(cpu.cycles + 1)`, high byte to TEMP). A CTC TOP written below the count is not
  modelled (real chip runs to 0xFFFF). ATmega168 = ATmega88 + 8K words, two-word vectors (COMPA 0x16, COMPB 0x18,
  OVF1 0x1A, T0 COMPA 0x1C, T0 OVF 0x20), TIMSK1 0x6F / TIFR1 0x36, SMCR.SE sleep. AVR TV Game relies on all this
  (its ISR leaves CTC, reads TCNT1L for jitter, sets CTC again).
- `BoardOutput.watchedPorts` / `watchedDdrs` are per-port BIT MASKS: the port / DDR write hooks record only when
  `(old ^ new) & mask` (bit-exact pixels; avr-ntsc timeline digest changed once).
- `record()` skips a plain output (not levelPair / levelWave) equal to the last one recorded (code and level): a
  write to other pins of a watched port adds no event (AVR TV Game: 100k → 8k events a frame; pixel digests of
  every board unchanged, timeline digests changed once).
- SLEEP (profile `sleep`: register, enable mask, wake cycles; ATmega16 MCUCR.SE, 4): the core stops running instructions and advances the timers in steps of at most 64 cycles, Timer0's next event or `nextEvent`, until an interrupt is pending, which wakes it `wakeCycles` later, then the normal response.
- Interrupt response 4 cycles (2 added to avr8js); one more instruction after `SEI` / `RETI`.
- AT90S1200: 3-level hardware stack (4th push drops the oldest, counted); watchdog with 15 ms (ATmega88: 16 ms) base timeout resets the core (counted).
- `ACSR.ACO` = the driver's comparator for the board signals on AIN0 / AIN1, on the composite at the board's input at its own time; `PINx` bits of input pins come from the driver's digital inputs; every port write is counted.
- A board always runs with its own board.json wiring; firmware.json `pins` are checked against it (Firmware Loader panel) but never rewire it.
- Each board has its own clock: crystal error ± 40 ppm VCXO pull (if the board wires `vcxoPull`), and a start phase per program index (123.45 / 7.77 from `firmware/v41-encoder+decoder/sim/harness.py`, then 61.3, 211.9, 33.1), so a downstream board must lock to its input. All share one source time axis; a board replays the mux switches of every upstream board up to its time (+1 cycle mux settling).
- Output history: four frames per board in `EventLog` typed columns; a snapshot takes every board at the end of the last step all of them finished, as typed-array timelines (`at`, `codes`, `levels`, plus `pair` for `levelPair`, and `generator` / `clock` / `seam` for generator boards), plus the audio driver controls (`audio`).
- Boards run one per `boardWorker.ts`, coordinated by `labWorker.ts`: a step goes to a board once its upstream boards finished it; at most 2 + chain depth steps in flight. `createLabRuntime` runs all in one thread (headless checks). A paused board's snapshot is its latched output (a level pair as its mean).
- Parity check after emulator changes: run V41 encoder -> decoder headless for 30 snapshots and compare timelines, CPU status and write counts with the previous build (bit-exact).

## Scope responsibilities

The scope is a page panel (header + body, left menu with a "Traces" group) and has one mode: the frame scope.
Single-line inspection is done by zooming the frame scope to one line (double-click a line); there is no separate line mode.

### Frame scope

- Show one continuous horizontal PAL frame waveform: 625 lines x 64 us, approximately 40 ms.
- Do not display a video image or a raster in the scope.
- One trace per signal, selectable in the left menu: Source TV plus one per TV screen (label = the screen title, the program `name`; colours in screen order), drawn while its program outputs valid video.
- TV screen traces come from the output timelines of their chain (`driver.composite.signalAt(chain, …, signal)`); the Source TV trace comes from source PAL raster luminance (model) or the encoder's plain samples (PAL: aliasing visible zoomed out, by the user's choice).
- Line zones (sync tip, burst, back porch, active video, ...) are shaded per line: left menu one **Show <standard> guidelines** checkbox per composite standard (`GUIDE_STANDARDS` from `COMPOSITE_STANDARDS`); `guideChoice` = { standard: the scope driver's name, on }: the scope's standard is on by default, a click overrides until the scope's standard changes (state reset during render). `drawStaticLayers(..., guides)` lays each standard's zones on the scope's time axis by its own line length from the frame start (µs), the guide names part of the static layers' cache key; line boundaries are marked.
- Mouse hover reports frame offset (ms), PAL line, position in the line (us), line type (`lineZoneName`), line zone (`LineZone`) and the voltage of each visible layer.
- Axis edge labels show the start and end of the visible view as line + position in line (e.g. `Line 250 · 0.00 us` ... `Line 250 · 64.00 us`).
- Horizontal zoom ranges from the whole frame down to 5 µs (`MIN_VIEW_US`); the mouse wheel zooms around the pointer, a two-finger pinch around the point between the fingers.
- Drag on the trace (left button or one finger) pans; double-click or double-tap zooms to the full line under the pointer. Canvas input uses pointer events (`touch-action: none`).
- A range bar under the trace has two draggable knobs (left / right edge of the view); dragging the window between them pans, pressing the track centres the window there; a "Full frame" button resets the view.
- Line numbering and field sync must remain stable across zoom/pan.
- Header: `panel-maximize` (▢ / ❐, left of `panel-close`) toggles `.scope-panel.maximized` (position fixed, inset 0,
  flex column; the canvas grows with `fillHeight`, its height attribute set from `clientHeight` by the
  ResizeObserver); Esc restores.
- CPU: the canvas draws only while an IntersectionObserver sees it on screen (`onScreen` in the draw effect's
  deps, so it redraws when it comes back); App builds no traces while the scope is closed.
- Readout (`scope-axis`): edge labels, then fixed-width cells (time, line, position, zone, one per trace voltage
  and audio level; values right-aligned in `ch` widths, tabular numbers) that wrap on narrow screens.
- Left menu *Show* group: **Show video** (default on; off hides the video traces and their voltage cells) and
  **Show audio**.
- Audio (left menu *Show* → **Show audio**, offered when a trace has `audio`: the Source TV whenever a video plays
  (any firmware), a TV screen when its chain has an audio driver): showing it sets `scopeAudio`, which routes the
  player into the Web Audio graph even without firmware audio (`useLabAudio` `routePlayer = firmwareAudio ||
  scopeAudio`; safe: remote media loads with `crossOrigin = 'anonymous'`, so what plays is readable);
  `readAudio(id)` from `lab/useLabAudio.ts` (an AnalyserNode per panel, before its mute gain,
  fftSize ≥ one frame of samples) gives the latest samples; the last frame (40 ms) is laid over the frame on the
  same time axis, 1 px in the trace colour. Video + audio: the volt scale becomes −1.5 V .. 1 (canvas 560 px
  instead of 280), audio full scale spans −1.5 to −0.5 V (centre −1 V); video or audio alone: 0..1 V, 280 px
  (audio centred at 0.5). The audio readout is 1 Vpp (sample × 0.5 V).


## Real-time firmware performance

- Maintain one persistent AVR board per program of the loaded firmware (1-5), each in its own worker.
- Use `avrInstruction(cpu)` as the execution unit; `cpu.tick()` only when an interrupt is pending (no avr8js clock events are used). Clock scale and watchdog limit are cached and updated on VCXO-port / `WDTCR` writes.
- The comparator reads `driver.composite.inputVoltageAtCycle` (allocation-free, reused stage arrays) on every `in ACSR`.
- Step cores in bounded batches, not a full 625-line run inside one React render.
- Target the PAL cadence: 625 lines x 640 cycles x 10 MHz = 40 ms line/frame time.
- Decouple CPU simulation from UI rendering.
- The firmware worker ticks every 10 ms, adds elapsed time (capped at 100 ms) × 10 000 cycles/ms and steps at most one frame (400 000 cycles) per tick; a tick later than 34 ms is a dropped UI frame.
- Presentation uses `requestAnimationFrame` on the main thread (source sampling, ack) and OffscreenCanvas render workers.
- Defaults:
  - sources sampled at most at the source standard's frame rate and the UI refresh rate;
  - UI refresh rate (`uiRate.ts` `UiRate` = 'field' | 'frame' (default) | 15 | 10 | 5 | 1, `uiRateFps(rate, driver)`
    on the boards' standard: PAL 50 / 25, NTSC 59.94 / 29.97; link `fps=<n>` → `uiRateOf`); useLabRuntime resolves it
    on the loaded firmware's standard for the worker's snapshot rate.
- UI FPS throttling changes rendering cadence, not CPU frame state.
- Firmware cores should continue to execute in real time independently of image rendering.
- If CPU batches fall behind, report a dropped-cycle or dropped-frame counter instead of hiding lag; skip the excess (never carry a growing backlog that keeps the worker saturated).
- Web workers are preferred for AVR stepping and PAL event generation.
- Main thread should receive snapshots and canvas-ready buffers only.
- The UI acknowledges each snapshot after drawing it; the worker never queues snapshots faster than the UI draws.
- Hardware: the app is CPU-heavy: PAL 400,000 source cycles per 40 ms frame, AVR workers, board/video stages and 720×576 canvases/receiver work. A modern 8-core desktop/laptop with 16 GB RAM is a practical baseline, not a guarantee. The tested Intel i5-9600K (6 cores/6 threads) does not run Phasor at full 25 fps. Lower UI FPS or close hidden panels reduces rendering, but does not remove the emulator/receiver work.

## UI responsiveness

- Page toolbar (`.toolbar`, `position: sticky; top: 0; z-index: 20`, opaque: it stays at the top once the top bar has scrolled away): TV button (Source TV; then one per screen; files can be dropped anywhere on the toolbar; Cancel in the converting box), and the run button by context (`.run`: no firmware → **Load Firmware** = `openFirmwareLoader` (opens the Firmware Loader, first in `sectionOrder`, scrolls to the top); loaded → **▶ Start Emulation**; any running → **↺ Reset Emulation**; per program ▶ / ⏸ on each TV header, `PanelRun`); the run button alone on the right (`margin-left: auto`). Hover: every enabled button `filter: brightness(1.3)` under `@media (hover: hover)` (all hover rules are in that media query: no sticky hover after a tap). Status messages: `panels/StatusToast.tsx` (App state `{ message, id }`, `setStatus` bumps `id`; `<StatusToast key={message} message id />`: a new message remounts it, the same one again restarts it and its time bar): a fixed card bottom centre (z 60, over everything) that slides up (`status-toast-in`), a 2 px cyan time bar (`status-timer`, 5 s, paused on hover) whose `animationend` starts the slide-out (`.leaving`, `status-toast-out`), then it unmounts; × closes it at once.
- Sections are page panels that can be closed (reopen from the ☰ menu) and reordered by dragging their header, default order (`sectionOrder`): Firmware Loader, MCU Emulator, videos, Scope. The gaps are `.drop-slot` elements (16 px, sections have no vertical margins) before each shown section and after the last: while dragging (`dragging` state) the ones that would move it show a dashed line, the target (`dropSlot`) a cyan one; dropping on a section's upper / lower half uses the slot before / after it (`moveToSlot`); a release anywhere else on the page goes to the highlighted slot (window `drop` listener while dragging, skipped when a slot / section already handled it: `defaultPrevented`). The ☰ menu also opens **Documentation** (`panels/DocumentationPanel.tsx`, lazy loaded, full-height overlay, one at a time with About: discovered at build time with `import.meta.glob` – the root, `web/`, `deployment/`, `firmware/` and `hardware/` READMEs plus every `hardware/*/*.md` and `firmware/*/*.md` (`?raw`, read in place, never copied; glob keys are relative to `web/src/panels`, mapped to repository paths by `repoPath`), pictures under those folders and `docs/img` (`?url`), and the `board.json` / `firmware.json` manifests (JSON) – so new board or firmware folders appear with no code change; left menu = recursive `MenuTree` of `MenuNode`s: sections Analog Video Lab (root README chapters, then web / deployment READMEs) / Firmware (`firmware/README.md` chapters, then folders by board, then most programs) / Hardware (`hardware/README.md`, then boards running the most firmware first), each folder README first then its other Markdown files, each document with its `##` chapters and their `###`, About last (opens the About panel via `onAbout`); the open document or the chapter being read (tracked on scroll) is `active`, its parents `current` and expanded; other branches collapsed, ▸ / ▾ toggles without opening (manual toggles reset when another document opens, in `open()`); a header above board / firmware texts from the manifests: description, board -> its firmware, firmware -> its programs' boards, each program's input -> output, MCU, clock, board / video / audio driver; the text scrolls by hand, white on dark; `vite.config.ts` sets `server.fs.allow: ['..']`; links to these files or to a board / firmware folder switch the panel, other repository paths open on GitHub, pictures full size, unsafe schemes render as text; heading ids get the prefix `doc-`) and **About** (`panels/AboutPanel.tsx`, also opened by clicking the top-left logo; full-height overlay: dancing logo, faster on hover; credits scrolling in green, scrollable by wheel / drag / touch (hover does not pause it); Esc closes; no auto-scroll with reduced motion). The credits (`CREDITS` in AboutPanel.tsx) summarise the READMEs: the lab, the V41 box (TV Cabo), V5 / V6 (Cabovisão and TV Cabo), the CV11 box (Cabovisão), the original decoders, imported projects, this project, built with, license, preservation note; keep them in step with new boards / firmware.
- The Firmware Loader panel (`panels/FirmwarePanel.tsx`, body hidden by default behind ▼ / ▲; expansion is App state `firmwareExpanded` (props `expanded` / `onExpandedChange`) so the toolbar's Load Firmware opens it expanded) lists every firmware folder (Available firmware; with nothing loaded no item is selected: `View` `NO_VIEW` shows a centred **Select a firmware**, `.firmware-pick`, and the Available firmware `.tab-group.attention` and the details' Load (`.firmware-load.attention`, prop `nothingLoaded`) glow white outwards: `pick-attention` keyframes; the group gets `position: relative; z-index: 1` so its glow shows over the content beside it, and `.page-panel:has(.panel-menu .tab-group.attention)` switches the panel's `overflow: hidden` to `overflow: clip; overflow-clip-margin: 16px` so the glow also shows over the panel's border and outside it (browsers without `overflow-clip-margin`, e.g. older Safari, just clip it)); selecting one shows its description and per program: id, input -> tvN (title), MCU, clock, board / video / audio drivers, files, a Board selector (every board; *firmware default* marked), a pin table (firmware.json vs board.json vs MCU: ✓ / ⚠ / ✗ / not used) and the board signals with their handler (emulator / board / video / audio). **Load firmware** loads it on the chosen boards (warnings allowed, errors block); then Loaded -> Flash images (per program: firmware.json file or upload) and EEPROM Load / Edit (one editor per program: compact hex dump, Intel HEX collapsed by default, apply to the running AVR).
- **Add to chain** (`.firmware-chain`, next to Load / Reload `.firmware-load`; both outlined, chip icons `ChipIcon mark="load"` (+ `chain`)): `useLabRuntime.chainFirmware(folder, boards)` resolves `[...loaded.links, { folder, boards }]` (`resolveLinks`), reads images only for the new programs (`readImages`) and rewires the running lab (see Live rewiring). `labConfig.chainEntry(links)` composes one FirmwareEntry (folder = folders joined by `,`, name joined by ` → `): each later link's tvN shifted past the highest TV so far, its `source` input = that highest TV, other tvN / program-id inputs renumbered / renamed, a colliding id gets `-n` (title / name ` n`, n ≥ 2, from the folder's copy count), board choices moved to the new ids; programs carry `folder` (LabProgram.folder: images, flash reload). `resolveChain(links)` = chainEntry + resolveLab; with nothing loaded it starts the chain (`loadFirmware(folder, boards)`: its `source` input is the Source TV); the button is disabled with a tooltip when the chain exceeds `MAX_EMULATORS` (TV screens are tv1..tv`MAX_EMULATORS`: `tvNumber` / `isTv`, no hard-coded tv1..tv5) or has errors. `LoadedFirmware.links` replaces `overrides`; storage `analog-video-lab:firmware` = `{ folder, boards, chain }` (`storedChain`); page link `#firmware=a,b,c` loads a chain (boards from the stored chain); a stored chain that no longer loads falls back to its first firmware.
- A board worker that fails (exception in `createBoard`, e.g. unknown board driver) is reported by labWorker as an `error` reply: the UI stops the lab and shows *Firmware worker error: id: message*. A page opened before a manifest change can hold stale board.json data: reload it.
- The MCU Emulator panel (`FirmwareEmulatorPanel.tsx`) holds one run / pause button per program and Reset in its header, and a ▼ / ▲ toggle for its status area (hidden by default) with a left menu: Running status (Runtime, CPU stats).
- Runtime shows the firmware frame rate, dropped UI frames, dropped CPU cycles and mux switches per frame per program, plus the UI refresh rate selector (field rate, frame rate, 15, 10, 5, 1 fps).
- Static bitmap uses the same frame pipeline as video but repeats one frame.
- Video conversion remains browser-local with FFmpeg WASM.
- TV screen canvases are drawn by render workers from the latest firmware snapshot and do not block firmware execution.
- Scope canvas redraw is rate-limited and optional; waveform layers can be paused independently.
- CPU stats (registers, SREG, ports, mux input) update at UI FPS, not CPU instruction frequency, and only while shown:
  FirmwareEmulatorPanel `onCpuStats` → `useLabRuntime({ cpuStats })` → labWorker `details` → board `snapshot` with
  `status` (otherwise `BoardSnapshot.status` is null and nothing is taken). Runtime / CPU views render only while open.

## Display responsibilities

- Source TV panel (formerly "Original"; `SOURCE` id): source raster, static image or converted video frame, with a cross at the scope cursor point (`.raster-cursor`: white lines, `mix-blend-mode: difference` = inverse of the picture). TV screens with a running program show it too, at `driver.screenPosition(line, u, displayMode)` (raw: all lines / whole line; tv: picture lines / active video; nominal position, no roll or H drift).
- One TV screen per program (tv1..tv5 order, title from the program `name`, e.g. Encoder / Decoder / Phasor), the output of its chain (mux stages, or a generator board's composite decoded by `compositeReceiver.ts`); never derived from the source raster directly. The video row has min(3, open panels) columns.
- Every video panel has × (`VideoPanel` `onClose`). Toolbar TV buttons (`TvIcon`, `.tv-toggle`, `aria-pressed`): Source TV on the left (`sourceOpen`), then one per screen labelled with its panel title (`program.title` = the program `name`; ellipsis past 16ch; tooltip adds TVn), one per screen of the loaded firmware (`closedTvs` by output). The Source TV's header has **Select source** (`.panel-source`, `SourceIcon`, a toggle in the `PanelBar` corner left of ⛶; `VideoPanel` prop `sourceMenu: SourceMenu` = { open, onToggle, content }, App state `sourceMenuOpen`): it opens `.source-menu` absolutely over the top of its `.screen` (z 4; double-clicks in it don't reach the screen's full screen) holding App's `sourceControls` (one labelled row each, labels `.source-link-label`: `.source-preset` **Preset** + dropdown, `.source-link` **URL** + always-visible text box + **Load** touching it (gap 0; Esc closes the menu), `.source-file` **File** + **Open**); while open the header keeps only that button, ⛶ and ×; the menu closes only once the chosen source shows (App `liveUrl` = the source a frame was read from: an image's pixels, or a video's first sampled frame; `sourceLive = liveUrl === sourceUrl`; the media `error` event clears it), a failed link or file keeps it open, and `SourceMenu.attention` (`!sourceLive`) gives `.panel-source.attention` the `run-attention` glow (steady under reduced motion); a failed source (App `failedUrl`: image pixels null, CORS read error, the media `error` event, `attachVideoSource` HLS errors, a conversion error = `''`; `sourceFailed = failedUrl === sourceUrl && !sourceLive`) gives it `.failed`, a `--error` (#ff4d4d) border only; the menu title `.source-menu-title` has its own row. A closed Source TV stays mounted with `.closed` (display none) only while a program's `manifest.input` is `source` (App `sourceUsed`: its `<video>` feeds the boards); otherwise `sourceActive = sourceOpen || sourceUsed` is false and the panel is not rendered at all (no player: the ref callback sets `sourceVideo` null; the sampling effect does nothing), the scope's source trace falls back to nothing: App's `traces` leave the `SOURCE` trace out while `!sourceActive` (it had plotted the model's mid grey). `sourceOpen` is `useStoredFlag('analog-video-lab:source-tv', linkShows('source'))`: remembered across reloads, a page link's `open` overrides it. A closed TV screen is unmounted (render worker ends; labWorker takes the new renderer port on reopen).
- Output panels: TV (visible picture) / Raw (all 625 lines incl. sync, burst, VBI, interlaced) and Color / B&W toggles; ⛶ (or double-click on an output screen or the Source TV bitmap) puts the panel's `.screen` in browser full screen (`requestFullscreen`, double-click again or Esc exits, button hidden without `document.fullscreenEnabled`).
- STANDBY (a TV screen's placeholder) means the program did not select a connected mux input (or output nothing); NO SOURCE means no source is loaded.
- UI conventions (2026-12):
  - Icons: `panels/icons.tsx` only (inline SVG in `currentColor`, default class per icon, `className` replaces it): `TvIcon`, `ChipIcon` (`mark` `load` = upload arrow / `run` = ▶; `chain` = arrow on its left), `ScopeIcon`, `DocumentIcon`, `InfoIcon`, `RunIcon` (`load` / `start` / `reset`), `PlayPauseIcon`, `WarningIcon`, `SoundIcon`, `LinkIcon`, `SourceIcon`. Page panels use `PanelHeading` (`panels/PanelHeading.tsx`: icon with `panel-icon`, h2, description); `.panel-icon` 20 px, `#dce7e4` (the name's colour), top left at `--corner-inset` (8 px) from both edges (`.page-panel > header` padding). Video panels: `.panel-title` = grip ⠿, `TvIcon` (`panel-icon`, 17 px), title. ☰ menu items: the same icons, `.menu-icon` 1em.
  - Toggles (`aria-pressed`): on = `--toggle-on-border` (cyan), off = default border + `--toggle-off-text`, muted sound = `--toggle-muted-border`. Mode buttons (TV / Raw, 4:3 / 16:9, Color / B&W) look the same in both modes. All hover rules sit in `@media (hover: hover)`; every enabled button gets `filter: brightness(1.3)` on hover.
  - Video panel header: wraps (`flex-wrap`, title ellipsis) instead of overflowing on narrow screens; tools in order: warning, view toggles, 🔊 / 🔇 (`.panel-audio`; a click on the screen of a muted panel also calls its `onToggle`: unmutes it, mutes the others), ▶ / ⏸ (`RunButton`, `PanelRun`: the MCU Emulator run buttons' look, filled cyan while running), ⛶, × (28×20 px, the colours of the page panels' header buttons).
  - Header layout: every panel header is a `PanelBar` (heading, `tools`, `corner`). It is `.stacked` (corner stays top right, tools take the whole next line) when heading + tools + corner don't fit, the heading counted at min(its one-line width, max(140 px, half the bar)): e.g. the MCU Emulator's run controls drop below once its heading would get under half the panel; short video titles only need their own width.
  - Screen size: `.panels` gets `--panels-top` (its page offset, measured by a ResizeObserver on `document.body` + resize in App): a screen is at most `100dvh - --panels-top - 110px` tall (never under 40dvh). Screen shape: App `mediaShape` (`MediaShape`, one object per media loaded, from the Source TV's `onMediaShape`) sets every screen's 4:3 / 16:9; each button changes its own until the next media.
  - Toolbar run button: `RunIcon` per context; Load Firmware and Start Emulation (loaded, nothing running) glow (`.run.attention`, `run-attention` keyframes; steady under `prefers-reduced-motion`). Every paused program's run button glows the same way: the TV header's ▶ (`.panel-run.attention`) and the MCU Emulator's `.run.core.attention`; running, it is calm.
- TV view is a receiver model with a real TV's tolerances (`muxSync.ts` for chains on the source, with the shared `syncSeparator.ts`): vertical hold = field syncs (groups of broad pulses, ≥ 20 µs) 310–315 lines apart (the old template check of every equalizing / broad pulse is gone; lock states of V41 / CV11 / overlay / Phasor stayed the same, CV11 decoded lines with its 5.5 µs syncs now hold). Non-standard V sync rolls the picture; lines without a line sync are shifted by a random walk, a line sync found off its place within ±8 µs (`LINE_DISPLACED`, offset in `SyncLock.offsets`) is followed instead (the drift is pulled towards that offset: steady shifted blocks, no per-frame jitter, e.g. V41 encoder v2) (recaptured ×0.6 per good line and snapped to 0 below
0.005 µs: a non-zero shift makes `drawFrame` recompute the row's column tables, which made the CV11 decoded screen
~50% slower until the snap); `drawFrame` returns the `ReceiverLock` (`vertical`, compliance `notes`). Without vertical lock the panel shows a 10 s countdown (`NO_SIGNAL_DELAY_MS`); no overlay: the warning sign (`warningLevel(sync, notes)`, `SyncState` from `ScreenCanvas` `onSync`) is hidden (fine), white `timing` (locked, notes), orange `rolling` (countdown running), red flashing `lost` (countdown over); tooltip = `warningSummary` (one line), click = `StandardNotesDialog` (hold + notes). Raw view is never moved.
- Generator chains use the composite receiver instead (`compositeReceiver.ts`): samples in time order from the seam (oldest, sample 0 at frame time seam − frame) to the seam (newest), one per board clock cycle on the clock grid, so the subcarrier grid is continuous (cutting at frame time 0 put the two parts on grids 180–270° apart and the mean-burst reference mixed them: hue changed with the seam, a hue edge moved down the picture); frame time → sample with `positionOf` (mod frame). The snapshot's `clock.origin` is the cycle start nearest the snapshot's end `at` (`avrBoard.ts` snapshot), not the board's own time: app board workers answer for an earlier step than they ran to, and a frame wrap between the two put the grid ~0.2 cycle off (frame ≠ whole cycles): PAL-mode hues jumped per snapshot. Headless `labRuntime` snapshots at the board's time hide it; test with `createBoard` + `snapshot(labAt)` behind. Level pairs are sampled band-limited: mean + harmonics up to `standard.encoder.lumaMHz` (Phasor: one sine at fsc), each divided by the hold's sinc (πk·step) so pairs and DAC steps carry chroma alike (the Phasor's burst is DAC steps); point samples snapped the dac-phasor gate lead (`GATE_LEAD_CYCLES` 0.375, from captures) to the clock, box averages aliased the 3rd harmonic. Off-clock boards (clock period not within 1e-3 of 4fsc: AVR TV Game 20 MHz) sample a grid fixed in the frame
(grid 0 + period/2), never anchored at the snapshot's `clock.origin` (picture jumped ±1 sample sideways per
snapshot). Sync tip = min of the FILTERED samples (2..count-3): raw end samples (seam) could be carrier troughs
(avr-ntsc) → lower slice → every line start 2 samples late in 1 of ~8 snapshots. Bench: /tmp/avlbench/hsweep.ts
(N steps of 1+1/N frames, picture centroid per snapshot must stay constant). Vertical lock = field sync groups (the shared separator) at 310–315 lines spacing (a group within 4 lines of the start ignored), H lock to the nearest line sync (±8 µs locked, ±half a line while rolling); fields cut by the seam (running past the end) are avoided; progressive fields are line-doubled. Sync, fields, clamp and burst are worked out over the whole frame; luma and chroma only over the picture lines (from one line before, for the delay line) of the fields the TV view shows (`decode(..., full)`: the raw view, no vertical hold or a cut field decode everything; `decoded.even` / `odd` chosen in decode): progressive Phasor fields → half the frame, decode ~21 → ~15 ms, pixel-identical (bench /tmp/avlbench/phfield.ts). Bench: /tmp/avlbench/phframes.ts (hue per frame stable).
- Format overlay reports the source (preset group and name, kind, host, raster size) for the Source TV; PAL 625/50i/720x576 for simulated outputs.

## Firmware status

- CPU stats show one column per program (two per row), headed by MCU, clock, board and screen:
  - PC, opcode, cycle count
  - hardware stack depth / deepest / overflows (profile depth)
  - clock error (crystal + VCXO pull), watchdog resets
  - Timer0, TIFR and TIMSK, EEAR / EEDR
  - SREG flags, 32 general registers
  - the mux channel the select lines pick and its board signal (4051 boards only)
  - every MCU port (from the profile) with DDR; bits named by the board's signal (tooltip: description, the firmware's expected signal; mismatches outlined)
  - port write count and VALID / NO VALID VIDEO state
- Runtime shows firmware frame rate, UI refresh rate selector, dropped UI frames, dropped CPU cycles and output (mux) switches per frame per program.
- No firmware-specific names in the UI: everything comes from firmware.json (names, mcu, clockHz) and board.json (signals, descriptions, board / video / audio drivers).
- Status values are snapshots, never per-instruction unless a debug mode is explicitly enabled.
- EEPROM editors (compact hex dump by address, 8 / 16 / 32 / 64 bytes per row (`EEPROM_ROWS`): the widest that fits, `ResizeObserver` + `--bytes`; ASCII toggle (on by default) adds the row's text in a zone left of the row, counted in `eepromRowWidth`, firmware-agnostic, size from the MCU profile; or the Intel HEX text, collapsed by default) can be applied to the running AVR; a new flash HEX reprograms and resets that board (its EEPROM is kept).

## Validation

- Verify IHEX parsing, checksums and EOF; EEPROM images per program (size from the MCU profile).
- Test static image as repeated PAL frame, 1 PAL frame, 625-line frame and 50-field sequence.
- Verify scope readouts at a known line (e.g. line 250) against the firmware's output timeline.
- Verify PAL sync, equalizing, field sync, burst and active-video positions.
- Verify no scope or TV image bypasses firmware output.
- Test UI-only FPS 1, 10 and 25 against same CPU rate.
- After emulator / board driver changes: the parity check (the 4051 boards' timelines and CPU state bit-exact vs a
  saved baseline) and, for generator boards, the headless checks of the `avl-board-firmware` skill.
- Load every firmware folder in the browser after a manifest or registry change (Firmware Loader panel: no ✗, every
  signal handled; screens, scope, audio).
- State explicitly: emulator-only, not real-hardware analog validation.

## Development conventions

- From `web/`: `npx tsc -b`, `npm run lint` (oxlint) and `npm test` must pass; `npm run build` for production, `npm run test-cards` for the cards.
- `npm test` (`tests/regression.ts`, Node ≥ 22.18 type stripping, `tests/hooks.mjs` resolves extensionless imports) runs the repository's firmware chains headless and compares hashes of board snapshots, TV frames (every view, with lock notes), scope samples, positions and input voltages with `tests/regression.json`; `driverChecks` also covers each video driver alone (PAL with no key prefix, NTSC under `ntsc/`: zones, positions, inputs, encoder frames, scope, Source TV decode; a TV view without vertical hold throws, so does a rotated frame decoding differently); `foreignChecks` covers each standard's encoder into the other's boards (`foreign/` keys); the `phasor-colour/` block runs one Phasor board (`createBoard`) to its first colour scene (325 frames) and snapshots it at its time and 0.75 frame behind (as board workers answer): it throws if the two snapshots' clock grids are not a whole number of periods apart or the exact and Model pictures differ by 3 or more per channel on average (headless `labRuntime` snapshots alone hide app-only bugs). Refactors must stay bit-exact; after a reviewed intended change `npm run test:update`. CI runs it after the build.
- TypeScript strict with `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`. Component files export only components (fast refresh); shared helpers go in plain `.ts` modules.
- Keep CPU cores and per-pixel work off the main thread; pass typed arrays and transfer buffers; no per-pixel allocations in `drawFrame` or the scope; memoize large lists.
- Verify UI changes in a browser (headless Chromium is fine); measure performance on a production build, not React dev mode.
- Headless runs of lab modules (benches, parity): see the `avl-board-firmware` skill.

## Audio playback

- Autoplay hint: `.sound-hint` (pulsing, in `.toolbar` just before `.run`: `margin-left: auto` on it, `.sound-hint + .run` none) while `awaitingGesture` (no pointerdown / keydown yet; initial value from `navigator.userActivation.hasBeenActive`) and `wantsSound` (☰ Sound on and the source video heard, or a heard TV screen with sound: source video present, or a running generator board via `makesSoundPath`). The click itself is the gesture that unmutes / resumes the AudioContext.
- Panels with sound: with a firmware that has an audio driver, the Source TV and each TV screen whose path has one
  get an **Audio / Muted** button (next to Color / B&W). One panel is heard at a time (unmuting one mutes the
  others; choice in local storage `analog-video-lab:audible` as `{ firmware, audible }`, `firmware` = `loaded.lab.entry.folder`: App derives `audible` only when it matches the loaded firmware (`*` = a page link's choice, for whatever loads first), else `{}` = the defaults, so a choice made for one firmware (Source TV heard with V41) cannot add a second heard panel to another (Phasor: both were heard, and Copy link wrote `audio=source`); older plain maps are dropped); default: the first program whose board makes its own
  sound (generator audio driver), else the Source TV. ☰ Sound is the master (it mutes the player feeding the graph
  and idles the chains).
- `lab/useLabAudio.ts`: player → Source TV gain; player → one `lab-audio-chain` AudioWorklet node per TV screen →
  its gain; without a player only chains with a generator stage are built (they run from silence). Generator stages
  (`ControlStream` in the worklet) play their controls as a stream: snapshots carry `AUDIO_HISTORY_FRAMES` (3) frames
  of audio controls, new changes are queued in emulated time, played about `STREAM_LATENCY_FRAMES` (3) behind the newest
  snapshot. Generator audio always advances at the AudioContext's real-time rate, preserving pitch when the emulator is
  slow. An underrun holds the last DAC state (`waiting`) until new controls are buffered. Only a queue more than
  `STREAM_MAX_LAG_FRAMES` (8) behind drops its oldest controls back to the target delay; generator playback rate never
  follows emulator speed;
  other stages keep looping the last frame (sliced from the 3-frame window). Bench: /tmp/avlbench/phaudio.ts (played
  words in order vs the true sequence). An
  AnalyserNode per panel (before its mute gain) feeds the scope.
- The worklet runs every stage of the path in one node: do not resample between stages (a 48 kHz hop delays
  ~25 µs, near a half line, and breaks switching-based descramblers). 4 steps per context sample with exact switch
  times (each step gets its control segments from the board's timeline, laid on the audio clock by source cycle
  mod frame; drivers integrate their RC networks analytically: charging towards a linear target, mean + end
  value), stages chained at the step rate, then a 16 kHz 4th-order low-pass and the mean of each sample's steps.
  Rounding switch times to 4× samples gave tones at 4.5 kHz ± f; 32× oversampling fixed it at 7% of a core,
  exact timing costs 3–4%; 1 step / sample loses level and aliases.
- Idle chains: `{ type: 'active', on }` per node; on = the scope shows audio or (☰ Sound and the screen heard);
  off = silence, no processing, no controls posted. Processed paths are mono (left input on both outputs), direct
  paths keep stereo. Driver processors are classes (state in fields: closures over `let` numbers were slower).
- VS Code's integrated browser cannot decode AAC: source audio is not audible there (generator audio is).

## Boards and firmware

Adding, importing or documenting a board or firmware project (folders, manifests, schemas, build tools, reading
schematics, headless validation, when a new profile or driver is needed) is covered by the `avl-board-firmware`
skill. The lab side of a new profile or driver: register it, keep the contract, document it in `web/README.md`
(Supported configurations and its section) and here, and keep the 4051 boards bit-exact (parity check).

- The lab reads the manifests (`web/src/lab/`): the Firmware Loader panel lists every firmware folder; loading one uses
  its programs' `board`, which the user can change per program. A board always runs with its own wiring and
  drivers; a firmware whose mapped ports carry other signals on that board loads with warnings (mux select lines
  count as equal when every mux signal of the firmware's own board has the same port value there). Errors block
  loading.

## Deployment

- `web/Dockerfile`: build context = repository root (copies `web/`, `docs/`, `hardware/`, `firmware/` minus `firmware/*/{sim,tests,tools}`; root `.dockerignore`); Node 22 build stage (`npm ci`, `npm run build`) and runtime running `server.ts` with `tsx` (Express: `dist/`, SPA fallback, `/healthz`, `PORT` default 8080).
- `deployment/`: `docker-build.sh`, `docker-run.sh`, `docker-compose.yml` (image and container `analog-video-lab`, context `..`, dockerfile `web/Dockerfile`), `docker-push.sh` (buildx, default `PLATFORMS=linux/amd64`, pushes to `ghcr.io/chaveiro/analog-video-lab`, `GITHUB_TOKEN` login, `TAG` / `ALSO_LATEST` / `PLATFORMS` overrides, OCI source label).
- GitHub Pages: `.github/workflows/pages.yml` builds `web/` and publishes `dist/` to <https://chaveiro.github.io/Analog-Video-Lab/> (runs on pushes touching `web/`, `docs/`, `hardware/`, `firmware/`); Vite `base: './'` and relative asset paths make one build work at a root and under a subpath.
- Run anywhere: `docker run -d --name analog-video-lab -p 8080:8080 --restart unless-stopped ghcr.io/chaveiro/analog-video-lab:latest`; local build: `docker compose -f deployment/docker-compose.yml up -d --build`.
- Custom presets in a container: mount `sources.json` at `/app/dist/config/sources.json`.

## Completion rule

Do not mark the signal laboratory complete until a real source frame has traveled through every board of a
firmware chain to its output raster (the default firmware: encoder, then decoder), and every TV screen, scope
trace and the firmware status come from the same synchronized frame state. Every firmware.json chain follows the
same path through its own boards; a generator board's screen comes only from its own output timeline through the
TV receiver of its screen (model or exact composite receiver).

