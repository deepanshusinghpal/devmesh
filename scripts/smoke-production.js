const apiBaseUrl = process.env.API_BASE_URL
const webBaseUrl = process.env.WEB_BASE_URL

if (!apiBaseUrl || !webBaseUrl) {
  console.error('Set API_BASE_URL and WEB_BASE_URL to the deployed HTTPS origins.')
  process.exit(2)
}

function parseOrigin(value, name) {
  const url = new URL(value)
  if (url.protocol !== 'https:') {
    throw new TypeError(`${name} must use HTTPS`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError(`${name} must be an origin without a path, query, or fragment`)
  }
  return url
}

function requireHeader(response, header, expected) {
  const actual = response.headers.get(header)
  if (!actual || (expected && !actual.includes(expected))) {
    throw new Error(`Missing or invalid ${header} response header`)
  }
}

async function main() {
  const api = parseOrigin(apiBaseUrl, 'API_BASE_URL')
  const web = parseOrigin(webBaseUrl, 'WEB_BASE_URL')
  const timeout = AbortSignal.timeout(10000)

  const healthResponse = await fetch(new URL('/health', api), {
    headers: { accept: 'application/json' },
    signal: timeout,
    redirect: 'error',
  })
  if (!healthResponse.ok) {
    throw new Error(`API health check returned HTTP ${healthResponse.status}`)
  }
  const health = await healthResponse.json()
  if (
    health.status !== 'ok' ||
    health.database !== 'connected' ||
    health.redis !== 'connected'
  ) {
    throw new Error('API health response does not confirm database and Redis connectivity')
  }
  requireHeader(healthResponse, 'strict-transport-security', 'max-age=')
  requireHeader(healthResponse, 'x-content-type-options', 'nosniff')
  requireHeader(healthResponse, 'x-frame-options', 'DENY')

  const webResponse = await fetch(web, {
    headers: { accept: 'text/html' },
    signal: timeout,
    redirect: 'error',
  })
  if (!webResponse.ok) {
    throw new Error(`Dashboard returned HTTP ${webResponse.status}`)
  }
  const contentType = webResponse.headers.get('content-type') || ''
  if (!contentType.includes('text/html')) {
    throw new Error('Dashboard did not return an HTML document')
  }
  requireHeader(webResponse, 'content-security-policy')
  requireHeader(webResponse, 'strict-transport-security', 'max-age=')
  requireHeader(webResponse, 'x-content-type-options', 'nosniff')
  requireHeader(webResponse, 'x-frame-options', 'DENY')

  console.log('Production smoke checks passed:')
  console.log('- API is healthy; PostgreSQL and Redis are connected.')
  console.log('- API and dashboard expose expected security headers.')
  console.log('- Dashboard is serving HTML over HTTPS.')
}

main().catch(error => {
  console.error(`Production smoke check failed: ${error.message}`)
  process.exitCode = 1
})
