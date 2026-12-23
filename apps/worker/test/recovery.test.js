import test from 'node:test'
import assert from 'node:assert/strict'
import { recoverOrphanedRunningJobs } from '../src/recovery.js'

function createPrisma(job) {
  const updates = []
  const events = []
  return {
    updates,
    events,
    job: {
      async findMany() { return [job] },
      async updateMany(args) {
        updates.push(args)
        return { count: 1 }
      },
    },
    async $transaction(callback) {
      return callback({
        job: { updateMany: this.job.updateMany.bind(this.job) },
        jobAttempt: {
          async updateMany(args) { updates.push(args); return { count: 1 } },
        },
        jobEvent: {
          async create(args) { events.push(args); return args },
        },
      })
    },
  }
}

const staleJob = () => ({
  id: 'orphan-job',
  type: 'file.process',
  status: 'RUNNING',
  startedAt: new Date('2026-01-01T00:00:00.000Z'),
  retryGeneration: 2,
  maxAttempts: 3,
  attemptCount: 1,
  attempts: [{
    id: 'attempt-1',
    workerId: 'worker-dead',
    startedAt: new Date('2026-01-01T00:00:00.000Z'),
    status: 'RUNNING',
  }],
})

test('recovers a stale running job only after its worker heartbeat disappears', async () => {
  const prisma = createPrisma(staleJob())
  const added = []
  const redis = { async exists(key) { assert.equal(key, 'devmesh:workers:worker-dead'); return 0 } }
  const queue = { async add(...args) { added.push(args) } }

  const result = await recoverOrphanedRunningJobs({
    prisma, queue, redis, staleAfterMs: 60000,
    now: new Date('2026-01-01T00:02:00.000Z'),
  })

  assert.deepEqual(result, { scanned: 1, recovered: 1, exhausted: 0 })
  assert.equal(prisma.updates[0].data.status, 'QUEUED')
  assert.equal(prisma.updates[1].data.status, 'FAILED')
  assert.equal(added.length, 1)
  assert.deepEqual(added[0][1], { jobId: 'orphan-job', retryGeneration: 2 })
  assert.equal(added[0][2].attempts, 2)
  assert.equal(prisma.events[0].data.eventType, 'QUEUED')
})

test('does not recover a stale-looking job while its worker heartbeat is alive', async () => {
  const prisma = createPrisma(staleJob())
  let adds = 0
  const result = await recoverOrphanedRunningJobs({
    prisma,
    queue: { async add() { adds += 1 } },
    redis: { async exists() { return 1 } },
    staleAfterMs: 60000,
    now: new Date('2026-01-01T00:02:00.000Z'),
  })

  assert.deepEqual(result, { scanned: 1, recovered: 0, exhausted: 0 })
  assert.equal(prisma.updates.length, 0)
  assert.equal(adds, 0)
})

test('marks a stale job failed when its configured attempts are exhausted', async () => {
  const job = staleJob()
  job.maxAttempts = 1
  const prisma = createPrisma(job)
  let adds = 0
  const result = await recoverOrphanedRunningJobs({
    prisma,
    queue: { async add() { adds += 1 } },
    redis: { async exists() { return 0 } },
    staleAfterMs: 60000,
    now: new Date('2026-01-01T00:02:00.000Z'),
  })

  assert.deepEqual(result, { scanned: 1, recovered: 0, exhausted: 1 })
  assert.equal(prisma.updates[0].data.status, 'FAILED')
  assert.equal(prisma.events[0].data.eventType, 'FAILED')
  assert.equal(adds, 0)
})

test('does not inspect jobs before the stale cutoff', async () => {
  const prisma = createPrisma(staleJob())
  prisma.job.findMany = async args => {
    assert.equal(args.where.status, 'RUNNING')
    return []
  }
  const result = await recoverOrphanedRunningJobs({
    prisma, queue: { async add() {} }, redis: { async exists() { return 0 } },
    staleAfterMs: 60000,
    now: new Date('2026-01-01T00:00:30.000Z'),
  })
  assert.deepEqual(result, { scanned: 0, recovered: 0, exhausted: 0 })
})

test('validates recovery dependencies and limits', async () => {
  await assert.rejects(recoverOrphanedRunningJobs({}), /prisma must provide/)
  await assert.rejects(
    recoverOrphanedRunningJobs({
      prisma: { job: { findMany() {} }, $transaction() {} },
      queue: { add() {} },
      redis: { exists() {} },
      staleAfterMs: 0,
    }),
    /staleAfterMs/,
  )
})

test('cancels downstream work when crash recovery exhausts attempts', async () => {
  const job = staleJob()
  job.maxAttempts = 1
  const prisma = createPrisma(job)
  const exhaustedIds = []
  const result = await recoverOrphanedRunningJobs({
    prisma,
    queue: { async add() {} },
    redis: { async exists() { return 0 } },
    staleAfterMs: 60000,
    now: new Date('2026-01-01T00:02:00.000Z'),
    onExhausted: async id => exhaustedIds.push(id),
  })
  assert.equal(result.exhausted, 1)
  assert.deepEqual(exhaustedIds, ['orphan-job'])
})
