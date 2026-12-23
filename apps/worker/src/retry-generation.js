export function isRetryGenerationCurrent(queueGeneration, jobGeneration) {
  // Queue messages created before generation tracking belong to the initial
  // generation only. Never infer the current DB generation for an old message.
  const generation = queueGeneration ?? 0

  return Number.isInteger(generation) && generation >= 0 &&
    Number.isInteger(jobGeneration) && jobGeneration >= 0 &&
    generation === jobGeneration
}
