export function findLiteralRanges(source, query, matchCase, wholeWord) {
  if (!query) return []
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${escaped})(?![\\p{L}\\p{N}_])` : escaped
  const matches = []
  for (const match of source.matchAll(new RegExp(pattern, matchCase ? 'gu' : 'giu'))) {
    matches.push([match.index, match.index + match[0].length])
  }
  return matches
}
