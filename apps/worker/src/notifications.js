import { createHmac, timingSafeEqual } from 'node:crypto'

const DEFAULT_TIMEOUT_MS = 10000

function required(value, name) {
  if (!value || !String(value).trim()) throw new Error(`${name} is not configured`)
  return String(value).trim()
}

async function readProviderError(response) {
  const text = await response.text().catch(() => '')
  let message = text.slice(0, 500)
  try {
    const body = JSON.parse(text)
    message = body.message || body.error?.message || body.error || message
  } catch {}
  return `Notification provider returned HTTP ${response.status}: ${message || response.statusText}`
}

export async function sendNotification(payload, {
  env = process.env,
  fetchImpl = fetch,
  now = () => new Date(),
} = {}) {
  const channel = payload.channel || 'email'
  const message = required(payload.message, 'Notification message')
  const idempotencyKey = required(payload.idempotencyKey, 'Notification idempotency key')
  const timeoutMs = Math.max(1000, Number(env.NOTIFICATION_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    if (channel === 'simulation') {
      return {
        type: 'notification.send',
        status: 'simulated',
        provider: 'simulation',
        recipient: payload.to || null,
        deliveredAt: now().toISOString(),
      }
    }

    if (channel === 'email') {
      const apiKey = required(env.RESEND_API_KEY, 'RESEND_API_KEY')
      const from = required(env.NOTIFICATION_FROM_EMAIL, 'NOTIFICATION_FROM_EMAIL')
      const to = required(payload.to, 'payload.to')
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject: payload.subject || 'DevMesh notification',
          text: message,
        }),
      })
      if (!response.ok) throw new Error(await readProviderError(response))
      const data = await response.json()
      return {
        type: 'notification.send',
        status: 'delivered',
        provider: 'resend',
        providerMessageId: data.id || null,
        recipient: to,
        deliveredAt: now().toISOString(),
      }
    }

    if (channel === 'webhook') {
      const url = new URL(required(env.NOTIFICATION_WEBHOOK_URL, 'NOTIFICATION_WEBHOOK_URL'))
      if (url.protocol !== 'https:' || url.username || url.password) {
        throw new Error('NOTIFICATION_WEBHOOK_URL must be an HTTPS URL without embedded credentials')
      }
      const secret = required(env.NOTIFICATION_WEBHOOK_SECRET, 'NOTIFICATION_WEBHOOK_SECRET')
      const timestamp = String(Math.floor(now().getTime() / 1000))
      const body = JSON.stringify({
        id: idempotencyKey,
        type: 'devmesh.notification',
        message,
        data: payload.data ?? null,
        createdAt: now().toISOString(),
      })
      const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
      const response = await fetchImpl(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          'X-DevMesh-Timestamp': timestamp,
          'X-DevMesh-Signature': `sha256=${signature}`,
        },
        body,
      })
      if (!response.ok) throw new Error(await readProviderError(response))
      return {
        type: 'notification.send',
        status: 'delivered',
        provider: 'webhook',
        deliveredAt: now().toISOString(),
      }
    }

    throw new Error(`Unsupported notification channel: ${channel}`)
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Notification provider request timed out')
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

export function verifyWebhookSignature({ body, timestamp, signature, secret, now = Date.now(), toleranceSeconds = 300 }) {
  if (!body || !timestamp || !signature || !secret) return false
  const seconds = Number(timestamp)
  if (!Number.isInteger(seconds) || Math.abs(Math.floor(now / 1000) - seconds) > toleranceSeconds) return false
  const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
  const left = Buffer.from(expected)
  const right = Buffer.from(signature)
  return left.length === right.length && timingSafeEqual(left, right)
}
