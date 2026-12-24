import { chromium } from 'playwright'
const baseUrl = process.env.WEB_BASE_URL ?? 'http://localhost:5173'
const email = `devmesh-e2e-${Date.now()}@example.test`
const apiUrl = process.env.E2E_API_URL ?? baseUrl
const password = 'DevMesh-E2E-Password-2026!'
const browserErrors = []

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox'],
})

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.on('pageerror', error => browserErrors.push(error.message))

  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Welcome back' }).waitFor()

  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await page.getByLabel('Display name').fill('Browser QA')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.locator('form').getByRole('button', { name: 'Create account' }).click()

  await page.getByRole('heading', { name: 'Welcome, Browser QA' }).waitFor({ timeout: 20000 })
  await page.getByText('System operational').waitFor({ timeout: 20000 })
  await page.getByText(/\d+ workers online/).waitFor({ timeout: 20000 })

  const successfulJobName = 'Browser E2E successful job'
  await page.getByRole('button', { name: 'Create job' }).click()
  await page.getByLabel('Job name').fill(successfulJobName)
  await page.locator('#job-payload').fill(JSON.stringify({ text: 'Verify the DevMesh browser workflow' }, null, 2))
  await page.locator('form[aria-labelledby="create-job-title"]').getByRole('button', { name: 'Create job' }).click()
  await page.getByRole('status').getByText('Job saved successfully').waitFor()
  await page.getByRole('button', { name: `View details for ${successfulJobName}` }).waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: `View details for ${successfulJobName}` }).click()

  const successfulDialog = page.getByRole('dialog', { name: 'Job Details' })
  await successfulDialog.getByText('COMPLETED', { exact: true }).first().waitFor({ timeout: 30000 })
  await successfulDialog.getByRole('button', { name: 'Close job details' }).click()

  const retryJobName = 'Browser E2E manual retry'
  const fixture = await page.evaluate(async ({ apiUrl, name }) => {
    const response = await fetch(new URL('/api/v1/__e2e__/jobs/failed', apiUrl), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-DevMesh-Request': '1' },
      body: JSON.stringify({ name }),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error?.message || 'Unable to create retry fixture')
    return result.data
  }, { apiUrl, name: retryJobName })
  if (!fixture?.id) throw new Error('Failed-job fixture did not return a job ID')

  const retryDetailsButton = page.getByRole('button', { name: `View details for ${retryJobName}` })
  await retryDetailsButton.waitFor({ timeout: 15000 })
  await retryDetailsButton.click()

  const retryDialog = page.getByRole('dialog', { name: 'Job Details' })
  await retryDialog.getByText('FAILED', { exact: true }).first().waitFor()
  await retryDialog.getByRole('button', { name: 'Retry Job' }).click()
  await page.getByRole('status').getByText('Job queued for retry').waitFor()
  await retryDialog.getByText('COMPLETED', { exact: true }).first().waitFor({ timeout: 30000 })

  await retryDialog.getByRole('button', { name: 'Close job details' }).click()
  await page.getByRole('button', { name: 'Create job' }).click()
  await page.getByLabel('Job name').fill('Browser E2E invalid JSON')
  await page.locator('#job-payload').fill('{ invalid json')
  await page.locator('form[aria-labelledby="create-job-title"]').getByRole('button', { name: 'Create job' }).click()
  await page.getByRole('alert').getByText('Input must be valid JSON').waitFor()
  await page.getByRole('button', { name: 'Dismiss notification' }).click()

  if (browserErrors.length) {
    throw new Error(`Browser runtime errors: ${browserErrors.join('; ')}`)
  }

  console.log('Dashboard browser E2E passed: registration, live health/workers, job execution, manual retry, and validation feedback.')
} finally {
  await browser.close()
}
