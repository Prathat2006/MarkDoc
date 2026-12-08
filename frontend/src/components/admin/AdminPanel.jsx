import { useEffect, useState } from 'react'

export default function AdminPanel({ onClose }) {
  const [users, setUsers] = useState([])
  const [error, setError] = useState('')

  async function load() {
    const response = await fetch('/api/admin/users')
    if (response.ok) setUsers(await response.json())
    else setError('Could not load users')
  }

  useEffect(() => { load() }, [])

  async function toggle(user) {
    const response = await fetch(`/api/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blocked: !user.is_blocked }),
    })
    if (!response.ok) setError('Could not update user')
    await load()
  }

  async function remove(user) {
    if (!window.confirm(`Delete ${user.email || user.username} and all their notes?`)) return
    const response = await fetch(`/api/admin/users/${user.id}`, { method: 'DELETE' })
    if (!response.ok) setError('Could not delete user')
    await load()
  }

  return (
    <div className="modal-backdrop">
      <section className="admin-panel">
        <div className="admin-head">
          <div>
            <p className="eyebrow">WORKSPACE ADMIN</p>
            <h2>User accounts</h2>
          </div>
          <button className="icon-button" onClick={onClose}>×</button>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="user-list">
          {users.map(user => (
            <div className="user-row" key={user.id}>
              <div>
                <strong>{user.email || user.username}</strong>
                <small>{user.is_admin ? 'Administrator' : user.is_blocked ? 'Blocked' : 'Active'}</small>
              </div>
              {!user.is_admin && (
                <span className="user-actions">
                  <button className="secondary" onClick={() => toggle(user)}>{user.is_blocked ? 'Unblock' : 'Block'}</button>
                  <button className="delete-user" onClick={() => remove(user)}>Delete</button>
                </span>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
