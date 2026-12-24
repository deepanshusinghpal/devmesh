import test from 'node:test'
import assert from 'node:assert/strict'
import { createContentSecurityPolicy } from '../src/security-policy.js'

test('CSP restricts scripts, frames, objects, forms, and network connections', () => {
  const policy = createContentSecurityPolicy('https://api.devmesh.example/v1')
  assert.match(policy, /default-src 'self'/)
  assert.match(policy, /script-src 'self'/)
  assert.match(policy, /object-src 'none'/)
  assert.match(policy, /frame-ancestors 'none'/)
  assert.match(policy, /form-action 'self'/)
  assert.match(policy, /connect-src 'self' https:\/\/api\.devmesh\.example/)
  assert.match(policy, /style-src 'self' 'unsafe-inline'/)
})

test('development CSP permits the local Vite HMR websocket only in development', () => {
  const policy = createContentSecurityPolicy('http://localhost:4000', { development: true })
  assert.match(policy, /ws:\/\/localhost:5173/)
  assert.match(policy, /ws:\/\/127\.0\.0\.1:5173/)
  assert.doesNotMatch(createContentSecurityPolicy('http://localhost:4000'), /ws:\/\//)
})

test('CSP rejects invalid and non-HTTP API URLs', () => {
  assert.throws(() => createContentSecurityPolicy('not a URL'), /valid HTTP or HTTPS URL/)
  assert.throws(() => createContentSecurityPolicy('javascript:alert(1)'), /valid HTTP or HTTPS URL/)
})

test('same-origin deployment keeps API connections on the current origin', () => {
  const policy = createContentSecurityPolicy('/')
  assert.match(policy, /connect-src 'self'/)
  assert.doesNotMatch(policy, /localhost:4000|https:\/\//)
})
