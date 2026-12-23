export function buildDailyJobHistory(rows, days, now = new Date()) {
  const buckets = new Map()
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(now)
    date.setUTCHours(0, 0, 0, 0)
    date.setUTCDate(date.getUTCDate() - offset)
    const key = date.toISOString().slice(0, 10)
    buckets.set(key, { date: key, completed: 0, failed: 0 })
  }

  for (const row of rows) {
    const date = new Date(row.day).toISOString().slice(0, 10)
    const bucket = buckets.get(date)
    if (!bucket) continue
    const count = Number(row.count) || 0
    if (row.status === 'COMPLETED') bucket.completed = count
    if (row.status === 'FAILED') bucket.failed = count
  }

  return [...buckets.values()]
}
