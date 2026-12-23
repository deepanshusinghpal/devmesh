import test from 'node:test'
import assert from 'node:assert/strict'
import {
  areDependenciesComplete,
  enqueueDependentsForCompletedJob,
  reconcileQueuedDependents,
} from '../src/dependencies.js'

test('a job with no dependencies is ready', () => {
  assert.equal(areDependenciesComplete([]), true)
  assert.equal(areDependenciesComplete(), true)
})

test('a job is ready only when every dependency completed', () => {
  assert.equal(
    areDependenciesComplete([
      { dependencyJob: { status: 'COMPLETED' } },
      { dependencyJob: { status: 'COMPLETED' } },
    ]),
    true,
  )

  for (const status of ['QUEUED', 'RUNNING', 'RETRYING', 'FAILED', 'CANCELLED']) {
    assert.equal(
      areDependenciesComplete([
        { dependencyJob: { status: 'COMPLETED' } },
        { dependencyJob: { status } },
      ]),
      false,
      `dependency with status ${status} must block execution`,
    )
  }
})

test('missing dependency records are not considered complete', () => {
  assert.equal(areDependenciesComplete([{ dependencyJob: null }]), false)
  assert.equal(areDependenciesComplete([{}]), false)
})

test('completed prerequisite enqueues only dependents whose full dependency set is complete', async () => {
  const ready = {
    id: 'ready-job',
    type: 'file.process',
    status: 'QUEUED',
    retryGeneration: 2,
    maxAttempts: 4,
    dependencies: [{ dependencyJob: { id: 'parent', status: 'COMPLETED' } }],
  }
  const blocked = {
    ...ready,
    id: 'blocked-job',
    dependencies: [
      { dependencyJob: { id: 'parent', status: 'COMPLETED' } },
      { dependencyJob: { id: 'other', status: 'RUNNING' } },
    ],
  }
  const added = []
  const prisma = {
    jobDependency: {
      async findMany() {
        return [{ dependentJob: ready }, { dependentJob: blocked }]
      },
    },
  }
  const queue = {
    async add(...args) { added.push(args) },
  }

  const count = await enqueueDependentsForCompletedJob({
    prisma,
    queue,
    completedJobId: 'parent',
  })

  assert.equal(count, 1)
  assert.equal(added.length, 1)
  assert.equal(added[0][0], 'file.process')
  assert.deepEqual(added[0][1], { jobId: 'ready-job', retryGeneration: 2 })
  assert.equal(added[0][2].jobId, 'ready-job')
  assert.equal(added[0][2].attempts, 4)
})

test('reconciliation paginates through queued dependents and enqueues only ready jobs', async () => {
  const firstPage = [{
    id: 'blocked',
    type: 'file.process',
    status: 'QUEUED',
    dependencies: [{ dependencyJob: { status: 'FAILED' } }],
  }]
  const secondPage = [{
    id: 'ready',
    type: 'report.generate',
    status: 'QUEUED',
    retryGeneration: 0,
    maxAttempts: 3,
    dependencies: [{ dependencyJob: { status: 'COMPLETED' } }],
  }]
  const calls = []
  const added = []
  const prisma = {
    job: {
      async findMany(args) {
        calls.push(args)
        if (calls.length === 1) return firstPage
        if (calls.length === 2) return secondPage
        return []
      },
    },
  }
  const queue = {
    async add(...args) { added.push(args) },
  }

  const result = await reconcileQueuedDependents({
    prisma,
    queue,
    batchSize: 1,
  })

  assert.deepEqual(result, { scanned: 2, enqueued: 1 })
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[1].cursor, { id: 'blocked' })
  assert.equal(calls[1].skip, 1)
  assert.equal(added.length, 1)
  assert.equal(added[0][1].jobId, 'ready')
})

test('a later reconciliation retries a dependent after a transient queue failure', async () => {
  const job = {
    id: 'recoverable',
    type: 'file.process',
    status: 'QUEUED',
    retryGeneration: 0,
    maxAttempts: 2,
    dependencies: [{ dependencyJob: { status: 'COMPLETED' } }],
  }
  const prisma = {
    job: { async findMany() { return [job] } },
  }
  let attempts = 0
  const queue = {
    async add() {
      attempts += 1
      if (attempts === 1) throw new Error('Redis temporarily unavailable')
    },
  }

  await assert.rejects(
    reconcileQueuedDependents({ prisma, queue }),
    /Redis temporarily unavailable/,
  )
  const result = await reconcileQueuedDependents({ prisma, queue })

  assert.deepEqual(result, { scanned: 1, enqueued: 1 })
  assert.equal(attempts, 2)
})

test('reconciliation rejects invalid batch sizes', async () => {
  await assert.rejects(
    reconcileQueuedDependents({
      prisma: {},
      queue: {},
      batchSize: 0,
    }),
    /batchSize must be a positive integer/,
  )
})
