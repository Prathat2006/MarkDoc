import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { renderBackdropHtml } from '../../lib/editorHighlight.js'
import { escapeHtml } from '../../lib/html.js'

/**
 * VS Code-style syntax-highlighted Markdown Editor
 */
const PASTABLE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp'])

function isSupportedImagePath(path) {
  const extension = path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase()
  return IMAGE_EXTENSIONS.has(extension)
}

export default function MarkdownCodeEditor({ value, onChange, onScrollSync, editorRef, findRange, lineNumbers = false, scrollToOffsetRef, onPasteImages, onPasteError }) {
  const backdropRef = useRef(null)
  const containerRef = useRef(null)
  const nativeDropHandlersRef = useRef(null)
  const nativeImageDragRef = useRef(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [imageDragOver, setImageDragOver] = useState(false)
  const numberedLines = useMemo(() => (value || '').split('\n'), [value])

  // Highlight markdown syntax via the CommonMark AST (exact-offset overlay)
  const highlightedCode = useMemo(() => {
    try {
      const raw = value || ''
      return renderBackdropHtml(raw, findRange) + (raw.endsWith('\n') ? ' ' : '')
    } catch {
      return escapeHtml(value || '')
    }
  }, [value, findRange?.[0], findRange?.[1]])

  useEffect(() => {
    if (!findRange || !backdropRef.current) return
    const match = backdropRef.current.querySelector('.find-active')
    if (!match) return
    match.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const textarea = editorRef.current
    if (textarea) {
      textarea.scrollTop = backdropRef.current.scrollTop
      textarea.scrollLeft = backdropRef.current.scrollLeft
      textarea.dispatchEvent(new Event('scroll'))
    }
  }, [value, findRange?.[0], findRange?.[1], onScrollSync])

  const handleScroll = (e) => {
    setScrollTop(e.currentTarget.scrollTop)
    if (backdropRef.current) {
      backdropRef.current.scrollTop = e.currentTarget.scrollTop
      backdropRef.current.scrollLeft = e.currentTarget.scrollLeft
    }
    if (onScrollSync) {
      onScrollSync(e)
    }
  }

  useEffect(() => {
    if (!scrollToOffsetRef) return undefined
    const scrollToOffset = offset => {
      const textarea = editorRef.current
      const backdrop = backdropRef.current
      const code = backdrop?.querySelector('code')
      if (!textarea || !backdrop || !code) return

      textarea.focus({ preventScroll: true })
      textarea.setSelectionRange(offset, offset)
      backdrop.scrollTop = textarea.scrollTop

      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
      let remaining = Math.max(0, offset)
      let textNode = walker.nextNode()
      while (textNode && remaining > textNode.textContent.length) {
        remaining -= textNode.textContent.length
        textNode = walker.nextNode()
      }
      if (!textNode) return

      const range = document.createRange()
      range.setStart(textNode, Math.min(remaining, textNode.textContent.length))
      range.collapse(true)
      const textTop = range.getBoundingClientRect().top
      const textareaRect = textarea.getBoundingClientRect()
      const paddingTop = Number.parseFloat(window.getComputedStyle(textarea).paddingTop) || 0
      const nextScrollTop = textarea.scrollTop + textTop - textareaRect.top - paddingTop
      const maxScrollTop = Math.max(0, textarea.scrollHeight - textarea.clientHeight)
      textarea.scrollTop = Math.max(0, Math.min(nextScrollTop, maxScrollTop))
      backdrop.scrollTop = textarea.scrollTop
      setScrollTop(textarea.scrollTop)
    }

    scrollToOffsetRef.current = scrollToOffset
    return () => {
      if (scrollToOffsetRef.current === scrollToOffset) scrollToOffsetRef.current = null
    }
  }, [editorRef, scrollToOffsetRef, value])

  // Tab inserts 4 spaces (safe everywhere: indented code blocks are disabled
  // app-wide). With a multi-line selection, Tab/Shift+Tab indent or outdent
  // every touched line. setRangeText + a synthetic input event keeps React
  // state (and the syntax overlay) in sync.
  const handleTabKey = (event) => {
    if (event.key !== 'Tab') return
    event.preventDefault()
    const ta = event.currentTarget
    const { value, selectionStart, selectionEnd } = ta
    const indent = '    '

    const insertSpaces = () => {
      ta.focus()
      if (!document.execCommand('insertText', false, indent)) {
        ta.setRangeText(indent, selectionStart, selectionEnd, 'end')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }

    const blockMode = event.shiftKey || value.slice(selectionStart, selectionEnd).includes('\n')
    if (!blockMode) {
      insertSpaces()
      return
    }

    const rangeStart = value.lastIndexOf('\n', selectionStart - 1) + 1
    let rangeEnd = value.indexOf('\n', Math.max(selectionEnd - 1, selectionStart))
    if (rangeEnd === -1) rangeEnd = value.length
    const lines = value.slice(rangeStart, rangeEnd).split('\n')
    const deltas = lines.map((line) => (event.shiftKey
      ? -(line.match(/^(?: {1,4}|\t)/)?.[0]?.length ?? 0)
      : indent.length))
    const replacement = (event.shiftKey
      ? lines.map((line) => line.replace(/^(?: {1,4}|\t)/, ''))
      : lines.map((line) => indent + line)
    ).join('\n')

    const lineStarts = []
    let acc = rangeStart
    for (const line of lines) { lineStarts.push(acc); acc += line.length + 1 }
    const mapOffset = (offset) => {
      let corrected = offset
      for (let i = 0; i < lines.length; i++) {
        if (offset >= lineStarts[i]) corrected += deltas[i]
      }
      return Math.max(0, corrected)
    }

    ta.setRangeText(replacement, rangeStart, rangeEnd, 'end')
    ta.setSelectionRange(mapOffset(selectionStart), mapOffset(selectionEnd))
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  }

  const insertImageFiles = (imageFiles, textarea, clipboardText = '') => {
    if (!onPasteImages || !imageFiles.length) return
    const sourceSnapshot = textarea.value
    const selectionStart = textarea.selectionStart
    const selectionEnd = textarea.selectionEnd

    Promise.resolve(onPasteImages(imageFiles)).then(references => {
      if (!textarea.isConnected || textarea.value !== sourceSnapshot) {
        onPasteError?.('The note changed while the image was being stored. Paste the image again at the new cursor position.')
        return
      }
      const pastedImages = references.map((assetId, index) => {
        const alt = references.length > 1 ? `Pasted image ${index + 1}` : 'Pasted image'
        return `<img class="markdoc-pasted-image" src="markdoc-asset://${assetId}" alt="${alt}" style="width: 100%; max-width: 100%; height: auto;" />`
      }).join('\n')
      const insertion = clipboardText
        ? `${clipboardText}${clipboardText.endsWith('\n') ? '' : '\n'}${pastedImages}`
        : pastedImages
      textarea.setRangeText(insertion, selectionStart, selectionEnd, 'end')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    }).catch(error => onPasteError?.(error?.message || 'Could not paste the clipboard image.'))
  }

  const handlePaste = event => {
    const clipboard = event.clipboardData
    if (!onPasteImages || !clipboard?.items) return
    const imageFiles = Array.from(clipboard.items)
      .filter(item => item.kind === 'file' && PASTABLE_IMAGE_TYPES.has(item.type.toLowerCase()))
      .map(item => item.getAsFile())
      .filter(Boolean)
    if (!imageFiles.length) return

    event.preventDefault()
    insertImageFiles(imageFiles, event.currentTarget, clipboard.getData('text/plain'))
  }

  const droppedImageFiles = dataTransfer => {
    if (!dataTransfer) return []
    const fromItems = Array.from(dataTransfer.items || [])
      .filter(item => item.kind === 'file' && PASTABLE_IMAGE_TYPES.has(item.type.toLowerCase()))
      .map(item => item.getAsFile())
      .filter(Boolean)
    if (fromItems.length) return fromItems
    return Array.from(dataTransfer.files || []).filter(file => PASTABLE_IMAGE_TYPES.has(file.type.toLowerCase()))
  }

  const handleDragOver = event => {
    const containsFiles = Array.from(event.dataTransfer?.items || []).some(item => item.kind === 'file') || Boolean(event.dataTransfer?.files?.length)
    if (!containsFiles) return
    event.preventDefault()
    const imageFiles = droppedImageFiles(event.dataTransfer)
    event.dataTransfer.dropEffect = imageFiles.length ? 'copy' : 'none'
    setImageDragOver(imageFiles.length > 0)
  }

  const handleDrop = event => {
    const containsFiles = Array.from(event.dataTransfer?.items || []).some(item => item.kind === 'file') || Boolean(event.dataTransfer?.files?.length)
    if (!containsFiles) return
    const imageFiles = droppedImageFiles(event.dataTransfer)
    event.preventDefault()
    event.stopPropagation()
    setImageDragOver(false)
    if (!imageFiles.length) {
      onPasteError?.('Drop a PNG, JPEG, or WebP image into the editor.')
      return
    }
    if (editorRef.current) insertImageFiles(imageFiles, editorRef.current)
  }

  nativeDropHandlersRef.current = { insertImageFiles, onPasteError }

  useEffect(() => {
    if (!isTauri()) return undefined
    let unlisten
    let disposed = false
    const isOverEditor = position => {
      const scale = window.devicePixelRatio || 1
      const element = document.elementFromPoint(position.x / scale, position.y / scale)
      return Boolean(element && containerRef.current?.contains(element))
    }
    getCurrentWindow().onDragDropEvent(async event => {
      const payload = event.payload
      if (payload.type === 'leave') {
        nativeImageDragRef.current = false
        setImageDragOver(false)
        return
      }
      if (payload.type === 'enter') {
        nativeImageDragRef.current = payload.paths.some(isSupportedImagePath)
        setImageDragOver(nativeImageDragRef.current && isOverEditor(payload.position))
        return
      }
      if (payload.type === 'over') {
        setImageDragOver(nativeImageDragRef.current && isOverEditor(payload.position))
        return
      }
      const imagePaths = payload.paths.filter(isSupportedImagePath)
      const shouldInsert = nativeImageDragRef.current && imagePaths.length > 0 && isOverEditor(payload.position)
      nativeImageDragRef.current = false
      setImageDragOver(false)
      if (!shouldInsert) return
      try {
        if (imagePaths.length > 5) throw new Error('Drop up to five images at a time.')
        const files = []
        for (const path of imagePaths) {
          const image = await invoke('read_dropped_image', { path })
          const bytes = Uint8Array.from(atob(image.base64), character => character.charCodeAt(0))
          files.push(new File([bytes], image.fileName, { type: image.mimeType }))
        }
        const textarea = editorRef.current
        if (textarea) nativeDropHandlersRef.current?.insertImageFiles(files, textarea)
      } catch (error) {
        nativeDropHandlersRef.current?.onPasteError?.(error?.message || 'Could not read the dropped image.')
      }
    }).then(removeListener => {
      if (disposed) removeListener()
      else unlisten = removeListener
    }).catch(error => nativeDropHandlersRef.current?.onPasteError?.(error?.message || 'Could not enable image file drops.'))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [editorRef])

  return (
    <div ref={containerRef} className={`syntax-editor-container ${lineNumbers ? 'has-line-numbers' : ''} ${imageDragOver ? 'image-drag-over' : ''}`} onDragEnter={handleDragOver} onDragOver={handleDragOver} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setImageDragOver(false) }} onDrop={handleDrop}>
      {lineNumbers && <div className="syntax-line-numbers" aria-hidden="true"><pre style={{ transform: `translateY(-${scrollTop}px)` }}>{numberedLines.map((_, index) => <span className="syntax-line-number" key={index}>{index + 1}</span>)}</pre></div>}
      {/* Visual highlighted layer */}
      <pre ref={backdropRef} className="syntax-backdrop" aria-hidden="true">
        <code dangerouslySetInnerHTML={{ __html: highlightedCode }} />
      </pre>

      {/* Editable input layer */}
      <textarea
        ref={editorRef}
        value={value}
        onChange={onChange}
        onPaste={handlePaste}
        onScroll={handleScroll}
        onKeyDown={handleTabKey}
        wrap={lineNumbers ? 'off' : 'soft'}
        spellCheck="false"
        autoCapitalize="off"
        autoComplete="off"
        aria-label="Markdown editor"
        placeholder="Start writing Markdown…"
      />
    </div>
  )
}
