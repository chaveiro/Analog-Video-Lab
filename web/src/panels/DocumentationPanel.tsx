import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BoardManifest, FirmwareManifest } from '../lab/manifests'
import { MarkdownBlocks, type MarkdownResolvers } from './Markdown'
import { parseMarkdown, plainText } from './markdownParse'
import { DocumentIcon } from './icons'
import { PanelBar, PanelHeading } from './PanelHeading'

/**
 * Documentation (☰ menu): the repository's own Markdown files and pictures, read where they are (bundled at build
 * time, never copied), in a full-height panel. Left: a tree menu in three sections – the lab (the root README and
 * the lab's other READMEs), the firmware (`firmware/README.md`, then every firmware folder) and the hardware
 * (`hardware/README.md`, then every board folder) – each document with its chapters (## and ###), and About at the
 * end. The open document, its chapter (followed while scrolling) and their parents are highlighted and expanded;
 * the rest is collapsed and can be expanded with its ▸ without opening it. Right: a header from the folder's
 * `board.json` / `firmware.json` (description, board <-> firmware links) and the text. Links between the files
 * open in the panel, other repository files on GitHub, web links in a new tab.
 */

const REPOSITORY = 'https://github.com/chaveiro/Analog-Video-Lab'

/** This file's folder, from the repository root: glob keys are relative to it. */
const HERE = ['web', 'src', 'panels']
/** Repository path of a glob key: '../../../docs/x.md' -> 'docs/x.md', '../../README.md' -> 'web/README.md'. */
const repoPath = (key: string) => {
  const parts = [...HERE]
  for (const part of key.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  }
  return parts.join('/')
}
const byRepoPath = <T,>(modules: Record<string, T>) =>
  new Map(Object.entries(modules).map(([key, value]) => [repoPath(key), value]))

/** The project's READMEs and every Markdown file directly inside a board or firmware folder: new folders appear
 *  without code changes. */
const SOURCES = byRepoPath(import.meta.glob<string>(
  ['../../../README.md', '../../../web/README.md', '../../../deployment/README.md',
    '../../../hardware/README.md', '../../../firmware/README.md', '../../../hardware/*/*.md', '../../../firmware/*/*.md'],
  { query: '?raw', import: 'default', eager: true }))
const IMAGES = byRepoPath(import.meta.glob<string>(
  ['../../../docs/img/*.{png,jpg,gif}', '../../../hardware/*/**/*.{png,jpg,gif}', '../../../firmware/*/**/*.{png,jpg,gif}'],
  { query: '?url', import: 'default', eager: true }))

/** The manifests (hardware/board.schema.json, firmware/firmware.schema.json), by repository path. */
const BOARDS = byRepoPath(import.meta.glob<BoardManifest>('../../../hardware/*/board.json', { import: 'default', eager: true }))
const FIRMWARE = byRepoPath(import.meta.glob<FirmwareManifest>('../../../firmware/*/firmware.json', { import: 'default', eager: true }))

type SectionId = 'lab' | 'firmware' | 'hardware'
/** One document: a Markdown file, in a section and (board / firmware files) a folder. */
type Doc = { path: string; section: SectionId; folder: string | null; title: string; note: string }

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
/** First `# ` heading of a file. */
const titleOf = (path: string) => /^# (.+)$/m.exec(SOURCES.get(path) ?? '')?.[1]?.trim()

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

/** A folder's documents: its README first, then its other Markdown files (e.g. PROTOCOL.md). */
const folderDocs = (section: SectionId, folder: string): Doc[] => docPaths(section)
  .filter((path) => folderOf(path) === folder)
  .sort((a, b) => Number(b.endsWith('/README.md')) - Number(a.endsWith('/README.md')) || naturalOrder(a, b))
  .map((path) => {
    const readme = path.endsWith('/README.md')
    const firmware = firmwareOf(folder)
    const note = !readme ? path.split('/')[2]
      : section === 'hardware' ? (firmwareFor(folder.split('/')[1]).map(folderTitle).join(', ') || 'Board')
        : firmware ? boardsOf(firmware).map((id) => folderTitle(boardFolder(id))).join(', ') : 'Firmware'
    return { path, section, folder, note, title: readme ? folderTitle(folder) : titleOf(path) ?? path.split('/')[2] }
  })

/** A section of the menu: its own document (the overview it opens), then its folders (or more documents). */
type MenuSection = { id: SectionId; index: Doc | null; groups: Doc[][] }
const indexDoc = (section: SectionId, path: string): Doc | null =>
  SOURCES.has(path) ? { path, section, folder: null, title: titleOf(path) ?? path, note: path } : null
const SECTIONS: MenuSection[] = [
  {
    id: 'lab',
    index: indexDoc('lab', 'README.md'),
    groups: ['web/README.md', 'deployment/README.md'].flatMap((path) => { const doc = indexDoc('lab', path); return doc ? [[doc]] : [] }),
  },
  { id: 'firmware', index: indexDoc('firmware', 'firmware/README.md'), groups: FIRMWARE_FOLDERS.map((folder) => folderDocs('firmware', folder)) },
  { id: 'hardware', index: indexDoc('hardware', 'hardware/README.md'), groups: BOARD_FOLDERS.map((folder) => folderDocs('hardware', folder)) },
]
const SECTION_LABEL: Record<SectionId, string> = { lab: 'Analog Video Lab', firmware: 'Firmware', hardware: 'Hardware' }

const DOCS: Doc[] = SECTIONS.flatMap((section) => [...(section.index ? [section.index] : []), ...section.groups.flat()])
const docByPath = new Map(DOCS.map((doc) => [doc.path, doc]))
const isDoc = (path: string) => docByPath.has(path)
/** README of a folder, the entry its links open. */
const readmeOf = (folder: string) => `${folder}/README.md`

/** Chapters of a document: its ## headings, each with its ### headings (parsed once, same ids as the text). */
type Chapter = { id: string; text: string; children: Chapter[] }
const chapterCache = new Map<string, Chapter[]>()
function chaptersOf(path: string): Chapter[] {
  const cached = chapterCache.get(path)
  if (cached) return cached
  const chapters: Chapter[] = []
  for (const block of parseMarkdown(SOURCES.get(path) ?? '')) {
    if (block.kind !== 'heading') continue
    const chapter = { id: block.id, text: plainText(block.text), children: [] }
    if (block.level === 2) chapters.push(chapter)
    else if (block.level === 3 && chapters.length > 0) chapters[chapters.length - 1].children.push(chapter)
  }
  chapterCache.set(path, chapters)
  return chapters
}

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

/** Buttons that open other folders' READMEs, comma separated; plain text for a folder without one. */
function FolderLinks({ folders, onOpen }: { folders: string[]; onOpen: (path: string) => void }) {
  return folders.map((folder, index) => <span key={folder}>
    {index > 0 && ', '}
    {isDoc(readmeOf(folder))
      ? <button className="docs-link" onClick={() => onOpen(readmeOf(folder))}>{folderTitle(folder)}</button>
      : folderTitle(folder)}
  </span>)
}

/** Header above a board or firmware folder's text: what it is, from its board.json / firmware.json, and the
 *  board <-> firmware links. */
function DocHeader({ doc, onOpen }: { doc: Doc; onOpen: (path: string) => void }) {
  if (!doc.folder) return null
  const board = doc.section === 'hardware' ? boardOf(doc.folder) : undefined
  const firmware = doc.section === 'firmware' ? firmwareOf(doc.folder) : undefined
  const runs = board ? firmwareFor(board.id) : []
  return <header className="docs-header">
    <span className="docs-header-kind">{doc.section === 'hardware' ? 'Board' : 'Firmware'} · {doc.folder}/</span>
    <strong>{folderTitle(doc.folder)}</strong>
    {(board ?? firmware) && <p>{(board ?? firmware)?.description}</p>}
    <dl>
      {board && <>
        <dt>Drivers</dt><dd>board {board.boardDriver}, video {board.videoDriver}, audio {board.audioDriver}</dd>
        <dt>Firmware</dt><dd>{runs.length ? <FolderLinks folders={runs} onOpen={onOpen} /> : 'none yet'}</dd>
      </>}
      {firmware && <>
        <dt>Board</dt><dd><FolderLinks folders={boardsOf(firmware).map(boardFolder)} onOpen={onOpen} /></dd>
        <dt>Emulators</dt>
        <dd>{firmware.firmware.map((program) => <div key={program.id}>
          {program.name}: {program.input} → {program.output}{program.outputName ? ` (${program.outputName})` : ''} · {program.mcu}, {program.clockHz / 1e6} MHz · board {boardOf(boardFolder(program.board))?.name ?? program.board}
        </div>)}</dd>
      </>}
      {!doc.path.endsWith('/README.md') && <><dt>Folder</dt><dd><FolderLinks folders={[doc.folder]} onOpen={onOpen} /></dd></>}
    </dl>
  </header>
}

/** A menu node: a section, a document or a chapter. `current`: on the path to what is open (expanded unless the
 *  user collapsed it); `active`: what is open (the document, or the chapter being read). */
type MenuNode = { key: string; label: string; note?: string; title?: string; kind: 'section' | 'doc' | 'chapter' | 'about'; active: boolean; current: boolean; onSelect: () => void; children: MenuNode[] }

function MenuTree({ nodes, isOpen, onToggle, depth = 0 }: { nodes: MenuNode[]; isOpen: (node: MenuNode) => boolean; onToggle: (node: MenuNode) => void; depth?: number }): ReactNode {
  return <ul className={depth === 0 ? 'docs-tree' : undefined} role={depth === 0 ? 'tree' : 'group'}>
    {nodes.map((node) => {
      const open = node.children.length > 0 && isOpen(node)
      const classes = [`docs-node ${node.kind}`, node.active && 'active', node.current && 'current'].filter(Boolean).join(' ')
      return <li key={node.key} role="treeitem" aria-expanded={node.children.length ? open : undefined} aria-selected={node.active}>
        <div className={classes} style={{ paddingLeft: `${8 + depth * 14}px` }}>
          {node.children.length > 0
            ? <button className="docs-toggle" aria-label={`${open ? 'Collapse' : 'Expand'} ${node.label}`} title={open ? 'Collapse' : 'Expand'}
              onClick={() => onToggle(node)}>{open ? '▾' : '▸'}</button>
            : <span className="docs-toggle" aria-hidden="true" />}
          <button className="docs-label" title={node.title} aria-current={node.active ? 'page' : undefined} onClick={node.onSelect}>
            <strong>{node.label}</strong>{node.note && <span>{node.note}</span>}
          </button>
        </div>
        {open && <MenuTree nodes={node.children} isOpen={isOpen} onToggle={onToggle} depth={depth + 1} />}
      </li>
    })}
  </ul>
}

export function DocumentationPanel({ onClose, onAbout }: { onClose: () => void; onAbout: () => void }) {
  /** Open file and the heading to show (empty = top); a new object on every click, so the same anchor scrolls again. */
  const [view, setView] = useState<{ path: string; anchor: string }>({ path: DOCS[0]?.path ?? '', anchor: '' })
  /** Chapter being read (the last heading scrolled past), followed in the menu. */
  const [reading, setReading] = useState('')
  /** Expand / collapse chosen by hand, by node key; reset when another document opens. */
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const contentRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const shownPath = useRef<string | null>(null)
  const doc = docByPath.get(view.path)
  /** Open a document (at a heading); another document gets the menu expanded on its path only. */
  const open = useCallback((path: string, anchor = '') => {
    if (path !== view.path) setToggled({})
    setView({ path, anchor })
  }, [view.path])

  const blocks = useMemo(() => parseMarkdown(SOURCES.get(view.path) ?? `# ${view.path || 'Documentation'}\n\nThis file is not in the build.`), [view.path])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // Follow the chapter being read: the last ## / ### heading above the top of the text.
  useEffect(() => {
    const box = contentRef.current
    if (!box) return
    const onScroll = () => {
      const top = box.getBoundingClientRect().top + 24
      let current = ''
      for (const heading of box.querySelectorAll<HTMLElement>('article h2[id], article h3[id]')) {
        if (heading.getBoundingClientRect().top > top) break
        current = heading.id.slice(ID_PREFIX.length)
      }
      setReading(current)
    }
    onScroll()
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => box.removeEventListener('scroll', onScroll)
  }, [view.path])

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

  /** The menu: sections, documents (a folder's README with its other files), chapters; About last. */
  const menu = useMemo((): MenuNode[] => {
    const chapterNodes = (path: string, chapters: Chapter[]): MenuNode[] => chapters.map((chapter) => {
      const children = chapterNodes(path, chapter.children)
      const active = path === view.path && chapter.id === reading
      return {
        key: `c:${path}#${chapter.id}`, label: chapter.text, kind: 'chapter', active,
        current: active || children.some((child) => child.active), onSelect: () => open(path, chapter.id), children,
      }
    })
    const docNode = (entry: Doc, more: Doc[] = []): MenuNode => {
      const chapters = chapterNodes(entry.path, chaptersOf(entry.path))
      const children = [...chapters, ...more.map((other) => docNode(other))]
      const active = entry.path === view.path && !chapters.some((child) => child.current)
      return {
        key: `d:${entry.path}`, label: entry.title, note: entry.note, title: entry.path, kind: 'doc', active,
        current: entry.path === view.path || children.some((child) => child.current), onSelect: () => open(entry.path), children,
      }
    }
    const sections = SECTIONS.map((section): MenuNode => {
      const chapters = section.index ? chapterNodes(section.index.path, chaptersOf(section.index.path)) : []
      const children = [...chapters, ...section.groups.map(([first, ...more]) => docNode(first, more))]
      const active = section.index?.path === view.path && !chapters.some((child) => child.current)
      return {
        key: `s:${section.id}`, label: SECTION_LABEL[section.id], note: section.index?.path, title: section.index?.path, kind: 'section',
        active, current: section.index?.path === view.path || children.some((child) => child.current),
        onSelect: () => section.index ? open(section.index.path) : undefined, children,
      }
    })
    return [...sections, { key: 'about', label: 'About', note: 'Credits', kind: 'about', active: false, current: false, onSelect: onAbout, children: [] }]
  }, [view.path, reading, onAbout, open])

  const isOpen = (node: MenuNode) => toggled[node.key] ?? node.current
  const toggle = (node: MenuNode) => setToggled((state) => ({ ...state, [node.key]: !isOpen(node) }))

  // Keep the highlighted item in sight in the menu.
  useEffect(() => {
    navRef.current?.querySelector('.docs-node.active')?.scrollIntoView({ block: 'nearest' })
  }, [view.path, reading])

  const resolvers = useMemo((): MarkdownResolvers => ({
    image: (src) => {
      if (/^https:\/\//i.test(src)) return src
      const path = resolvePath(view.path, src)
      return path === null ? undefined : IMAGES.get(path)
    },
    link: (href) => {
      if (href.startsWith('#')) return { href, external: false, onClick: () => open(view.path, href.slice(1)) }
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
        return { href: `${githubUrl(doc)}${anchor ? `#${anchor}` : ''}`, external: true, onClick: () => open(doc, anchor) }
      }
      const image = IMAGES.get(path)
      return { href: image ?? githubUrl(path), external: true }
    },
  }), [view.path, open])

  return <section className="page-panel docs-panel" role="dialog" aria-label="Documentation">
    <header><PanelBar corner={<button className="panel-close" aria-label="Close documentation" title="Close (Esc)" onClick={onClose}>×</button>}>
      <PanelHeading icon={<DocumentIcon className="panel-icon" />} title="Documentation">The lab, firmware and hardware notes of the repository</PanelHeading>
    </PanelBar></header>
    <div className="docs-body">
      <nav className="docs-menu" aria-label="Documents" ref={navRef}>
        <MenuTree nodes={menu} isOpen={isOpen} onToggle={toggle} />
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
