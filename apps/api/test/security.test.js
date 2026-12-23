import test from 'node:test'
import assert from 'node:assert/strict'
import { createCsrfProtection, createRateLimiter, securityHeaders } from '../src/security.js'

function responseRecorder() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    set(values, value) {
      if (typeof values === 'string') this.headers[values] = value
      else Object.assign(this.headers, values)
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

test('rate limiter permits requests up to the configured limit', () => {
  const limit = createRateLimiter({ windowMs: 1000, maxRequests: 2, now: () => 100 })
  const req = { ip: '127.0.0.1' }
  const first = responseRecorder()
  const second = responseRecorder()
  let nextCalls = 0

  limit(req, first, () => { nextCalls += 1 })
  limit(req, second, () => { nextCalls += 1 })

  assert.equal(nextCalls, 2)
  assert.equal(first.headers['RateLimit-Remaining'], '1')
  assert.equal(second.headers['RateLimit-Remaining'], '0')
})

test('rate limiter blocks excess requests and reports a retry delay', () => {
  const limit = createRateLimiter({ windowMs: 5000, maxRequests: 1, now: () => 1000 })
  const req = { ip: '192.0.2.1' }
  limit(req, responseRecorder(), () => {})
  const response = responseRecorder()
  let nextCalled = false

  limit(req, response, () => { nextCalled = true })

  assert.equal(nextCalled, false)
  assert.equal(response.statusCode, 429)
  assert.equal(response.headers['Retry-After'], '5')
  assert.equal(response.body.error.code, 'RATE_LIMITED')
})

test('rate limiter resets after its window and separates client addresses', () => {
  let time = 0
  const limit = createRateLimiter({ windowMs: 100, maxRequests: 1, now: () => time })
  const firstReq = { ip: '198.51.100.1' }
  let nextCalls = 0

  limit(firstReq, responseRecorder(), () => { nextCalls += 1 })
  limit({ ip: '198.51.100.2' }, responseRecorder(), () => { nextCalls += 1 })
  limit(firstReq, responseRecorder(), () => { nextCalls += 1 })
  time = 100
  limit(firstReq, responseRecorder(), () => { nextCalls += 1 })

  assert.equal(nextCalls, 3)
})

test('security headers are applied to a response', () => {
  const response = responseRecorder()
  let nextCalls = 0

  securityHeaders({}, response, () => { nextCalls += 1 })

  assert.equal(nextCalls, 1)
  assert.equal(response.headers['X-Content-Type-Options'], 'nosniff')
  assert.equal(response.headers['X-Frame-Options'], 'DENY')
  assert.equal(response.headers['Referrer-Policy'], 'no-referrer')
  assert.equal(response.headers['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()')
})


test('rate limiter bounds memory when many unique client addresses arrive', () => {
  let time = 0
  const limit = createRateLimiter({ windowMs: 60_000, maxRequests: 1, now: () => time })
  const firstResponse = responseRecorder()

  limit({ ip: 'client-0' }, firstResponse, () => {})
  for (let index = 1; index <= 10000; index += 1) {
    limit({ ip: `client-${index}` }, responseRecorder(), () => {})
  }

  // The oldest entry is evicted once the bounded client table is full.
  const afterEviction = responseRecorder()
  let nextCalled = false
  limit({ ip: 'client-0' }, afterEviction, () => { nextCalled = true })
  assert.equal(nextCalled, true)
  assert.equal(afterEviction.headers['RateLimit-Remaining'], '0')
})

test('Redis rate limiter shares counters through atomic Redis operations', async () => {
  const counters = new Map()
  const redis = {
    async eval(_script, keyCount, key, windowMs) {
      assert.equal(keyCount, 1)
      let entry = counters.get(key)
      if (!entry) {
        entry = { count: 0, ttl: Number(windowMs) }
        counters.set(key, entry)
      }
      entry.count += 1
      return [entry.count, entry.ttl]
    },
  }
  const { createRedisRateLimiter } = await import('../src/security.js')
  const limit = createRedisRateLimiter({ redis, windowMs: 5000, maxRequests: 2 })
  const req = { ip: '203.0.113.10' }
  const first = responseRecorder()
  const second = responseRecorder()
  const third = responseRecorder()
  let nextCalls = 0

  await limit(req, first, () => { nextCalls += 1 })
  await limit(req, second, () => { nextCalls += 1 })
  await limit(req, third, () => { nextCalls += 1 })

  assert.equal(nextCalls, 2)
  assert.equal(first.headers['RateLimit-Remaining'], '1')
  assert.equal(second.headers['RateLimit-Remaining'], '0')
  assert.equal(third.statusCode, 429)
  assert.equal(third.headers['Retry-After'], '5')
})

test('Redis rate limiter isolates clients and namespaces', async () => {
  const keys = []
  const redis = {
    async eval(_script, _keyCount, key, windowMs) {
      keys.push(key)
      return [1, Number(windowMs)]
    },
  }
  const { createRedisRateLimiter } = await import('../src/security.js')
  const limit = createRedisRateLimiter({ redis, keyPrefix: 'devmesh:test' })

  await limit({ ip: '192.0.2.10' }, responseRecorder(), () => {})
  await limit({ ip: '192.0.2.11' }, responseRecorder(), () => {})
  assert.notEqual(keys[0], keys[1])
  assert.ok(keys.every(key => key.startsWith('devmesh:test:')))
})

test('Redis rate limiter fails closed when Redis is unavailable', async () => {
  const redis = { async eval() { throw new Error('Redis unavailable') } }
  const { createRedisRateLimiter } = await import('../src/security.js')
  const limit = createRedisRateLimiter({ redis })
  const response = responseRecorder()
  let nextCalls = 0

  await limit({ ip: '198.51.100.20' }, response, () => { nextCalls += 1 })

  assert.equal(nextCalls, 0)
  assert.equal(response.statusCode, 503)
  assert.equal(response.headers['Retry-After'], '1')
  assert.equal(response.body.error.code, 'RATE_LIMITER_UNAVAILABLE')
})

test('Redis rate limiter validates configuration', async () => {
  const { createRedisRateLimiter } = await import('../src/security.js')
  assert.throws(() => createRedisRateLimiter(), /redis must provide an eval method/)
  assert.throws(() => createRedisRateLimiter({ redis: { eval() {} }, maxRequests: 0 }), /maxRequests/)
})

test('CSRF protection rejects cross-origin cookie-authenticated mutations', () => {
  const csrf = createCsrfProtection({ allowedOrigin: 'https://app.devmesh.example' })
  const response = responseRecorder()
  let nextCalls = 0

  csrf({
    method: 'POST',
    get: name => ({
      cookie: 'devmesh_session=opaque',
      origin: 'https://attacker.example',
      'x-devmesh-request': '1',
    }[name]),
  }, response, () => { nextCalls += 1 })

  assert.equal(response.statusCode, 403)
  assert.equal(response.body.error.code, 'CSRF_REJECTED')
  assert.equal(nextCalls, 0)
})

test('CSRF protection accepts exact-origin marked mutations and safe methods', () => {
  const csrf = createCsrfProtection({ allowedOrigin: 'https://app.devmesh.example' })
  let nextCalls = 0

  csrf({
    method: 'POST',
    get: name => ({
      cookie: 'devmesh_session=opaque',
      origin: 'https://app.devmesh.example',
      'x-devmesh-request': '1',
    }[name]),
  }, responseRecorder(), () => { nextCalls += 1 })

  csrf({
    method: 'GET',
    get: name => name === 'cookie' ? 'devmesh_session=opaque' : undefined,
  }, responseRecorder(), () => { nextCalls += 1 })

  assert.equal(nextCalls, 2)
})
