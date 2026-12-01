import { useEffect, useMemo, useRef, useState } from 'react'
import { MarkdownBlocks, type MarkdownResolvers } from './Markdown'
import { parseMarkdown, plainText, type Block } from './markdownParse'

/**
 * Documentation (☰ menu): the repository's Markdown files and pictures, bundled at build time, in a full-height
 * panel. Left menu: one entry per file, with the sections of the open file; right: the text, scrolled by hand.
 * Links between the files open in the panel, other repository files on GitHub, web links in a new tab.
 */

const REPOSITORY = 'https://github.com/chaveiro/Analog-Video-Lab'

/** Repository path of a glob key: '../../../docs/x.md' -> 'docs/x.md'. */
const byRepoPath = (modules: Record<string, string>) =>
  new Map(Object.entries(modules).map(([key, value]) => [key.replace(/^(\.\.\/)+/, ''), value]))

const SOURCES = byRepoPath(import.meta.glob<string>(
  ['../../../hardware/README.md', '../../../firmware/encoder+decoder/PROTOCOL.md', '../../../firmware/encoder+decoder/README.md'],
  { query: '?raw', import: 'default', eager: true }))
const IMAGES = byRepoPath(import.meta.glob<string>(
  ['../../../docs/img/*.{png,jpg,gif}', '../../../hardware/*.{png,jpg,gif}', '../../../firmware/encoder+decoder/img/*.{png,jpg,gif}', '!**/analog-video-lab.png'],
  { query: '?url', import: 'default', eager: true }))

const DOCS = [
  { path: 'hardware/README.md', title: 'Hardware', note: 'Board, schematic, pins' },
  { path: 'firmware/encoder+decoder/PROTOCOL.md', title: 'Protocol', note: 'Coded signal, timing, key' },
  { path: 'firmware/encoder+decoder/README.md', title: 'Firmware', note: 'Encoder and decoder' },
] as const
type DocPath = typeof DOCS[number]['path']
const isDoc = (path: string): path is DocPath => DOCS.some((doc) => doc.path === path)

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

export function DocumentationPanel({ onClose }: { onClose: () => void }) {
  /** Open file and the heading to show (empty = top); a new object on every click, so the same anchor scrolls again. */
  const [view, setView] = useState<{ path: DocPath; anchor: string }>({ path: DOCS[0].path, anchor: '' })
  const contentRef = useRef<HTMLDivElement>(null)
  const shownPath = useRef<DocPath | null>(null)

  const blocks = useMemo(() => parseMarkdown(SOURCES.get(view.path) ?? `# ${view.path}\n\nThis file is not in the build.`), [view.path])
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
      if (isDoc(path)) {
        return { href: `${githubUrl(path)}${anchor ? `#${anchor}` : ''}`, external: true, onClick: () => setView({ path, anchor }) }
      }
      const image = IMAGES.get(path)
      return { href: image ?? githubUrl(path), external: true }
    },
  }), [view.path])

  return <section className="page-panel docs-panel" role="dialog" aria-label="Documentation">
    <header>
      <div><h2>Documentation</h2><p>Hardware, protocol and firmware notes from the repository</p></div>
      <button className="panel-close" aria-label="Close documentation" title="Close (Esc)" onClick={onClose}>×</button>
    </header>
    <div className="docs-body">
      <nav className="docs-menu" aria-label="Documents">
        {DOCS.map((doc) => {
          const open = doc.path === view.path
          return <div key={doc.path} className="docs-entry">
            <button className={open ? 'active' : undefined} aria-current={open ? 'page' : undefined}
              title={doc.path} onClick={() => setView({ path: doc.path, anchor: '' })}>
              <strong>{doc.title}</strong><span>{doc.note}</span>
            </button>
            {open && sections.length > 0 && <ul className="docs-toc" aria-label={`${doc.title} sections`}>
              {sections.map((section) => <li key={section.id}>
                <button onClick={() => setView({ path: doc.path, anchor: section.id })}>{plainText(section.text)}</button>
              </li>)}
            </ul>}
          </div>
        })}
        <a className="docs-source" href={githubUrl(view.path)} target="_blank" rel="noopener noreferrer">{view.path} on GitHub ↗</a>
      </nav>
      <div className="docs-content" ref={contentRef} tabIndex={0} aria-label={`${view.path} text`}>
        <article className="markdown">
          <MarkdownBlocks blocks={blocks} resolvers={resolvers} idPrefix={ID_PREFIX} />
        </article>
      </div>
    </div>
  </section>
}
