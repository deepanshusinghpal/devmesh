export function createContentSecurityPolicy(apiBaseUrl, { development = false } = {}) {
  let apiOrigin

  if (apiBaseUrl === '/') {
    apiOrigin = ''
  } else {
    try {
      const apiUrl = new URL(apiBaseUrl)
      if (!['http:', 'https:'].includes(apiUrl.protocol)) {
        throw new TypeError('API URL must use HTTP or HTTPS')
      }
      apiOrigin = apiUrl.origin
    } catch {
      throw new TypeError('VITE_API_URL must be a valid HTTP or HTTPS URL')
    }
  }

  const developmentConnections = development
    ? " ws://localhost:5173 ws://127.0.0.1:5173"
    : ''

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin}${developmentConnections}`,
  ].join('; ')
}
