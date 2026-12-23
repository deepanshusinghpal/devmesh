import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { sendNotification, verifyWebhookSignature } from '../src/notifications.js'

test('sends email through Resend with idempotency and returns delivery metadata', async () => {
  let request
  const result = await sendNotification(
    { channel: 'email', to: 'person@example.com', subject: 'Hello', message: 'World', idempotencyKey: 'job-1' },
    {
      env: { RESEND_API_KEY: 'test-key', NOTIFICATION_FROM_EMAIL: 'DevMesh <notify@example.com>' },
      fetchImpl: async (url, options) => {
        request = { url: String(url), options }
        return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 })
      },
      now: () => new Date('2026-12-23T10:00:00.000Z'),
    },
  )
  assert.equal(request.url, 'https://api.resend.com/emails')
  assert.equal(request.options.headers.Authorization, 'Bearer test-key')
  assert.equal(request.options.headers['Idempotency-Key'], 'job-1')
  assert.equal(result.status, 'delivered')
  assert.equal(result.providerMessageId, 'email_123')
  assert.equal(result.recipient, 'person@example.com')
})

test('sends signed webhook with timestamp and stable idempotency key', async () => {
  let request
  const result = await sendNotification(
    { channel: 'webhook', message: 'job finished', data: { jobId: 'j1' }, idempotencyKey: 'job-1' },
    {
      env: { NOTIFICATION_WEBHOOK_URL: 'https://hooks.example.com/devmesh', NOTIFICATION_WEBHOOK_SECRET: 'secret' },
      fetchImpl: async (url, options) => {
        request = { url: String(url), options }
        return new Response(null, { status: 204 })
      },
      now: () => new Date('2026-12-23T10:00:00.000Z'),
    },
  )
  assert.equal(request.options.headers['Idempotency-Key'], 'job-1')
  assert.equal(request.options.headers['X-DevMesh-Timestamp'], '1798020000')
  assert.match(request.options.headers['X-DevMesh-Signature'], /^sha256=/)
  assert.equal(result.provider, 'webhook')
  assert.equal(result.status, 'delivered')
})

test('fails clearly when provider credentials are missing', async () => {
  await assert.rejects(
    sendNotification({ channel: 'email', to: 'person@example.com', message: 'hi', idempotencyKey: 'job-2' }, { env: {} }),
    /RESEND_API_KEY is not configured/,
  )
})

test('propagates provider failures so BullMQ can retry delivery', async () => {
  await assert.rejects(
    sendNotification(
      { channel: 'email', to: 'person@example.com', message: 'hi', idempotencyKey: 'job-3' },
      {
        env: { RESEND_API_KEY: 'key', NOTIFICATION_FROM_EMAIL: 'notify@example.com' },
        fetchImpl: async () => new Response(JSON.stringify({ message: 'rate limited' }), { status: 429 }),
      },
    ),
    /HTTP 429: rate limited/,
  )
})

test('rejects insecure webhook URLs', async () => {
  await assert.rejects(
    sendNotification(
      { channel: 'webhook', message: 'hi', idempotencyKey: 'job-4' },
      { env: { NOTIFICATION_WEBHOOK_URL: 'http://localhost/hook', NOTIFICATION_WEBHOOK_SECRET: 'secret' } },
    ),
    /must be an HTTPS URL/,
  )
})

test('verifies webhook signatures and rejects stale timestamps', () => {
  const timestamp = '1798020000'
  const body = '{"event":"test"}'
  const signature = `sha256=${createHmac('sha256', 'secret').update(`${timestamp}.${body}`).digest('hex')}`
  assert.equal(verifyWebhookSignature({ body, timestamp, signature, secret: 'secret', now: 1798020000000 }), true)
  assert.equal(verifyWebhookSignature({ body: body + 'x', timestamp, signature, secret: 'secret', now: 1798020000000 }), false)
  assert.equal(verifyWebhookSignature({ body, timestamp: '1', signature, secret: 'secret', now: 1798020000000 }), false)
})
