import { fromMarkdown } from 'mdast-util-from-markdown'

export function latexCodeRanges(source) {
  const ranges = []
  const visit = (node) => {
    if ((node.type === 'code' || node.type === 'inlineCode') && node.position) {
      ranges.push([node.position.start.offset, node.position.end.offset])
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(fromMarkdown(source))
  return ranges
}

export function normalizeLatexEscapes(value, sourceOffset, codeRanges) {
  let output = ''
  let codeIndex = codeRanges.findIndex(([, end]) => end > sourceOffset)
  if (codeIndex < 0) codeIndex = codeRanges.length
  for (let index = 0; index < value.length;) {
    const absoluteIndex = sourceOffset + index
    while (codeIndex < codeRanges.length && codeRanges[codeIndex][1] <= absoluteIndex) codeIndex++
    const codeRange = codeRanges[codeIndex]
    if (codeRange && absoluteIndex >= codeRange[0] && absoluteIndex < codeRange[1]) {
      const copyUntil = Math.min(value.length, codeRange[1] - sourceOffset)
      output += value.slice(index, copyUntil)
      index = copyUntil
      continue
    }
    if (value[index] !== '\\') {
      output += value[index++]
      continue
    }
    let end = index
    while (value[end] === '\\') end++
    const count = end - index
    const next = value[end]
    // Markdown escapes `_` and `*` by prefixing them with a backslash. Inside a
    // math span the character is literal LaTeX, so drop the escape -- including
    // when it sits in the middle of a token such as `x^\*` or `x\_i` rather
    // than standing alone as a word. Doubled-or-longer runs keep one slash.
    if (count === 1 && (next === '_' || next === '*')) {
      index = end
    } else if (count >= 2 && (next === '_' || next === '*')) {
      output += `\\${next}`
      index = end + 1
    } else if (count === 2 && next === '|') {
      // One level of escaping before a pipe should leave LaTeX's norm delimiter.
      output += '\\|'
      index = end + 1
    } else if (count === 3 || count === 4) {
      output += '\\\\'
      index = end
    } else if (count >= 5) {
      output += '\\\\\\\\'
      index = end
    } else {
      output += '\\'.repeat(count)
      index = end
    }
  }
  return output
}

export function skipDollarMath(source, start) {
  const width = source.startsWith('$$', start) ? 2 : 1
  const limit = width === 1 ? source.indexOf('\n', start + 1) : source.length
  const endLimit = limit === -1 ? source.length : limit
  for (let index = start + width; index < endLimit;) {
    if (source[index] === '\\') { index += Math.min(2, endLimit - index); continue }
    if (source[index] === '$' && (width === 1 || source[index + 1] === '$')) return index + width
    index++
  }
  return start + 1
}

export function cleanupLatexBlocks(source) {
  const codeRanges = latexCodeRanges(source)
  let codeIndex = 0
  let cursor = 0
  let output = ''
  let changed = false
  while (cursor < source.length) {
    while (codeIndex < codeRanges.length && codeRanges[codeIndex][1] <= cursor) codeIndex++
    const codeRange = codeRanges[codeIndex]
    if (codeRange && cursor >= codeRange[0] && cursor < codeRange[1]) {
      output += source.slice(cursor, codeRange[1])
      cursor = codeRange[1]
      continue
    }
    if (source[cursor] === '$') {
      const next = skipDollarMath(source, cursor)
      output += source.slice(cursor, next)
      cursor = next
      continue
    }

    if (source[cursor] !== '\\') {
      output += source[cursor++]
      continue
    }
    let openerEnd = cursor
    while (source[openerEnd] === '\\') openerEnd++
    const slashCount = openerEnd - cursor
    const openChar = source[openerEnd]
    if ((slashCount !== 1 && slashCount !== 2) || !['[', '('].includes(openChar)) {
      output += source.slice(cursor, openerEnd)
      cursor = openerEnd
      continue
    }

    const closeChar = openChar === '[' ? ']' : ')'
    let scan = openerEnd + 1
    let closeStart = -1
    let closeSlashCount = 0
    while (scan < source.length) {
      while (codeIndex < codeRanges.length && codeRanges[codeIndex][1] <= scan) codeIndex++
      const innerCodeRange = codeRanges[codeIndex]
      if (innerCodeRange && scan >= innerCodeRange[0] && scan < innerCodeRange[1]) {
        scan = innerCodeRange[1]
        continue
      }
      if (source[scan] === '$') { scan = skipDollarMath(source, scan); continue }
      if (source[scan] === '\\') {
        let runEnd = scan
        while (source[runEnd] === '\\') runEnd++
        if ((runEnd - scan === 1 || runEnd - scan === 2) && source[runEnd] === closeChar) {
          closeStart = scan
          closeSlashCount = runEnd - scan
          break
        }
        scan = runEnd
        continue
      }
      scan++
    }
    if (closeStart === -1) {
      output += source.slice(cursor, openerEnd)
      cursor = openerEnd
      continue
    }

    const rawContent = source.slice(openerEnd + 1, closeStart)
    const normalizedContent = normalizeLatexEscapes(rawContent, openerEnd + 1, codeRanges)
    output += `\\${openChar}${normalizedContent}\\${closeChar}`
    changed ||= slashCount === 2 || normalizedContent !== rawContent
    cursor = closeStart + closeSlashCount + 1
  }
  return { value: changed ? output : source, changed }
}
