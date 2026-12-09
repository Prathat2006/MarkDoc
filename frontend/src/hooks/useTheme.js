import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

const THEME_KEY = 'mdtodocx-theme'

function isDesktopApp() {
  return Boolean(window.__TAURI_INTERNALS__)
}

function readBrowserTheme() {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark'
  } catch {
    return false
  }
}

export function useTheme() {
  const [darkMode, setDarkMode] = useState(readBrowserTheme)

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light'
    try {
      localStorage.setItem(THEME_KEY, darkMode ? 'dark' : 'light')
    } catch {
      // Browser storage is optional when the desktop app uses its data directory.
    }
  }, [darkMode])

  useEffect(() => {
    if (!isDesktopApp()) return
    let active = true
    invoke('get_theme_preference')
      .then(theme => {
        if (active) setDarkMode(theme === 'dark')
      })
      .catch(error => console.error('Could not load saved theme preference:', error))
    return () => { active = false }
  }, [])

  function toggleTheme() {
    setDarkMode(value => {
      const nextValue = !value
      if (isDesktopApp()) {
        invoke('set_theme_preference', { theme: nextValue ? 'dark' : 'light' })
          .catch(error => console.error('Could not save theme preference:', error))
      }
      return nextValue
    })
  }

  return { darkMode, toggleTheme }
}
