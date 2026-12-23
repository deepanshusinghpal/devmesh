import assert from 'node:assert/strict'
import IORedis from 'ioredis'

const redis = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
  maxRetriesPerRequest: null,
})

const baseUrls = [
  process.env.DEVMESH_API_URL ?? 'http://127.0.0.1:4000',
  process.env.DEVMESH_API_URL_2 ?? 'http://127.0.0.1:4001',
]

try {
  // This integration database/Redis instance is disposable. Clear only the
  // auth limiter keys so earlier auth smoke tests do not consume this budget.
  const keys = await redis.keys('devmesh:rate-limit:auth:*')
  if (keys.length) await redis.del(...keys)

  for (let index = 0; index < 20; index += 1) {
    const response = await fetch(
      baseUrls[index % baseUrls.length] + '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'distributed-rate-limit@example.test',
          password: 'incorrect-password',
        }),
      },
    )
    assert.equal(response.status, 401, `request ${index + 1} should remain under the shared limit`)
  }

  const blocked = await fetch(baseUrls[0] + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'distributed-rate-limit@example.test',
      password: 'incorrect-password',
    }),
  })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers.get('ratelimit-limit'), '20')
  assert.equal(blocked.headers.get('ratelimit-remaining'), '0')

  console.log('Distributed rate-limit integration passed across two API instances.')
} finally {
  await redis.quit()
}
