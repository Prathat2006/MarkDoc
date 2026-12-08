import katex from 'katex'
import { escapeHtml } from './html.js'

// Cheatsheet: render each shortcut's LaTeX output as visual math (KaTeX) instead of raw text.
// Placeholder "…" entries become \dots; purely word outputs are wrapped in \text so spaces survive.
export function renderShortcutOutput(out) {
  if (!out) return ''
  const isPlain = !out.includes('\\')
  const source = isPlain ? `\\text{${out}}` : out.replace(/…/g, '\\dots')
  try {
    return katex.renderToString(source, { throwOnError: false })
  } catch {
    return escapeHtml(out)
  }
}
