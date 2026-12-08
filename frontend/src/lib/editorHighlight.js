import { fromMarkdown } from 'mdast-util-from-markdown'
import { escapeHtml } from './html.js'

// Editor backdrop (syntax layer) highlighting is driven by mdast-util-from-markdown
// (the CommonMark/micromark parser used by remark) instead of hand-rolled text
// matching. It reports exact character offsets for each markdown construct, so the
// overlay always aligns with the textarea, and `_italic_` follows real CommonMark
// rules: `one_book` (intraword), `_ word` / `word _` and unmatched lone underscores
// never italicize, while genuine `_word_` pairs do -- a stray `_` can no longer
// sweep the rest of the document into an italic span.
const MDAST_CLASSES = {
  heading: 'hljs-section',
  code: 'hljs-code',
  inlineCode: 'hljs-code',
  emphasis: 'hljs-emphasis',
  strong: 'hljs-strong',
  blockquote: 'hljs-quote',
  thematicBreak: 'hljs-bullet',
  link: 'hljs-link',
  image: 'hljs-link',
  html: 'hljs-comment',
}
const MATH_SPANS_RE = /(\$\$[\s\S]*?\$\$)|(\\\[([\s\S]*?)\\\])|(\\\((.+?)\\\))|((?<!\\)\$[^\n$]+?\$)/g

export function markdownClassMap(source) {
  const classes = new Array(source.length).fill(null)
  const addRange = (start, end, cls) => {
    start = Math.max(0, start)
    end = Math.min(source.length, end)
    for (let i = start; i < end; i++) (classes[i] ||= []).push(cls)
  }
  const collectCodeRanges = (tree) => {
    const codeRanges = []
    const walk = (node) => {
      if (node.position && ((node.type === 'code' && /^\s{0,3}(?:```|~~~)/.test(source.slice(node.position.start.offset, node.position.end.offset))) || node.type === 'inlineCode')) {
        codeRanges.push([node.position.start.offset, node.position.end.offset])
      }
      for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
    return codeRanges
  }
  const codeRanges = collectCodeRanges(fromMarkdown(source))
  const mathRanges = []
  for (const match of source.matchAll(MATH_SPANS_RE)) {
    const start = match.index
    const end = start + match[0].length
    if (!codeRanges.some(([codeStart, codeEnd]) => start < codeEnd && codeStart < end)) {
      mathRanges.push([start, end])
    }
  }
  const markdownSource = source.split('')
  for (const [start, end] of mathRanges) {
    for (let i = start; i < end; i++) {
      if (markdownSource[i] !== '\r' && markdownSource[i] !== '\n') markdownSource[i] = 'x'
    }
  }
  const walk = (node) => {
    if (node.position) {
      const { start, end } = node.position
      let cls = MDAST_CLASSES[node.type]
      // Fenced blocks (```/~~~, optionally indented <=3 spaces) are real code;
      // indented code blocks are disabled app-wide, so leave them plain text.
      if (node.type === 'code' && !/^\s{0,3}(?:```|~~~)/.test(source.slice(start.offset, end.offset))) {
        cls = null
      }
      if (cls) addRange(start.offset, end.offset, cls)
      if (node.type === 'listItem') {
        // color only the bullet / ordered marker (plus its trailing spaces)
        const first = node.children?.[0]
        if (first?.position) addRange(start.offset, first.position.start.offset, 'hljs-bullet')
      }
    }
    for (const child of node.children ?? []) walk(child)
  }
  // Mask LaTeX before parsing Markdown so underscores inside formulas cannot
  // open an emphasis span that leaks into later equations or prose. Replacing
  // characters with non-whitespace placeholders also prevents a leading
  // equation from becoming an indented code block; offsets stay unchanged.
  walk(fromMarkdown(markdownSource.join('')))
  for (const [start, end] of mathRanges) {
    addRange(start, end, 'hljs-math')
  }
  return classes
}

export function renderBackdropHtml(source, findRange) {
  const classes = markdownClassMap(source)
  let html = ''
  let i = 0
  while (i < source.length) {
    const key = classes[i] ? [...classes[i]].sort().join(' ') : null
    const isFindMatch = Boolean(findRange && i >= findRange[0] && i < findRange[1])
    let j = i + 1
    while (j < source.length && (classes[j] ? [...classes[j]].sort().join(' ') : null) === key && Boolean(findRange && j >= findRange[0] && j < findRange[1]) === isFindMatch) j++
    const chunk = escapeHtml(source.slice(i, j))
    const spanClasses = [key, isFindMatch ? 'find-active' : null].filter(Boolean).join(' ')
    html += spanClasses ? `<span class="${spanClasses}">${chunk}</span>` : chunk
    i = j
  }
  return html
}
