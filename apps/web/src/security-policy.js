export function createContentSecurityPolicy(apiBaseUrl) {
  let apiOrigin

  try {
    const apiUrl = new URL(apiBaseUrl)
    if (!['http:', 'https:'].includes(apiUrl.protocol)) {
      throw new TypeError('API URL must use HTTP or HTTPS')
    }
    apiOrigin = apiUrl.origin
  } catch {
    throw new TypeError('VITE_API_URL must be a valid HTTP or HTTPS URL')
  }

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
    `connect-src 'self' ${apiOrigin}`,
  ].join('; ')
}
