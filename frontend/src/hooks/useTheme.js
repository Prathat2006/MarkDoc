import { useEffect, useState } from 'react'

export function useTheme() {
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('mdtodocx-theme') === 'dark')

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light'
    localStorage.setItem('mdtodocx-theme', darkMode ? 'dark' : 'light')
  }, [darkMode])

  function toggleTheme() {
    setDarkMode(value => !value)
  }

  return { darkMode, toggleTheme }
}
