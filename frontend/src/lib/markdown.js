import { marked } from 'marked'
import hljs from 'highlight.js/lib/common'
import markdownLang from 'highlight.js/lib/languages/markdown'
import katex from 'katex'
import { escapeHtml } from './html.js'

// Register Markdown language with highlight.js if not already present
if (!hljs.getLanguage('markdown')) {
  hljs.registerLanguage('markdown', markdownLang)
}

export function renderMath(source) {
  const mathBlocks = []
  const render = (value, displayMode) => {
    mathBlocks.push(katex.renderToString(value, { displayMode, throwOnError: false }))
    return `\u0000MATH${mathBlocks.length - 1}\u0000`
  }
  // Hide math before Markdown parsing, but leave code fences intact so marked
  // and the diagram renderers can still recognize code and diagram languages.
  const protectedSource = source.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>|```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`]*`/gi, (code) => {
    const index = mathBlocks.push(code) - 1
    return `\u0000CODE${index}\u0000`
  })
  const withMath = protectedSource
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, value) => render(value.trim(), true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, value) => render(value.trim(), true))
    .replace(/\\\((.+?)\\\)/g, (_, value) => render(value.trim(), false))
    .replace(/(?<!\\)\$([^$\n]+?)\$/g, (_, value) => render(value.trim(), false))
  const sourceWithCodeRestored = withMath.replace(/\u0000CODE(\d+)\u0000/g, (_, index) => mathBlocks[Number(index)])
  return { source: sourceWithCodeRestored, mathBlocks }
}

export function resolveLocalAssetReferences(source, noteId, draftId) {
  const scope = noteId != null
    ? `note_id=${encodeURIComponent(noteId)}`
    : draftId ? `draft_id=${encodeURIComponent(draftId)}` : null
  if (!scope) return source
  const code = []
  const protectedSource = String(source).replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`+[^`\n]*?`+/g, block => {
    code.push(block)
    return `\u0000ASSETCODE${code.length - 1}\u0000`
  })
  return protectedSource
    .replace(/markdoc-asset:\/\/([A-Za-z0-9_-]{16,80})/g, `/api/assets/$1?${scope}`)
    .replace(/\u0000ASSETCODE(\d+)\u0000/g, (_, index) => code[Number(index)])
}

// CommonMark renders any line indented 4+ spaces as an indented code block,
// which ambushes nested lists and mid-sentence alignment. All three layers
// (Pandoc export via -indented_code_blocks, this preview, and the editor
// overlay) treat indented text as plain text instead: real code must use
// fenced ``` blocks. To keep the visual indentation the leading spaces become
// non-breaking spaces -- except on list-item, blockquote, and fenced lines so
// nested lists keep their structure.
export function normalizeIndentedCode(source) {
  const rawBlocks = []
  const protectedSource = source.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, (block) => {
    rawBlocks.push(block)
    return `\u0000RAW${rawBlocks.length - 1}\u0000`
  })
  const lines = protectedSource.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const run = lines[i].match(/^[\t ]+/)?.[0]
    if (!run) continue
    const rest = lines[i].slice(run.length)
    if (!rest || /^(?:[-+*]\s|\d+[.)]\s|>\s?)/.test(rest) || rest.startsWith('<')) continue
    // tab stops of 4: a tab advances to the next multiple of 4 columns
    let columns = 0
    for (const character of run) columns += character === '\t' ? 4 - (columns % 4) : 1
    if (columns < 4) continue
    lines[i] = '\u00A0'.repeat(columns) + rest
  }
  return lines.join('\n').replace(/\u0000RAW(\d+)\u0000/g, (_, index) => rawBlocks[Number(index)])
}

export function renderMermaid(source) {
  // Newlines (incl. blank lines) are sentineled: marked's raw-HTML block token ends
  // at the first blank line, which would re-parse the diagram's remaining lines as
  // markdown (indented lines become <pre><code> blocks) and pollute mermaid's input.
  // The sentinel is restored after marked.parse in the preview pipeline.
  return source.replace(/```mermaid\s*\n([\s\S]*?)\n```/gi, (_, diagram) => `<div class="mermaid">${escapeHtml(diagram.trim()).replace(/\n/g, '\u0001')}</div>`)
}

export function renderGraphviz(source, diagrams) {
  let index = 0
  return source.replace(/```(?:dot|graphviz)\s*\n([\s\S]*?)\n```/gi, (_, diagram) => {
    const rendered = diagrams[index++]
    return rendered
      ? `<div class="graphviz-diagram">${rendered}</div>`
      : '```dot\n' + diagram + '\n```'
  })
}

export function renderTikz(source, diagrams) {
  let index = 0
  // The separator before the closing fence must be optional: an empty block
  // is written as ```tikz followed immediately by the closing fence on the
  // next line, with no extra blank content line.
  return source.replace(/```(?:tikz|latex-diagram|pgfplots)[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?```[ \t]*/gi, (_, diagram) => {
    const rendered = diagrams[index++]
    if (!rendered) return `<pre><code class="language-latex">${escapeHtml(diagram)}</code></pre>`
    if (rendered.image) return `<div class="tikz-diagram"><img src="${rendered.image}" alt="TikZ diagram" /></div>`
    return `<div class="tikz-diagram tikz-error"><code>${escapeHtml(rendered.error || 'This TikZ diagram could not be rendered.')}</code></div>`
  })
}

export const markdownRenderer = new marked.Renderer()
markdownRenderer.code = ({ text, lang }) => {
  try {
    const language = lang && hljs.getLanguage(lang) ? lang : null
    const highlighted = language
      ? hljs.highlight(text, { language }).value
      : hljs.highlightAuto(text).value
    const languageClass = language ? ` language-${escapeHtml(language)}` : ''
    return `<pre><code class="hljs${languageClass}">${highlighted}</code></pre>`
  } catch {
    return `<pre><code>${escapeHtml(text)}</code></pre>`
  }
}
