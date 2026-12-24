import { spawn, spawnSync } from 'node:child_process'

const migration = spawnSync('npm', ['run', 'db:migrate:deploy'], {
  stdio: 'inherit',
  env: process.env,
})

if (migration.error) {
  console.error('[demo] unable to run database migrations:', migration.error)
  process.exit(1)
}

if (migration.status !== 0) {
  process.exit(migration.status ?? 1)
}

const children = []
let stopping = false
let exitCode = 0

function stop(signal = 'SIGTERM') {
  if (stopping) return
  stopping = true

  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill(signal)
  }

  const forceStop = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGKILL')
    }
  }, 10000)
  forceStop.unref()
}

for (const entry of [
  ['api', 'apps/api/src/index.js'],
  ['worker', 'apps/worker/src/index.js'],
]) {
  const [name, script] = entry
  const child = spawn(process.execPath, [script], {
    stdio: 'inherit',
    env: process.env,
  })
  children.push(child)

  child.on('error', error => {
    console.error(`[demo] ${name} process failed to start:`, error)
    exitCode = 1
    stop()
  })

  child.on('exit', (code, signal) => {
    if (stopping) return
    console.error(`[demo] ${name} process exited unexpectedly (code=${code}, signal=${signal})`)
    exitCode = code ?? 1
    stop()
  })
}

process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))

process.on('beforeExit', () => {
  if (stopping) process.exitCode = exitCode
})
