import { chromium } from 'playwright'
import { prisma } from '@devmesh/database'

const baseUrl = process.env.WEB_BASE_URL ?? 'http://localhost:5173'
const email = `devmesh-e2e-${Date.now()}@example.test`
const password = 'DevMesh-E2E-Password-2026!'
const browserErrors = []
let userId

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

  const registeredUser = await prisma.user.findUnique({ where: { email } })
  if (!registeredUser) throw new Error('Registered E2E user was not persisted')
  userId = registeredUser.id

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
  await successfulDialog.getByText('COMPLETED', { exact: true }).waitFor({ timeout: 30000 })
  await successfulDialog.getByRole('button', { name: 'Close job details' }).click()

  const project = await prisma.project.findFirst({ where: { ownerId: userId } })
  if (!project) throw new Error('Registered E2E project was not created')

  const retryJobName = 'Browser E2E manual retry'
  await prisma.job.create({
    data: {
      projectId: project.id,
      name: retryJobName,
      type: 'file.process',
      status: 'FAILED',
      payload: { text: 'This job must succeed after a manual retry' },
      errorMessage: 'Intentional failure fixture for the browser test',
      events: {
        create: {
          eventType: 'FAILED',
          message: 'Intentional failure fixture for the browser test',
        },
      },
    },
  })

  const retryDetailsButton = page.getByRole('button', { name: `View details for ${retryJobName}` })
  await retryDetailsButton.waitFor({ timeout: 15000 })
  await retryDetailsButton.click()

  const retryDialog = page.getByRole('dialog', { name: 'Job Details' })
  await retryDialog.getByText('FAILED', { exact: true }).waitFor()
  await retryDialog.getByRole('button', { name: 'Retry Job' }).click()
  await page.getByRole('status').getByText('Job queued for retry').waitFor()
  await retryDialog.getByText('COMPLETED', { exact: true }).waitFor({ timeout: 30000 })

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
  if (userId) {
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
  }
  await prisma.$disconnect()
}
