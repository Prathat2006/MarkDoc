import { useCallback, useEffect, useState } from 'react'

const USER_CACHE_KEY = 'mdtodocx-last-authenticated-user'

function readCachedUser() {
  try { return JSON.parse(localStorage.getItem(USER_CACHE_KEY) || 'null') }
  catch { return null }
}

export function useAuthSession() {
  const [user, setUserState] = useState(readCachedUser)
  const [authChecked, setAuthChecked] = useState(false)
  const [sessionStatus, setSessionStatus] = useState('checking')

  const setUser = useCallback(value => {
    setUserState(value)
    if (value) {
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(value))
      setSessionStatus('connected')
    } else {
      localStorage.removeItem(USER_CACHE_KEY)
      setSessionStatus('signed-out')
    }
  }, [])

  useEffect(() => {
    let active = true
    let timer
    const refreshSession = async () => {
      let retryDelay = 6 * 60 * 60 * 1000
      try {
        const response = await fetch('/api/auth/me')
        if (!active) return
        if (response.ok) setUser(await response.json())
        else if (response.status === 401) setUser(null)
        else { setSessionStatus('offline'); retryDelay = 30_000 }
      } catch {
        // Keep the last authenticated UI through a temporary offline/server outage.
        if (active) setSessionStatus('offline')
        retryDelay = 30_000
      } finally {
        if (active) setAuthChecked(true)
        if (active) timer = window.setTimeout(refreshSession, retryDelay)
      }
    }
    refreshSession()
    return () => { active = false; window.clearTimeout(timer) }
  }, [setUser])

  async function signOut() {
    try { await fetch('/api/auth/logout', { method: 'POST' }) }
    catch { /* Clear the local session view even if the server is unreachable. */ }
    finally { setUser(null) }
  }

  return { user, setUser, authChecked, sessionStatus, signOut }
}
