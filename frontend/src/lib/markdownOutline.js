import { marked } from 'marked'

function plainHeadingText(value) {
  return String(value || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_~]/g, '')
    .replace(/\\([\\`*{}\[\]()#+\-.!_>])/g, '$1')
    .trim()
}

export function createMarkdownOutline(markdown) {
  const source = String(markdown || '')
  const tokens = marked.lexer(source)
  const roots = []
  const parents = []
  const occurrences = new Map()
  let searchFrom = 0

  for (const token of tokens) {
    if (token.type !== 'heading') continue
    const raw = token.raw || ''
    let start = source.indexOf(raw, searchFrom)
    if (start < 0) start = source.indexOf(token.text || '', searchFrom)
    if (start < 0) start = searchFrom
    searchFrom = start + raw.length

    const node = {
      id: `${start}-${token.depth}-${plainHeadingText(token.text)}`,
      title: plainHeadingText(token.text) || 'Untitled heading',
      level: token.depth,
      occurrence: occurrences.get(`${token.depth}:${plainHeadingText(token.text).toLowerCase()}`) || 0,
      start,
      children: [],
    }
    const occurrenceKey = `${node.level}:${node.title.toLowerCase()}`
    occurrences.set(occurrenceKey, node.occurrence + 1)

    while (parents.length && parents.at(-1).level >= node.level) parents.pop()
    const parent = parents.at(-1)
    if (parent) parent.children.push(node)
    else roots.push(node)
    parents.push(node)
  }

  return roots
}
