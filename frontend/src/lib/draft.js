export const DRAFT_KEY = 'mdtodocx-draft'

export function readDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null') } catch { return null }
}
