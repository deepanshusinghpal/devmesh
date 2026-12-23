export function areDependenciesComplete(dependencies = []) {
  return dependencies.every(
    dependency => dependency.dependencyJob?.status === 'COMPLETED',
  )
}

function queueOptions(job) {
  const queueId = job.errorMessage?.startsWith('Worker lease expired')
    ? `${job.id}-recovery-${job.retryGeneration}-${job.attemptCount}`
    : job.id
  return {
    jobId: queueId,
    attempts: job.errorMessage?.startsWith('Worker lease expired')
      ? Math.max(1, job.maxAttempts - job.attemptCount)
      : job.maxAttempts,
    backoff: { type: 'exponential', delay: 1000 },
  }
}

async function enqueueIfReady(queue, job) {
  if (
    job.status !== 'QUEUED' ||
    !areDependenciesComplete(job.dependencies)
  ) {
    return false
  }

  await queue.add(
    job.type,
    { jobId: job.id, retryGeneration: job.retryGeneration },
    queueOptions(job),
  )
  return true
}

export async function enqueueDependentsForCompletedJob({
  prisma,
  queue,
  completedJobId,
}) {
  const links = await prisma.jobDependency.findMany({
    where: { dependencyJobId: completedJobId },
    include: {
      dependentJob: {
        include: {
          dependencies: {
            include: {
              dependencyJob: { select: { id: true, status: true } },
            },
          },
        },
      },
    },
  })

  let enqueued = 0
  for (const link of links) {
    if (await enqueueIfReady(queue, link.dependentJob)) enqueued += 1
  }
  return enqueued
}

// Periodic reconciliation repairs missed queue submissions for every queued job.
// BullMQ job IDs make repeated adds safe; incomplete dependencies remain blocked.
export async function reconcileQueuedDependents({
  prisma,
  queue,
  batchSize = 100,
  maxJobsPerRun = 1000,
  cursor: initialCursor = null,
}) {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new TypeError('batchSize must be a positive integer')
  }
  if (!Number.isInteger(maxJobsPerRun) || maxJobsPerRun < 1) {
    throw new TypeError('maxJobsPerRun must be a positive integer')
  }

  let cursor = initialCursor
  let scanned = 0
  let enqueued = 0
  let hasMore = false

  while (scanned < maxJobsPerRun) {
    const take = Math.min(batchSize, maxJobsPerRun - scanned)
    const jobs = await prisma.job.findMany({
      where: { status: 'QUEUED' },
      include: {
        dependencies: {
          include: {
            dependencyJob: { select: { id: true, status: true } },
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })

    if (jobs.length === 0) {
      cursor = null
      break
    }

    for (const job of jobs) {
      if (await enqueueIfReady(queue, job)) enqueued += 1
    }

    scanned += jobs.length
    cursor = jobs[jobs.length - 1].id
    if (jobs.length < take) {
      cursor = null
      break
    }
    if (scanned >= maxJobsPerRun) hasMore = true
  }

  return {
    scanned,
    enqueued,
    nextCursor: hasMore ? cursor : null,
    hasMore,
  }
}
