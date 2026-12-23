export async function recoverOrphanedRunningJobs({
  prisma,
  queue,
  redis,
  staleAfterMs = 60000,
  batchSize = 100,
  now = new Date(),
  onExhausted,
}) {
  if (!prisma?.job?.findMany || !prisma?.$transaction) {
    throw new TypeError('prisma must provide job.findMany and $transaction')
  }
  if (!queue?.add || !redis?.exists) {
    throw new TypeError('queue.add and redis.exists are required')
  }
  if (!Number.isInteger(staleAfterMs) || staleAfterMs < 1) {
    throw new TypeError('staleAfterMs must be a positive integer')
  }
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new TypeError('batchSize must be a positive integer')
  }

  const cutoff = new Date(now.getTime() - staleAfterMs)
  const candidates = await prisma.job.findMany({
    where: { status: 'RUNNING', startedAt: { lt: cutoff } },
    include: {
      attempts: {
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: 1,
      },
    },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
    take: batchSize,
  })

  let recovered = 0
  let exhausted = 0

  for (const job of candidates) {
    const attempt = job.attempts?.[0]
    if (attempt?.workerId) {
      const heartbeatExists = await redis.exists('devmesh:workers:' + attempt.workerId)
      if (heartbeatExists) continue
    }

    const finishedAt = now
    const durationMs = job.startedAt
      ? Math.max(0, finishedAt.getTime() - job.startedAt.getTime())
      : null
    const attemptsUsed = job.attemptCount ?? job.attempts?.length ?? 0
    const hasAttemptsLeft = attemptsUsed < job.maxAttempts
    const nextStatus = hasAttemptsLeft ? 'QUEUED' : 'FAILED'
    const message = hasAttemptsLeft
      ? 'Worker lease expired; job queued for recovery'
      : 'Worker lease expired; maximum attempts exhausted'

    const outcome = await prisma.$transaction(async tx => {
      const updated = await tx.job.updateMany({
        where: {
          id: job.id,
          status: 'RUNNING',
          startedAt: job.startedAt,
        },
        data: {
          status: nextStatus,
          startedAt: null,
          completedAt: hasAttemptsLeft ? null : finishedAt,
          errorMessage: message,
        },
      })
      if (updated.count !== 1) return false

      if (attempt?.id) {
        await tx.jobAttempt.updateMany({
          where: { id: attempt.id, status: 'RUNNING' },
          data: {
            status: 'FAILED',
            finishedAt,
            durationMs,
            errorMessage: message,
          },
        })
      }

      await tx.jobEvent.create({
        data: {
          jobId: job.id,
          eventType: nextStatus,
          message,
          metadata: {
            reason: 'worker-lease-expired',
            workerId: attempt?.workerId ?? null,
            attemptsUsed,
            maxAttempts: job.maxAttempts,
          },
        },
      })
      return true
    })

    if (!outcome) continue

    if (hasAttemptsLeft) {
      await queue.add(
        job.type,
        { jobId: job.id, retryGeneration: job.retryGeneration },
        {
          jobId: `${job.id}-recovery-${job.retryGeneration}-${attemptsUsed}`,
          attempts: Math.max(1, job.maxAttempts - attemptsUsed),
          backoff: { type: 'exponential', delay: 1000 },
        },
      )
      recovered += 1
    } else {
      exhausted += 1
      if (typeof onExhausted === 'function') await onExhausted(job.id)
    }
  }

  return { scanned: candidates.length, recovered, exhausted }
}
