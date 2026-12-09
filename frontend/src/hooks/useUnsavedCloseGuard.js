import { useEffect } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export function useUnsavedCloseGuard({ authChecked, dirtyRef, closeAllowedRef, setConfirmAction }) {
  useEffect(() => {
    if (!isTauri()) return undefined
    let active = true
    let unlisten
    getCurrentWindow().onCloseRequested((event) => {
      if (closeAllowedRef.current) return
      event.preventDefault()
      if (dirtyRef.current) {
        setConfirmAction({ kind: 'close' })
        return
      }
      closeAllowedRef.current = true
      invoke('exit_application').catch(() => getCurrentWindow().close().catch(() => {}))
    }).then((removeListener) => {
      if (active) unlisten = removeListener
      else removeListener()
    }).catch(() => {})
    return () => {
      active = false
      unlisten?.()
    }
  }, [dirtyRef, closeAllowedRef, setConfirmAction])

  useEffect(() => {
    if (isTauri() || !authChecked) return undefined
    const warnBeforeClose = (event) => {
      if (!dirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeClose)
    return () => window.removeEventListener('beforeunload', warnBeforeClose)
  }, [authChecked, dirtyRef])
}
