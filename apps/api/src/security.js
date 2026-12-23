const DEFAULT_WINDOW_MS = 15 * 60 * 1000
const DEFAULT_MAX_REQUESTS = 600
const MAX_TRACKED_CLIENTS = 10000

export function securityHeaders(_req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Resource-Policy': 'same-site',
  })
  next()
}

export function createRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  now = Date.now,
} = {}) {
  if (!Number.isInteger(windowMs) || windowMs < 1) {
    throw new TypeError('windowMs must be a positive integer')
  }
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new TypeError('maxRequests must be a positive integer')
  }

  const clients = new Map()

  return function rateLimit(req, res, next) {
    const currentTime = now()
    const key = req.ip || req.socket?.remoteAddress || 'unknown'
    let client = clients.get(key)

    if (!client || currentTime - client.startedAt >= windowMs) {
      if (!client) {
        // Prune expired entries before admitting a new address, then enforce a
        // hard ceiling even if every tracked address is still inside its window.
        if (clients.size >= MAX_TRACKED_CLIENTS) {
          for (const [clientKey, entry] of clients) {
            if (currentTime - entry.startedAt >= windowMs) clients.delete(clientKey)
          }
        }
        while (clients.size >= MAX_TRACKED_CLIENTS) {
          clients.delete(clients.keys().next().value)
        }
      }
      client = { startedAt: currentTime, count: 0 }
      clients.set(key, client)
    }

    client.count += 1
    const remaining = Math.max(0, maxRequests - client.count)
    const resetSeconds = Math.max(1, Math.ceil((client.startedAt + windowMs - currentTime) / 1000))

    res.set({
      'RateLimit-Limit': String(maxRequests),
      'RateLimit-Remaining': String(remaining),
      'RateLimit-Reset': String(resetSeconds),
    })

    if (client.count > maxRequests) {
      res.set('Retry-After', String(resetSeconds))
      return res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again later.',
        },
      })
    }

    return next()
  }
}
