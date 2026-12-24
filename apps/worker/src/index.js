
import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Queue, Worker } from 'bullmq'
import { enqueueDependentsForCompletedJob, reconcileQueuedDependents } from './dependencies.js'
import { recoverOrphanedRunningJobs } from './recovery.js'
import { isRetryGenerationCurrent } from './retry-generation.js'
import { nextAttemptNumber } from './attempt-number.js'
import { generateReport } from './report.js'
import { sendNotification } from './notifications.js'
import IORedis from 'ioredis'

dotenv.config({
  path: path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../.env',
  ),
})

const { prisma } = await import('@devmesh/database')

const QUEUE_NAME = 'devmesh-jobs'

const workerInstanceId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`
const workerHeartbeatKey = `devmesh:workers:${workerInstanceId}`
const activeQueueJobs = new Set()
let heartbeatInterval
let dependencyReconcileInterval
let dependencyReconcileCursor = null

async function publishWorkerHeartbeat() {
  try {
    await connection.set(
      workerHeartbeatKey,
      JSON.stringify({
        id: workerInstanceId,
        pid: process.pid,
        status: 'ready',
        activeJobs: activeQueueJobs.size,
        lastHeartbeatAt: new Date().toISOString(),
      }),
      'EX',
      45,
    )
  } catch (error) {
    console.error('[worker] heartbeat update failed:', error.message)
  }
}

const connection = new IORedis(
  process.env.REDIS_URL ?? 'redis://localhost:6379',
  { maxRetriesPerRequest: null },
)

const dependencyQueue = new Queue(QUEUE_NAME, { connection })

function getPayload(payload) {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    return {}
  }

  return payload
}

async function processJob(job) {
  const payload = getPayload(job.payload)

  switch (job.type) {
    case 'file.process': {
      const text =
        typeof payload.text === 'string'
          ? payload.text
          : job.name

      if (!text.trim()) {
        throw new Error('File processing requires non-empty text')
      }

      const normalizedText = text.replace(/\r\n/g, '\n')
      const trimmedText = normalizedText.trim()

      return {
        type: 'file.process',
        inputType:
          typeof payload.text === 'string'
            ? 'payload.text'
            : 'job.name',
        characterCount: text.length,
        wordCount: trimmedText
          ? trimmedText.split(/\s+/).length
          : 0,
        lineCount: normalizedText.split('\n').length,
        preview: text.slice(0, 200),
        processedAt: new Date().toISOString(),
      }
    }

    case 'report.generate': {
      return generateReport(payload)
    }

    case 'catalog.sync': {
      const products = Array.isArray(payload.products)
        ? payload.products
        : []

      if (
        !products.every(
          product =>
            product !== null &&
            typeof product === 'object' &&
            !Array.isArray(product),
        )
      ) {
        throw new Error('payload.products must contain objects')
      }

      return {
        type: 'catalog.sync',
        syncedAt: new Date().toISOString(),
        productCount: products.length,
        products: products.map((product, index) => ({
          ...product,
          syncIndex: index + 1,
        })),
        summary: {
          productsProcessed: products.length,
          status: 'SUCCESS',
        },
      }
    }

    case 'notification.send': {
      return sendNotification({
        ...payload,
        message: typeof payload.message === 'string' && payload.message.trim() ? payload.message : job.name,
        idempotencyKey: `devmesh-job-${job.id}-generation-${job.retryGeneration}`,
      })
    }

    default:
      throw new Error(`Unsupported job type: ${job.type}`)
  }
}

async function enqueueReadyDependents(completedJobId) {
  try {
    await enqueueDependentsForCompletedJob({
      prisma,
      queue: dependencyQueue,
      completedJobId,
    })
  } catch (error) {
    console.error('[worker] could not enqueue ready dependent jobs:', error.message)
  }
}

async function reconcileDependencies() {
  try {
    const recovery = await recoverOrphanedRunningJobs({
      prisma,
      queue: dependencyQueue,
      redis: connection,
      onExhausted: cancelBlockedDependents,
    })
    if (recovery.recovered > 0 || recovery.exhausted > 0) {
      console.log(`[worker] recovered ${recovery.recovered} orphaned job(s); ${recovery.exhausted} exhausted`)
    }
    const result = await reconcileQueuedDependents({
      prisma,
      queue: dependencyQueue,
      cursor: dependencyReconcileCursor,
      batchSize: 100,
      maxJobsPerRun: 1000,
    })
    dependencyReconcileCursor = result.nextCursor
    if (result.enqueued > 0) {
      console.log(
        `[worker] queue reconciliation enqueued ${result.enqueued} of ${result.scanned} queued job(s)`,
      )
    }
  } catch (error) {
    console.error('[worker] dependency reconciliation failed:', error.message)
  }
}

async function cancelBlockedDependents(failedJobId) {
  try {
    const failedJob = await prisma.job.findUnique({ where: { id: failedJobId } })
    if (failedJob?.status !== 'FAILED') return

    const pendingIds = [failedJobId]
    const visitedIds = new Set([failedJobId])

    while (pendingIds.length) {
      const dependencyJobId = pendingIds.shift()
      const links = await prisma.jobDependency.findMany({
        where: { dependencyJobId },
        select: { dependentJobId: true },
      })

      for (const link of links) {
        const dependentJobId = link.dependentJobId
        if (visitedIds.has(dependentJobId)) continue
        visitedIds.add(dependentJobId)

        const updated = await prisma.job.updateMany({
          where: { id: dependentJobId, status: 'QUEUED' },
          data: {
            status: 'CANCELLED',
            completedAt: new Date(),
            errorMessage: 'Dependency ' + dependencyJobId + ' failed',
          },
        })

        if (updated.count === 1) {
          await prisma.jobEvent.create({
            data: {
              jobId: dependentJobId,
              eventType: 'CANCELLED',
              message: 'Job cancelled because dependency ' + dependencyJobId + ' failed',
            },
          })
          pendingIds.push(dependentJobId)
        }
      }
    }
  } catch (error) {
    console.error('[worker] could not cancel blocked dependents:', error.message)
  }
}

const worker = new Worker(
  QUEUE_NAME,
  async queueJob => {
    const jobId = queueJob.data.jobId
    const startedAt = new Date()
    let job
    let attempt
    let retryGeneration

    try {
      job = await prisma.job.findUnique({
        where: { id: jobId },
      })

      if (!job) {
        throw new Error(`Job not found in database: ${jobId}`)
      }

      // Older queue executions must not affect a newer retry cycle.
      retryGeneration =
        queueJob.data.retryGeneration ?? 0

      if (!isRetryGenerationCurrent(retryGeneration, job.retryGeneration)) {
        console.log(
          `[worker] skipping stale queue job ${queueJob.id} for ${jobId}`,
        )
        return { skipped: true, reason: 'stale-retry-generation' }
      }

      const started = await prisma.$transaction(async tx => {
        // Claim the job row first. This serializes competing queue deliveries
        // before allocating the next attempt number.
        const claimed = await tx.job.updateMany({
          where: {
            id: jobId,
            retryGeneration,
            status: { in: ['QUEUED', 'RETRYING'] },
          },
          data: {
            status: 'RUNNING',
            startedAt,
            attemptCount: { increment: 1 },
            errorMessage: null,
          },
        })

        if (claimed.count !== 1) {
          return false
        }

        const claimedJob = await tx.job.findUnique({
          where: { id: jobId },
          select: { attemptCount: true },
        })
        const previousAttempts = await tx.jobAttempt.count({
          where: { jobId },
        })
        attempt = nextAttemptNumber(claimedJob.attemptCount, previousAttempts)
        if (attempt !== claimedJob.attemptCount) {
          await tx.job.update({
            where: { id: jobId },
            data: { attemptCount: attempt },
          })
        }

        await tx.jobAttempt.create({
          data: {
            jobId,
            attempt,
            status: 'RUNNING',
            startedAt,
            workerId: workerInstanceId,
          },
        })

        await tx.jobEvent.create({
          data: {
            jobId,
            eventType: 'RUNNING',
            message: `Worker started attempt ${attempt}`,
            metadata: { retryGeneration },
          },
        })

        return true
      })

      if (!started) {
        console.log(
          `[worker] skipping job ${jobId}; status or retry generation changed`,
        )
        return { skipped: true, reason: 'job-not-claimable' }
      }

      console.log(
        `[worker] processing ${jobId}: ${job.name} (${job.type})`,
      )

      const result = await processJob(job)
      const finishedAt = new Date()
      const durationMs = Math.max(
        0,
        finishedAt.getTime() - startedAt.getTime(),
      )

      const completed = await prisma.$transaction(async tx => {
        const updated = await tx.job.updateMany({
          where: {
            id: jobId,
            retryGeneration,
            status: 'RUNNING',
          },
          data: {
            status: 'COMPLETED',
            result,
            completedAt: finishedAt,
            errorMessage: null,
          },
        })

        if (updated.count !== 1) {
          return false
        }

        await tx.jobAttempt.update({
          where: {
            jobId_attempt: { jobId, attempt },
          },
          data: {
            status: 'COMPLETED',
            finishedAt,
            durationMs,
          },
        })

        await tx.jobEvent.create({
          data: {
            jobId,
            eventType: 'COMPLETED',
            message: `${job.type} handler completed successfully`,
            metadata: { durationMs, retryGeneration },
          },
        })

        return true
      })

      if (!completed) {
        console.log(
          `[worker] completion ignored because ${jobId} changed retry generation or status`,
        )
        return { skipped: true, reason: 'job-state-changed' }
      }

      console.log(`[worker] completed ${jobId}: ${job.type}`)
      await enqueueReadyDependents(jobId)
      return result
    } catch (error) {
      const finishedAt = new Date()
      const durationMs = Math.max(
        0,
        finishedAt.getTime() - startedAt.getTime(),
      )
      const errorMessage =
        error instanceof Error ? error.message : String(error)

      const maxAttempts = Math.max(
        1,
        Number(queueJob.opts.attempts ?? job?.maxAttempts ?? 1),
      )
      const willRetry = (queueJob.attemptsMade + 1) < maxAttempts

      console.error(
        `[worker] attempt ${queueJob.attemptsMade + 1}/${maxAttempts} failed for ${jobId}:`,
        errorMessage,
      )

      if (job && attempt != null && retryGeneration != null) {
        try {
          await prisma.$transaction(async tx => {
            // Only the current retry generation may update job state.
            const updated = await tx.job.updateMany({
              where: {
                id: jobId,
                retryGeneration,
                status: 'RUNNING',
              },
              data: {
                status: willRetry ? 'RETRYING' : 'FAILED',
                errorMessage,
                ...(willRetry ? {} : { completedAt: finishedAt }),
              },
            })

            if (updated.count !== 1) {
              console.log(
                `[worker] ignored stale failure for ${jobId}, generation ${retryGeneration}`,
              )
              return
            }

            await tx.jobAttempt.upsert({
              where: {
                jobId_attempt: { jobId, attempt },
              },
              create: {
                jobId,
                attempt,
                status: 'FAILED',
                startedAt,
                finishedAt,
                durationMs,
                workerId: `worker-${process.pid}`,
                errorMessage,
              },
              update: {
                status: 'FAILED',
                finishedAt,
                durationMs,
                errorMessage,
              },
            })

            await tx.jobEvent.create({
              data: {
                jobId,
                eventType: willRetry ? 'RETRYING' : 'FAILED',
                message: willRetry
                  ? `Attempt ${attempt} failed; retry expected`
                  : `Job failed after ${attempt} attempt(s)`,
                metadata: {
                  attempt,
                  maxAttempts,
                  durationMs,
                  errorMessage,
                  retryGeneration,
                },
              },
            })
          })
        } catch (persistenceError) {
          console.error(
            `[worker] could not save failure details for ${jobId}:`,
            persistenceError instanceof Error
              ? persistenceError.message
              : String(persistenceError),
          )
        }
      }

      if (!willRetry && job) {
        await cancelBlockedDependents(jobId)
      }

      // BullMQ must receive real processing errors to trigger automatic retries.
      throw error
    }
  },
  {
    connection,
    concurrency: 4,
  },
)


worker.on('ready', () => {
  console.log(`[worker] ready; queue=${QUEUE_NAME}`)
  void publishWorkerHeartbeat()
  void reconcileDependencies()
  heartbeatInterval = setInterval(() => void publishWorkerHeartbeat(), 15000)
  dependencyReconcileInterval = setInterval(() => void reconcileDependencies(), 15000)
  dependencyReconcileInterval.unref?.()
  heartbeatInterval.unref?.()
})

worker.on('active', job => {
  if (job?.id) activeQueueJobs.add(job.id)
  void publishWorkerHeartbeat()
})

worker.on('completed', job => {
  if (job?.id) activeQueueJobs.delete(job.id)
  void publishWorkerHeartbeat()
  console.log(`[worker] completed queue job ${job.id}`)
})

worker.on('failed', (job, error) => {
  if (job?.id) activeQueueJobs.delete(job.id)
  void publishWorkerHeartbeat()
  console.error(
    `[worker] failed queue job ${job?.id}:`,
    error.message,
  )
})

worker.on('error', error => {
  console.error('[worker] infrastructure error:', error.message)
})

let shuttingDown = false

async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true

  console.log(`[worker] ${signal} received; closing gracefully`)

  try {
    if (heartbeatInterval) clearInterval(heartbeatInterval)
    if (dependencyReconcileInterval) clearInterval(dependencyReconcileInterval)
    await connection.del(workerHeartbeatKey)
    await worker.close()
    await dependencyQueue.close()
    await connection.quit()
    await prisma.$disconnect()
  } catch (error) {
    console.error('[worker] shutdown error:', error)
    process.exitCode = 1
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
