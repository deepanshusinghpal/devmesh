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
  if (process.env.NODE_ENV === 'production') {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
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

const REDIS_RATE_LIMIT_SCRIPT = 'local current = redis.call("INCR", KEYS[1])\n' +
  'local ttl = redis.call("PTTL", KEYS[1])\n' +
  'if current == 1 or ttl < 0 then\n' +
  '  redis.call("PEXPIRE", KEYS[1], ARGV[1])\n' +
  '  ttl = redis.call("PTTL", KEYS[1])\n' +
  'end\n' +
  'return { current, ttl }'

export function createRedisRateLimiter({
  redis,
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  keyPrefix = 'devmesh:rate-limit:api',
} = {}) {
  if (!redis || typeof redis.eval !== 'function') {
    throw new TypeError('redis must provide an eval method')
  }
  if (!Number.isInteger(windowMs) || windowMs < 1) {
    throw new TypeError('windowMs must be a positive integer')
  }
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new TypeError('maxRequests must be a positive integer')
  }
  if (typeof keyPrefix !== 'string' || !keyPrefix.trim()) {
    throw new TypeError('keyPrefix must be a non-empty string')
  }

  return async function redisRateLimit(req, res, next) {
    const clientAddress = req.ip || req.socket?.remoteAddress || 'unknown'
    const key = keyPrefix + ':' + encodeURIComponent(clientAddress)
    let result

    try {
      result = await redis.eval(REDIS_RATE_LIMIT_SCRIPT, 1, key, String(windowMs))
    } catch {
      res.set({ 'Retry-After': '1', 'Cache-Control': 'no-store' })
      return res.status(503).json({
        error: {
          code: 'RATE_LIMITER_UNAVAILABLE',
          message: 'Request protection is temporarily unavailable. Please retry shortly.',
        },
      })
    }

    const count = Number(result?.[0])
    const ttlMs = Number(result?.[1])
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(ttlMs) || ttlMs < 0) {
      res.set({ 'Retry-After': '1', 'Cache-Control': 'no-store' })
      return res.status(503).json({
        error: {
          code: 'RATE_LIMITER_UNAVAILABLE',
          message: 'Request protection returned an invalid response.',
        },
      })
    }

    const resetSeconds = Math.max(1, Math.ceil(ttlMs / 1000))
    res.set({
      'RateLimit-Limit': String(maxRequests),
      'RateLimit-Remaining': String(Math.max(0, maxRequests - count)),
      'RateLimit-Reset': String(resetSeconds),
    })

    if (count > maxRequests) {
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

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function createCsrfProtection({ allowedOrigin }) {
  if (typeof allowedOrigin !== 'string' || !allowedOrigin.trim()) {
    throw new TypeError('allowedOrigin must be a non-empty origin')
  }
  const normalizedOrigin = new URL(allowedOrigin).origin

  return function csrfProtection(req, res, next) {
    const cookieHeader = req.get('cookie') ?? ''
    const hasSessionCookie = cookieHeader.split(';').some(part => part.trim().startsWith('devmesh_session='))
    if (!hasSessionCookie || SAFE_METHODS.has(req.method)) return next()

    const origin = req.get('origin')
    const requestMarker = req.get('x-devmesh-request')
    if (origin !== normalizedOrigin || requestMarker !== '1') {
      return res.status(403).json({
        error: { code: 'CSRF_REJECTED', message: 'Request origin could not be verified' },
      })
    }
    return next()
  }
}
