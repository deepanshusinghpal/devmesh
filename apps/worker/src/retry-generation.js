export function isRetryGenerationCurrent(queueGeneration, jobGeneration) {
  // Queue messages created before generation tracking belong to the initial
  // generation only. Never infer the current DB generation for an old message.
  const generation = queueGeneration ?? 0

  return Number.isInteger(generation) &&
    Number.isInteger(jobGeneration) &&
    generation === jobGeneration
}
