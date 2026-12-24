import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Queue } from 'bullmq'
import IORedis from 'ioredis'
import { prisma } from '@devmesh/database'
import { recoverOrphanedRunningJobs } from '../src/recovery.js'

const connection = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
  maxRetriesPerRequest: null,
})
const queue = new Queue('devmesh-jobs', { connection })
const suffix = randomUUID()
const createdQueueIds = []
let projectId

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(200)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function enqueue(job, queueId = job.id, generation = job.retryGeneration) {
  createdQueueIds.push(queueId)
  return queue.add(
    job.type,
    { jobId: job.id, retryGeneration: generation },
    { jobId: queueId, attempts: job.maxAttempts, backoff: { type: 'exponential', delay: 100 } },
  )
}

try {
  const user = await prisma.user.create({
    data: {
      email: `worker-integration-${suffix}@example.test`,
      displayName: 'Worker Integration',
      passwordHash: 'not-used-by-this-test',
      projects: { create: { name: 'Worker integration project' } },
    },
    include: { projects: true },
  })
  projectId = user.projects[0].id

  const first = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker integration parent',
      type: 'file.process',
      payload: { text: 'worker integration success' },
    },
  })
  const dependent = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker integration dependent',
      type: 'report.generate',
      payload: { records: [{ score: 10 }, { score: 20 }] },
    },
  })
  await prisma.jobDependency.create({
    data: { dependencyJobId: first.id, dependentJobId: dependent.id },
  })

  await enqueue(first)
  await waitFor(async () => {
    const jobs = await prisma.job.findMany({
      where: { id: { in: [first.id, dependent.id] } },
    })
    return jobs.length === 2 && jobs.every(job => job.status === 'COMPLETED')
  }, 'successful dependent job chain')

  const successfulAttempts = await prisma.jobAttempt.findMany({
    where: { jobId: { in: [first.id, dependent.id] } },
  })
  assert.equal(successfulAttempts.length, 2)
  assert.ok(successfulAttempts.every(attempt => attempt.status === 'COMPLETED'))

  const staleProtected = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker stale generation protection',
      type: 'file.process',
      payload: { text: 'only current generation should execute' },
      retryGeneration: 1,
    },
  })
  await enqueue(staleProtected, `${staleProtected.id}-stale-generation-zero`, 0)
  await enqueue(staleProtected, `${staleProtected.id}-current-generation-one`, 1)

  const generationResult = await waitFor(async () => {
    const job = await prisma.job.findUnique({ where: { id: staleProtected.id } })
    return job?.status === 'COMPLETED' ? job : null
  }, 'current retry generation execution')
  assert.equal(generationResult.attemptCount, 1)
  const generationAttempts = await prisma.jobAttempt.count({
    where: { jobId: staleProtected.id },
  })
  assert.equal(generationAttempts, 1)

  const duplicateProtected = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker duplicate execution protection',
      type: 'file.process',
      payload: { text: 'must execute once across worker instances' },
    },
  })
  await enqueue(duplicateProtected, `${duplicateProtected.id}-duplicate-a`)
  await enqueue(duplicateProtected, `${duplicateProtected.id}-duplicate-b`)
  const duplicateResult = await waitFor(async () => {
    const job = await prisma.job.findUnique({ where: { id: duplicateProtected.id } })
    return job?.status === 'COMPLETED' ? job : null
  }, 'duplicate execution protection across workers')
  assert.equal(duplicateResult.attemptCount, 1)
  assert.equal(
    await prisma.jobAttempt.count({ where: { jobId: duplicateProtected.id } }),
    1,
  )

  const manualRetry = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker manual retry integration',
      type: 'report.generate',
      payload: { records: [null] },
      maxAttempts: 3,
    },
  })
  await enqueue(manualRetry)
  const failedRetry = await waitFor(async () => {
    const job = await prisma.job.findUnique({ where: { id: manualRetry.id } })
    return job?.status === 'FAILED' ? job : null
  }, 'automatic retries exhausted before manual retry')
  assert.equal(failedRetry.attemptCount, 3)
  assert.equal(
    await prisma.jobAttempt.count({ where: { jobId: manualRetry.id } }),
    3,
  )

  const nextGeneration = failedRetry.retryGeneration + 1
  await prisma.$transaction(async tx => {
    await tx.job.update({
      where: { id: manualRetry.id },
      data: {
        payload: { records: [{ score: 42 }] },
        status: 'QUEUED',
        retryGeneration: nextGeneration,
        startedAt: null,
        completedAt: null,
        result: null,
        errorMessage: null,
      },
    })
    await tx.jobEvent.create({
      data: {
        jobId: manualRetry.id,
        eventType: 'QUEUED',
        message: 'Integration test manually retried corrected input',
        metadata: { retryGeneration: nextGeneration },
      },
    })
  })
  await enqueue(manualRetry, `${manualRetry.id}-manual-${nextGeneration}`, nextGeneration)
  const manuallyRetried = await waitFor(async () => {
    const job = await prisma.job.findUnique({ where: { id: manualRetry.id } })
    return job?.status === 'COMPLETED' ? job : null
  }, 'manual retry succeeding in a new generation')
  assert.equal(manuallyRetried.retryGeneration, nextGeneration)
  assert.equal(manuallyRetried.attemptCount, 4)
  const manualRetryAttempts = await prisma.jobAttempt.findMany({
    where: { jobId: manualRetry.id },
    orderBy: { attempt: 'asc' },
  })
  assert.equal(manualRetryAttempts.length, 4)
  assert.deepEqual(
    manualRetryAttempts.map(attempt => attempt.status),
    ['FAILED', 'FAILED', 'FAILED', 'COMPLETED'],
  )

  const orphaned = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker crash recovery integration',
      type: 'file.process',
      payload: { text: 'recovered after worker loss' },
      status: 'RUNNING',
      attemptCount: 1,
      startedAt: new Date(Date.now() - 120000),
      attempts: {
        create: {
          attempt: 1,
          status: 'RUNNING',
          startedAt: new Date(Date.now() - 120000),
          workerId: 'worker-that-no-longer-exists',
        },
      },
    },
  })
  const recovery = await recoverOrphanedRunningJobs({
    prisma,
    queue,
    redis: connection,
    staleAfterMs: 60000,
  })
  assert.equal(recovery.recovered, 1)
  const recovered = await waitFor(async () => {
    const job = await prisma.job.findUnique({ where: { id: orphaned.id } })
    return job?.status === 'COMPLETED' ? job : null
  }, 'orphaned running job recovery')
  assert.equal(recovered.attemptCount, 2)
  const recoveryAttempts = await prisma.jobAttempt.findMany({
    where: { jobId: orphaned.id },
    orderBy: { attempt: 'asc' },
  })
  assert.equal(recoveryAttempts.length, 2)
  assert.equal(recoveryAttempts[0].status, 'FAILED')
  assert.equal(recoveryAttempts[1].status, 'COMPLETED')

  const failing = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker integration failing prerequisite',
      type: 'unsupported.integration-handler',
      payload: {},
      maxAttempts: 1,
    },
  })
  const blocked = await prisma.job.create({
    data: {
      projectId,
      name: 'Worker integration blocked dependent',
      type: 'file.process',
      payload: { text: 'must not run after prerequisite failure' },
    },
  })
  await prisma.jobDependency.create({
    data: { dependencyJobId: failing.id, dependentJobId: blocked.id },
  })
  await enqueue(failing)

  await waitFor(async () => {
    const jobs = await prisma.job.findMany({
      where: { id: { in: [failing.id, blocked.id] } },
    })
    return jobs.length === 2 &&
      jobs.find(job => job.id === failing.id)?.status === 'FAILED' &&
      jobs.find(job => job.id === blocked.id)?.status === 'CANCELLED'
  }, 'failed prerequisite and cancelled dependent')

  console.log('Worker integration smoke tests passed: execution, dependency chaining, duplicate execution protection, stale-generation rejection, crash recovery, and dependent cancellation.')
} finally {
  if (projectId) {
    await prisma.project.delete({ where: { id: projectId } }).catch(() => {})
  }
  for (const id of createdQueueIds) {
    const queued = await queue.getJob(id).catch(() => null)
    if (queued) await queued.remove().catch(() => {})
  }
  await queue.close()
  await connection.quit()
  await prisma.$disconnect()
}
