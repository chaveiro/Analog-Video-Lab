/**
 * Architecture test: the source folders are layers, and an import may only go to the same layer or a lower one.
 *
 *   core      shared vocabulary with no dependencies (math, signal roles, port pins)
 *   drivers   board / video / audio / keymap drivers: contracts, registries, implementations
 *   emulator  the AVR board (MCU profiles, core, event log, Intel HEX, EEPROM)
 *   runtime   workers and their orchestration (labRuntime, lab / board / render / encoder workers, audio worklet)
 *   lab       manifests, resolving and checking a firmware, the lab's React hooks
 *   source    the source media (players, presets, the source raster)
 *   panels    React panels
 *   app       App, page link
 *
 * `main.tsx` (the entry) may import anything. Run by `npm test`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, sep } from 'node:path'

const SRC = join(import.meta.dirname, '..', 'src')
const RANK = { core: 0, drivers: 1, emulator: 2, runtime: 3, lab: 4, source: 4, panels: 5, app: 6 }
const SPEC = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"?]+)|new URL\(\s*['"](\.{1,2}\/[^'"?]+)/g

const layerOf = (path) => {
  const parts = relative(SRC, path).split(sep)
  return parts.length > 1 ? parts[0] : null
}
const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : []
})

const problems = []
for (const file of files(SRC)) {
  const here = layerOf(file)
  if (here === null) continue
  if (!(here in RANK)) problems.push(`${relative(SRC, file)}: folder ${here} is no layer (add it to tests/layers.mjs)`)
  for (const [, from, url] of readFileSync(file, 'utf8').matchAll(SPEC)) {
    const spec = from ?? url
    const there = layerOf(normalize(join(dirname(file), spec)))
    if (there !== null && RANK[there] > RANK[here]) problems.push(`${relative(SRC, file)} (${here}) imports ${spec} (${there})`)
  }
}
for (const problem of problems) console.log(`layer: ${problem}`)
console.log(problems.length ? `FAIL: ${problems.length} imports against the layers` : 'OK: layers')
process.exitCode = problems.length ? 1 : 0
