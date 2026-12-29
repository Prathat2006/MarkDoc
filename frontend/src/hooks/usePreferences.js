import { useCallback, useEffect, useRef, useState } from 'react'

export const DEFAULT_PREFERENCES = {
  quick_reference_styles: ['Default', 'Quad', 'round'],
  equation_studio_enabled: true,
  line_numbers_enabled: false,
  new_note_base: 'Notes',
  new_note_numbering: true,
  new_note_joiner: '-',
  autosave_enabled: false,
  autosave_interval_seconds: 10,
  layout_mode: 'auto',
  mcp_enabled: true,
}

const preferenceCacheKey = userId => `mdtodocx-preferences-${userId}`

function normalizePreferences(value = {}) {
  const preferences = { ...DEFAULT_PREFERENCES, ...(value && typeof value === 'object' ? value : {}) }
  preferences.quick_reference_styles = Array.isArray(preferences.quick_reference_styles)
    ? [...new Set(preferences.quick_reference_styles.filter(style => typeof style === 'string'))].slice(0, 6)
    : DEFAULT_PREFERENCES.quick_reference_styles
  preferences.new_note_base = typeof preferences.new_note_base === 'string' && preferences.new_note_base.trim()
    ? preferences.new_note_base.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').slice(0, 60) || DEFAULT_PREFERENCES.new_note_base
    : DEFAULT_PREFERENCES.new_note_base
  preferences.new_note_joiner = typeof preferences.new_note_joiner === 'string' ? preferences.new_note_joiner.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').slice(0, 4) : '-'
  const interval = Number.parseInt(preferences.autosave_interval_seconds, 10)
  preferences.autosave_interval_seconds = Number.isFinite(interval) ? Math.max(5, Math.min(interval, 3600)) : 10
  if (!['auto', 'one', 'two'].includes(preferences.layout_mode)) preferences.layout_mode = 'auto'
  for (const key of ['equation_studio_enabled', 'line_numbers_enabled', 'new_note_numbering', 'autosave_enabled', 'mcp_enabled']) {
    preferences[key] = Boolean(preferences[key])
  }
  return preferences
}

function readCachedPreferences(userId) {
  if (!userId) return DEFAULT_PREFERENCES
  try { return normalizePreferences(JSON.parse(localStorage.getItem(preferenceCacheKey(userId)) || 'null')) }
  catch { return DEFAULT_PREFERENCES }
}

export function usePreferences(userId) {
  const [preferences, setPreferences] = useState(() => readCachedPreferences(userId))
  const [loading, setLoading] = useState(Boolean(userId))
  const requestVersionRef = useRef(0)

  useEffect(() => {
    if (!userId) { setLoading(false); return undefined }
    let active = true
    const requestVersion = ++requestVersionRef.current
    setPreferences(readCachedPreferences(userId))
    setLoading(true)
    fetch('/api/settings')
      .then(response => response.ok ? response.json() : null)
      .then(value => {
        if (active && requestVersion === requestVersionRef.current && value?.settings) {
          const normalized = normalizePreferences(value.settings)
          setPreferences(normalized)
          localStorage.setItem(preferenceCacheKey(userId), JSON.stringify(normalized))
        }
      })
      .catch(() => {})
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [userId])

  const savePreferences = useCallback(async next => {
    const normalized = normalizePreferences(next)
    const requestVersion = ++requestVersionRef.current
    const response = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: normalized }),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.detail || 'Could not save settings')
    const saved = normalizePreferences(result.settings ?? normalized)
    if (requestVersion === requestVersionRef.current) {
      setPreferences(saved)
      if (userId) localStorage.setItem(preferenceCacheKey(userId), JSON.stringify(saved))
    }
    return saved
  }, [userId])

  return { preferences, savePreferences, preferencesLoading: loading }
}
