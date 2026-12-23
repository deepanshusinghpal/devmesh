import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { createContentSecurityPolicy } from './src/security-policy.js'

function securityPolicyPlugin(policy) {
  return {
    name: 'devmesh-security-policy',
    transformIndexHtml(html) {
      const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`
      return html.replace('</head>', `  ${meta}\n  </head>`)
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', policy)
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('X-Frame-Options', 'DENY')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
        next()
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '../../', 'VITE_')
  const apiBaseUrl = env.VITE_API_URL || 'http://localhost:4000'
  const policy = createContentSecurityPolicy(apiBaseUrl)

  return {
    envDir: '../../',
    plugins: [react(), securityPolicyPlugin(policy)],
    server: { port: 5173 },
  }
})
