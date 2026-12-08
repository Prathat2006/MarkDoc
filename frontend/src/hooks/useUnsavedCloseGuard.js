import { useEffect } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export function useUnsavedCloseGuard({ authChecked, dirtyRef, closeAllowedRef, setConfirmAction }) {
  useEffect(() => {
    if (!authChecked) return
    if (isTauri()) {
      let unlisten
      getCurrentWindow().onCloseRequested((event) => {
        if (closeAllowedRef.current) return
        if (dirtyRef.current) {
          event.preventDefault()
          setConfirmAction({ kind: 'close' })
        }
      }).then((removeListener) => { unlisten = removeListener }).catch(() => {})
      return () => unlisten?.()
    }
    const warnBeforeClose = (event) => {
      if (!dirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeClose)
    return () => window.removeEventListener('beforeunload', warnBeforeClose)
  }, [authChecked, dirtyRef, closeAllowedRef, setConfirmAction])
}
