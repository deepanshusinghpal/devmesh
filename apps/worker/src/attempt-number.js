export function nextAttemptNumber(claimedAttemptCount, persistedAttemptCount) {
  if (
    !Number.isInteger(claimedAttemptCount) ||
    claimedAttemptCount < 1 ||
    !Number.isInteger(persistedAttemptCount) ||
    persistedAttemptCount < 0
  ) {
    throw new TypeError('attempt counters must be non-negative integers')
  }

  return Math.max(claimedAttemptCount, persistedAttemptCount + 1)
}
