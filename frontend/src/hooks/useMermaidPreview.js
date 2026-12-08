import { useEffect } from 'react'
import mermaid from 'mermaid'

export function useMermaidPreview(preview, previewRef, setError) {
  useEffect(() => {
    mermaid.initialize({ startOnLoad: false, theme: 'neutral', securityLevel: 'strict' })
    mermaid.run({ nodes: previewRef.current?.querySelectorAll('.mermaid') || [] })
      .catch(() => setError('One of the Mermaid diagrams could not be rendered.'))
  }, [preview, previewRef, setError])
}
