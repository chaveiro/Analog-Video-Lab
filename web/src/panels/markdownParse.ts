/**
 * Markdown parser for the repository notes (GitHub-flavoured subset): headings, paragraphs, lists (nested,
 * ordered), tables, fenced code, block quotes, rules and stand-alone images. Inline syntax stays as text in the
 * blocks; Markdown.tsx renders it.
 */

export type Block =
  | { kind: 'heading'; level: number; text: string; id: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'image'; alt: string; src: string }
  | { kind: 'code'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { kind: 'table'; head: string[]; align: Align[]; rows: string[][] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'rule' }

type Align = 'left' | 'center' | 'right' | undefined

const FENCE = /^\s*```/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^\s*>\s?/
const LIST_ITEM = /^(\s*)([*+-]|\d{1,9}[.)])\s+(.*)$/
const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/
const IMAGE_ONLY = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/

const indentOf = (line: string) => line.length - line.trimStart().length

/** Starts another block (ends a paragraph). */
const startsBlock = (line: string, next: string | undefined) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) ||
  (line.trimStart().startsWith('|') && next !== undefined && TABLE_DIVIDER.test(next))

/** Table row cells, split at `|` outside code spans. */
function splitRow(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  let code = false
  for (let index = 0; index < row.length; index++) {
    const char = row[index]
    if (char === '\\' && row[index + 1] === '|') { cell += '|'; index++; continue }
    if (char === '`') code = !code
    if (char === '|' && !code) { cells.push(cell.trim()); cell = ''; continue }
    cell += char
  }
  cells.push(cell.trim())
  return cells
}

/** Plain text of inline Markdown (heading ids, section menus). */
export const plainText = (text: string) => text
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[`*_]/g, '')

/** GitHub-style heading id: lower case, punctuation removed, spaces to hyphens. */
const slugify = (text: string) =>
  plainText(text).toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

/** Parses Markdown into blocks; heading ids are unique within the document. */
export function parseMarkdown(source: string): Block[] {
  const ids = new Map<string, number>()
  const uniqueId = (text: string) => {
    const base = slugify(text)
    const count = ids.get(base) ?? 0
    ids.set(base, count + 1)
    return count ? `${base}-${count}` : base
  }
  return parseBlocks(source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), uniqueId)
}

function parseBlocks(lines: string[], uniqueId: (text: string) => string): Block[] {
  const blocks: Block[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) { index++; continue }

    if (FENCE.test(line)) {
      const indent = indentOf(line)
      const code: string[] = []
      index++
      while (index < lines.length && !FENCE.test(lines[index])) {
        code.push(lines[index].slice(Math.min(indent, indentOf(lines[index]))))
        index++
      }
      index++
      blocks.push({ kind: 'code', text: code.join('\n') })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2], id: uniqueId(heading[2]) })
      index++
      continue
    }

    if (RULE.test(line)) { blocks.push({ kind: 'rule' }); index++; continue }

    if (line.trimStart().startsWith('|') && index + 1 < lines.length && TABLE_DIVIDER.test(lines[index + 1])) {
      const head = splitRow(line)
      const align = splitRow(lines[index + 1]).map((cell): Align =>
        cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : undefined)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index].trimStart().startsWith('|')) rows.push(splitRow(lines[index++]))
      blocks.push({ kind: 'table', head, align, rows })
      continue
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = []
      while (index < lines.length && QUOTE.test(lines[index])) quoted.push(lines[index++].replace(QUOTE, ''))
      blocks.push({ kind: 'quote', blocks: parseBlocks(quoted, uniqueId) })
      continue
    }

    if (LIST_ITEM.test(line)) {
      const [list, next] = parseList(lines, index, uniqueId)
      blocks.push(list)
      index = next
      continue
    }

    const paragraph = [line.trim()]
    index++
    while (index < lines.length && lines[index].trim() && !startsBlock(lines[index], lines[index + 1])) {
      paragraph.push(lines[index++].trim())
    }
    const text = paragraph.join('\n')
    const image = IMAGE_ONLY.exec(text)
    blocks.push(image ? { kind: 'image', alt: image[1], src: image[2] } : { kind: 'paragraph', text })
  }
  return blocks
}

/** A list starting at `start`: items at the same indent; deeper lines belong to the item (nested blocks). */
function parseList(lines: string[], start: number, uniqueId: (text: string) => string): [Block, number] {
  const first = LIST_ITEM.exec(lines[start])!
  const indent = first[1].length
  const ordered = /\d/.test(first[2])
  const sameList = (match: RegExpExecArray | null) => !!match && match[1].length === indent && /\d/.test(match[2]) === ordered
  const items: Block[][] = []
  let index = start
  while (index < lines.length) {
    const item = LIST_ITEM.exec(lines[index])
    if (!sameList(item)) break
    const content = indent + item![2].length + 1
    const body = [item![3]]
    index++
    while (index < lines.length) {
      const line = lines[index]
      if (!line.trim()) {
        // A blank line continues the item only if indented content follows.
        let next = index + 1
        while (next < lines.length && !lines[next].trim()) next++
        if (next < lines.length && indentOf(lines[next]) >= content) { body.push(''); index++; continue }
        break
      }
      const deeper = indentOf(line) >= content || (indentOf(line) > indent && LIST_ITEM.test(line))
      if (deeper) { body.push(line.slice(Math.min(content, indentOf(line)))); index++; continue }
      // Lazy continuation of the item's paragraph.
      if (!startsBlock(line, lines[index + 1]) && body[body.length - 1].trim()) { body.push(line.trim()); index++; continue }
      break
    }
    items.push(parseBlocks(body, uniqueId))
    // A blank line between items keeps the list going.
    let next = index
    while (next < lines.length && !lines[next].trim()) next++
    if (next < lines.length && sameList(LIST_ITEM.exec(lines[next]))) index = next
    else break
  }
  return [{ kind: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items }, index]
}
