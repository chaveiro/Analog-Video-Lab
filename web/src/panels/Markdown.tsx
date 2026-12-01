import { Fragment, type ReactNode } from 'react'
import type { Block } from './markdownParse'

/**
 * Renders the parsed Markdown of the repository notes (markdownParse.ts) with its inline syntax: code spans,
 * images, links, bold, italic and bare URLs. It builds React elements (no HTML injection); links and images go
 * through the caller's resolvers.
 */

/** How a link renders: its href, whether it opens a new tab, and an optional click handler (in-panel navigation). */
export type LinkTarget = { href: string; external: boolean; onClick?: () => void }

export type MarkdownResolvers = {
  /** null = not a safe/known link: the text is shown without a link. */
  link: (href: string) => LinkTarget | null
  /** URL of an image, or undefined when it is not available. */
  image: (src: string) => string | undefined
}

/**
 * Inline syntax, in priority order: escape, code span, image, link, bold, italic (* or _), bare URL.
 * Italic markers must not touch a word on the outside, so `a*b` and snake_case stay literal.
 */
const INLINE = new RegExp([
  /\\([\\`*_{}[\]()#+\-.!|>~])/.source,
  /(`+)([^`]|[^`][\s\S]*?[^`])\2(?!`)/.source,
  /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.source,
  /\[((?:[^[\]`]|`[^`]*`)+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.source,
  /\*\*(?=\S)([\s\S]+?)\*\*/.source,
  /(?<![\w*\\])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![\w*])/.source,
  /(?<![\w\\])_(?=[^\s_])([^_]+?)(?<=\S)_(?!\w)/.source,
  /(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/.source,
].join('|'), 'g')

function renderInline(text: string, resolvers: MarkdownResolvers, keyPrefix = ''): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let count = 0
  const key = () => `${keyPrefix}${count++}`
  const pushText = (value: string) => {
    // Line breaks inside a paragraph are spaces.
    if (value) nodes.push(value.replace(/\n/g, ' '))
  }
  for (const match of text.matchAll(INLINE)) {
    pushText(text.slice(last, match.index))
    last = match.index + match[0].length
    const [, escaped, , code, alt, src, label, href, bold, starItalic, underscoreItalic, url] = match
    if (escaped !== undefined) nodes.push(escaped)
    else if (code !== undefined) nodes.push(<code key={key()}>{code.trim() || code}</code>)
    else if (src !== undefined) {
      const imageUrl = resolvers.image(src)
      nodes.push(imageUrl ? <img key={key()} src={imageUrl} alt={alt} loading="lazy" /> : <span key={key()}>{alt}</span>)
    } else if (href !== undefined) nodes.push(renderLink(href, renderInline(label, resolvers, `${key()}.`), resolvers, key()))
    else if (bold !== undefined) nodes.push(<strong key={key()}>{renderInline(bold, resolvers, `${key()}.`)}</strong>)
    else if (starItalic !== undefined || underscoreItalic !== undefined) {
      nodes.push(<em key={key()}>{renderInline(starItalic ?? underscoreItalic, resolvers, `${key()}.`)}</em>)
    } else if (url !== undefined) nodes.push(renderLink(url, url, resolvers, key()))
  }
  pushText(text.slice(last))
  return nodes
}

function renderLink(href: string, children: ReactNode, resolvers: MarkdownResolvers, key: string): ReactNode {
  const target = resolvers.link(href)
  if (!target) return <Fragment key={key}>{children}</Fragment>
  return <a key={key} href={target.href}
    {...(target.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    onClick={target.onClick && ((event) => {
      // Ctrl/Cmd/Shift-click and middle click keep the browser behaviour (new tab with the href).
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
      event.preventDefault()
      target.onClick!()
    })}>{children}</a>
}

/** Renders parsed blocks; heading ids get `idPrefix` (they share the page with other elements). */
export function MarkdownBlocks({ blocks, resolvers, idPrefix }: { blocks: Block[]; resolvers: MarkdownResolvers; idPrefix: string }) {
  return <>{blocks.map((block, index) => renderBlock(block, `${index}`, resolvers, idPrefix))}</>
}

function renderBlock(block: Block, key: string, resolvers: MarkdownResolvers, idPrefix: string): ReactNode {
  switch (block.kind) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1'
      return <Tag key={key} id={`${idPrefix}${block.id}`}>{renderInline(block.text, resolvers)}</Tag>
    }
    case 'paragraph':
      return <p key={key}>{renderInline(block.text, resolvers)}</p>
    case 'image': {
      const url = resolvers.image(block.src)
      if (!url) return <p key={key} className="missing-image">[{block.alt || block.src}]</p>
      return <figure key={key}>
        <a href={url} target="_blank" rel="noopener noreferrer" title="Open full size in a new tab">
          <img src={url} alt={block.alt} loading="lazy" />
        </a>
        {block.alt && <figcaption>{block.alt}</figcaption>}
      </figure>
    }
    case 'code':
      return <pre key={key}><code>{block.text}</code></pre>
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>
        {item.map((child, childIndex) => renderBlock(child, `${index}.${childIndex}`, resolvers, idPrefix))}
      </li>)
      return block.ordered
        ? <ol key={key} start={block.start === 1 ? undefined : block.start}>{items}</ol>
        : <ul key={key}>{items}</ul>
    }
    case 'table':
      return <div key={key} className="table-scroll"><table>
        <thead><tr>{block.head.map((cell, index) =>
          <th key={index} style={{ textAlign: block.align[index] }}>{renderInline(cell, resolvers)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{block.head.map((_, index) =>
          <td key={index} style={{ textAlign: block.align[index] }}>{renderInline(row[index] ?? '', resolvers)}</td>)}</tr>)}</tbody>
      </table></div>
    case 'quote':
      return <blockquote key={key}>{block.blocks.map((child, index) => renderBlock(child, `${key}.${index}`, resolvers, idPrefix))}</blockquote>
    case 'rule':
      return <hr key={key} />
  }
}
