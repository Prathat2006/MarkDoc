import { useState } from 'react'
import Brand from '../brand/Brand.jsx'

export default function AuthScreen({ onLogin }) {
  const [registering, setRegistering] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailKnown, setEmailKnown] = useState(null)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function checkEmail(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/auth/check-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.detail || 'Enter a valid email address')
      setEmail(body.email)
      setEmailKnown(body.exists)
      if (!body.exists) setRegistering(true)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const bodyPayload = { email, password }
      const response = await fetch(registering ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.detail || 'Authentication failed')
      onLogin(body)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  function switchMode() {
    setRegistering(value => !value)
    setEmailKnown(null)
    setPassword('')
    setError('')
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <Brand />
        <p className="eyebrow">PRIVATE MARKDOWN WORKSPACE</p>
        <h1>{registering ? 'Create your account.' : 'Welcome back.'}</h1>
        <p className="auth-copy">
          {registering
            ? 'Use your email to create a private workspace password.'
            : 'Enter your email to continue.'}
        </p>
        {emailKnown === null && !registering ? (
          <form onSubmit={checkEmail}>
            <label>EMAIL<input value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" inputMode="email" required /></label>
            {error && <div className="error">{error}</div>}
            <button className="export auth-submit" disabled={busy}>{busy ? 'Checking...' : 'Continue'}</button>
          </form>
        ) : (
          <form onSubmit={submit}>
            <label>EMAIL<input value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" inputMode="email" required /></label>
            <label>
              PASSWORD
              <span className="password-wrap">
                <input type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete={registering ? 'new-password' : 'current-password'} minLength="8" required />
                <button type="button" className="show-password" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? 'Hide' : 'Show'}</button>
              </span>
              <small>At least 8 characters</small>
            </label>
            {error && <div className="error">{error}</div>}
            <button className="export auth-submit" disabled={busy}>{busy ? 'Working...' : registering ? 'Create account' : 'Log in'}</button>
          </form>
        )}
        <button className="auth-switch" onClick={switchMode}>
          {registering ? 'Already have an account? Log in' : 'Need an account? Register'}
        </button>
      </div>
    </main>
  )
}
