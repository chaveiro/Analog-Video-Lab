import { useEffect, useMemo, useRef, useState } from 'react'
import { MarkdownBlocks, type MarkdownResolvers } from './Markdown'
import { parseMarkdown, plainText, type Block } from './markdownParse'

/**
 * Documentation (☰ menu): the repository's Markdown files and pictures, bundled at build time, in a full-height
 * panel. Left menu: the boards (`hardware/<board>/`) and the firmware (`firmware/<firmware>/`), one entry per
 * Markdown file of each folder (README first), found automatically, with the sections of the open file; right: a
 * header from the folder's `board.json` / `firmware.json` (description, board <-> firmware links) and the text,
 * scrolled by hand. Links between the files open in the panel, other repository files on GitHub, web links in a
 * new tab.
 */

const REPOSITORY = 'https://github.com/chaveiro/Analog-Video-Lab'

/** Repository path of a glob key: '../../../docs/x.md' -> 'docs/x.md'. */
const byRepoPath = <T,>(modules: Record<string, T>) =>
  new Map(Object.entries(modules).map(([key, value]) => [key.replace(/^(\.\.\/)+/, ''), value]))

/** Every Markdown file directly inside a board or firmware folder: new folders appear without code changes. */
const SOURCES = byRepoPath(import.meta.glob<string>(
  ['../../../hardware/*/*.md', '../../../firmware/*/*.md'],
  { query: '?raw', import: 'default', eager: true }))
const IMAGES = byRepoPath(import.meta.glob<string>(
  ['../../../docs/img/*.{png,jpg,gif}', '../../../hardware/*/**/*.{png,jpg,gif}', '../../../firmware/*/**/*.{png,jpg,gif}', '!**/analog-video-lab.png'],
  { query: '?url', import: 'default', eager: true }))

/** The parts of the manifests the panel shows (hardware/board.schema.json, firmware/firmware.schema.json). */
type BoardManifest = { id: string; name: string; description: string }
type FirmwareProgram = { id: string; name: string; board: string; input: string; output: string; outputName?: string; mcu: string; clockHz: number; videoDriver: string; audioDriver: string }
type FirmwareManifest = { name: string; description: string; firmware: FirmwareProgram[] }

const BOARDS = byRepoPath(import.meta.glob<BoardManifest>('../../../hardware/*/board.json', { import: 'default', eager: true }))
const FIRMWARE = byRepoPath(import.meta.glob<FirmwareManifest>('../../../firmware/*/firmware.json', { import: 'default', eager: true }))

type DocKind = 'board' | 'firmware'
/** One menu entry: a Markdown file of a board or firmware folder. */
type Doc = { path: string; folder: string; kind: DocKind; title: string; note: string; readme: boolean }

/** 'hardware/v41/README.md' -> 'hardware/v41'. */
const folderOf = (path: string) => path.split('/').slice(0, 2).join('/')
const boardOf = (folder: string) => BOARDS.get(`${folder}/board.json`)
const firmwareOf = (folder: string) => FIRMWARE.get(`${folder}/firmware.json`)
/** Folder of the board with this id (the folder name is the id). */
const boardFolder = (id: string) => `hardware/${id}`
/** Boards a firmware's programs run on, in order, without repeats. */
const boardsOf = (manifest: FirmwareManifest) => [...new Set(manifest.firmware.map((program) => program.board))]
/** Firmware folders whose manifest names this board. */
const firmwareFor = (boardId: string) =>
  [...FIRMWARE].filter(([, manifest]) => boardsOf(manifest).includes(boardId)).map(([path]) => folderOf(path))

const naturalOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
const folderTitle = (folder: string) => boardOf(folder)?.name ?? firmwareOf(folder)?.name ?? folder.split('/')[1]

/** Markdown files directly in the folders under `root` ('hardware' or 'firmware'), and those folders. */
const docPaths = (root: string) => [...SOURCES.keys()].filter((path) => path.startsWith(`${root}/`) && path.split('/').length === 3)
const foldersOf = (paths: string[]) => [...new Set(paths.map(folderOf))]

/** Boards that run the most firmware first (the V41), then by name. */
const BOARD_FOLDERS = foldersOf(docPaths('hardware')).sort((a, b) =>
  firmwareFor(b.split('/')[1]).length - firmwareFor(a.split('/')[1]).length || naturalOrder(folderTitle(a), folderTitle(b)))
/** Firmware in the order of its board, then the one with the most emulators, then by name. */
const boardRank = (folder: string) => {
  const manifest = firmwareOf(folder)
  const board = manifest ? boardsOf(manifest)[0] : undefined
  const rank = board === undefined ? -1 : BOARD_FOLDERS.indexOf(boardFolder(board))
  return rank < 0 ? BOARD_FOLDERS.length : rank
}
const FIRMWARE_FOLDERS = foldersOf(docPaths('firmware')).sort((a, b) => boardRank(a) - boardRank(b)
  || (firmwareOf(b)?.firmware.length ?? 0) - (firmwareOf(a)?.firmware.length ?? 0) || naturalOrder(folderTitle(a), folderTitle(b)))

/** Menu entries: boards, then firmware; in each folder the README, then its other Markdown files. */
const DOCS: Doc[] = (['board', 'firmware'] as const).flatMap((kind) => {
  const paths = docPaths(kind === 'board' ? 'hardware' : 'firmware')
  return (kind === 'board' ? BOARD_FOLDERS : FIRMWARE_FOLDERS).flatMap((folder) => paths
    .filter((path) => folderOf(path) === folder)
    .sort((a, b) => Number(b.endsWith('/README.md')) - Number(a.endsWith('/README.md')) || naturalOrder(a, b))
    .map((path): Doc => {
      const readme = path.endsWith('/README.md')
      const firmware = firmwareOf(folder)
      const note = !readme ? path.split('/')[2]
        : kind === 'board' ? (firmwareFor(folder.split('/')[1]).map(folderTitle).join(', ') || 'Board')
          : firmware ? `Firmware · ${boardsOf(firmware).map((id) => folderTitle(boardFolder(id))).join(', ')}` : 'Firmware'
      const heading = /^# (.+)$/m.exec(SOURCES.get(path) ?? '')?.[1]
      return { path, folder, kind, readme, note, title: readme ? folderTitle(folder) : heading ?? path.split('/')[2] }
    }))
})
const docByPath = new Map(DOCS.map((doc) => [doc.path, doc]))
const isDoc = (path: string) => docByPath.has(path)
/** README of a folder, the entry its links open. */
const readmeOf = (folder: string) => `${folder}/README.md`

/** Heading ids get a prefix: they share the page with the rest of the app. */
const ID_PREFIX = 'doc-'

/** Repository path of `href` relative to the file `from`; null if it is not a valid path. */
function resolvePath(from: string, href: string): string | null {
  let decoded: string
  try { decoded = decodeURI(href) } catch { return null }
  const parts = decoded.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** GitHub page of a repository path: a file (blob) or, without an extension, a folder (tree). */
const githubUrl = (path: string) =>
  `${REPOSITORY}/${/\.[^/]+$/.test(path) ? 'blob' : 'tree'}/main/${path.split('/').map(encodeURIComponent).join('/')}`

type Heading = Extract<Block, { kind: 'heading' }>

/** Buttons that open other folders' READMEs, comma separated; plain text for a folder without one. */
function FolderLinks({ folders, onOpen }: { folders: string[]; onOpen: (path: string) => void }) {
  return folders.map((folder, index) => <span key={folder}>
    {index > 0 && ', '}
    {isDoc(readmeOf(folder))
      ? <button className="docs-link" onClick={() => onOpen(readmeOf(folder))}>{folderTitle(folder)}</button>
      : folderTitle(folder)}
  </span>)
}

/** Header above the text: what the folder is, from its board.json / firmware.json, and the board <-> firmware links. */
function DocHeader({ doc, onOpen }: { doc: Doc; onOpen: (path: string) => void }) {
  const board = doc.kind === 'board' ? boardOf(doc.folder) : undefined
  const firmware = doc.kind === 'firmware' ? firmwareOf(doc.folder) : undefined
  const runs = board ? firmwareFor(board.id) : []
  return <header className="docs-header">
    <span className="docs-header-kind">{doc.kind === 'board' ? 'Board' : 'Firmware'} · {doc.folder}/</span>
    <strong>{folderTitle(doc.folder)}</strong>
    {(board ?? firmware) && <p>{(board ?? firmware)?.description}</p>}
    <dl>
      {board && <><dt>Firmware</dt><dd>{runs.length ? <FolderLinks folders={runs} onOpen={onOpen} /> : 'none yet'}</dd></>}
      {firmware && <>
        <dt>Board</dt><dd><FolderLinks folders={boardsOf(firmware).map(boardFolder)} onOpen={onOpen} /></dd>
        <dt>Emulators</dt>
        <dd>{firmware.firmware.map((program) => <div key={program.id}>
          {program.name}: {program.input} → {program.output}{program.outputName ? ` (${program.outputName})` : ''} · {program.mcu}, {program.clockHz / 1e6} MHz · video {program.videoDriver}, audio {program.audioDriver}
        </div>)}</dd>
      </>}
      {!doc.readme && <><dt>Folder</dt><dd><FolderLinks folders={[doc.folder]} onOpen={onOpen} /></dd></>}
    </dl>
  </header>
}

export function DocumentationPanel({ onClose }: { onClose: () => void }) {
  /** Open file and the heading to show (empty = top); a new object on every click, so the same anchor scrolls again. */
  const [view, setView] = useState<{ path: string; anchor: string }>({ path: DOCS[0]?.path ?? '', anchor: '' })
  const contentRef = useRef<HTMLDivElement>(null)
  const shownPath = useRef<string | null>(null)
  const doc = docByPath.get(view.path)
  const open = (path: string) => setView({ path, anchor: '' })

  const blocks = useMemo(() => parseMarkdown(SOURCES.get(view.path) ?? `# ${view.path || 'Documentation'}\n\nThis file is not in the build.`), [view.path])
  const sections = blocks.filter((block): block is Heading => block.kind === 'heading' && block.level === 2)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // Another file starts at its top (or its anchor) at once; a section of the same file scrolls smoothly.
  useEffect(() => {
    const box = contentRef.current
    if (!box) return
    const behavior: ScrollBehavior = shownPath.current === view.path ? 'smooth' : 'instant'
    shownPath.current = view.path
    const target = view.anchor ? box.querySelector(`#${CSS.escape(ID_PREFIX + view.anchor)}`) : null
    if (target) target.scrollIntoView({ block: 'start', behavior })
    else box.scrollTo({ top: 0, behavior })
  }, [view])

  const resolvers = useMemo((): MarkdownResolvers => ({
    image: (src) => {
      if (/^https:\/\//i.test(src)) return src
      const path = resolvePath(view.path, src)
      return path === null ? undefined : IMAGES.get(path)
    },
    link: (href) => {
      if (href.startsWith('#')) return { href, external: false, onClick: () => setView({ path: view.path, anchor: href.slice(1) }) }
      if (/^https?:\/\//i.test(href)) return { href, external: true }
      if (/^mailto:/i.test(href)) return { href, external: false }
      // Any other scheme (javascript:, data:, ...) or protocol-relative URL: no link.
      if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith('//')) return null
      const [file, anchor = ''] = href.split('#')
      const path = resolvePath(view.path, file)
      if (path === null) return null
      // A Markdown file in the panel, or a board / firmware folder (its README).
      const doc = isDoc(path) ? path : isDoc(readmeOf(path)) ? readmeOf(path) : null
      if (doc) {
        return { href: `${githubUrl(doc)}${anchor ? `#${anchor}` : ''}`, external: true, onClick: () => setView({ path: doc, anchor }) }
      }
      const image = IMAGES.get(path)
      return { href: image ?? githubUrl(path), external: true }
    },
  }), [view.path])

  return <section className="page-panel docs-panel" role="dialog" aria-label="Documentation">
    <header>
      <div><h2>Documentation</h2><p>Boards and firmware notes from the repository</p></div>
      <button className="panel-close" aria-label="Close documentation" title="Close (Esc)" onClick={onClose}>×</button>
    </header>
    <div className="docs-body">
      <nav className="docs-menu" aria-label="Documents">
        {DOCS.map((entry, index) => {
          const active = entry.path === view.path
          const group = index === 0 || DOCS[index - 1].kind !== entry.kind
          return <div key={entry.path} className={entry.readme ? 'docs-entry' : 'docs-entry sub'}>
            {group && <span className="docs-group">{entry.kind === 'board' ? 'Hardware' : 'Firmware'}</span>}
            <button className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}
              title={entry.path} onClick={() => open(entry.path)}>
              <strong>{entry.title}</strong><span>{entry.note}</span>
            </button>
            {active && sections.length > 0 && <ul className="docs-toc" aria-label={`${entry.title} sections`}>
              {sections.map((section) => <li key={section.id}>
                <button onClick={() => setView({ path: entry.path, anchor: section.id })}>{plainText(section.text)}</button>
              </li>)}
            </ul>}
          </div>
        })}
        <a className="docs-source" href={githubUrl(view.path)} target="_blank" rel="noopener noreferrer">{view.path} on GitHub ↗</a>
      </nav>
      <div className="docs-content" ref={contentRef} tabIndex={0} aria-label={`${view.path} text`}>
        {doc && <DocHeader doc={doc} onOpen={open} />}
        <article className="markdown">
          <MarkdownBlocks blocks={blocks} resolvers={resolvers} idPrefix={ID_PREFIX} />
        </article>
      </div>
    </div>
  </section>
}
