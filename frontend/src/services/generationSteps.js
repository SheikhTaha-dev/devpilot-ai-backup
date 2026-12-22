// At most 32 staged provider calls plus assembly and finalization.
export async function runGenerationSteps(send, clientRequestId, onProgress) {
  let continueFrom
  let requestId = clientRequestId
  for (let step = 0; step < 35; step++) {
    const { status, data } = await send({ clientRequestId: requestId || undefined, resumable: true, continueFrom })
    if (status !== 202) return data
    if (!data.continueFrom || data.continueFrom === continueFrom || !data.clientRequestId
      || (requestId && data.clientRequestId !== requestId)
      || !Number.isInteger(data.completedBatches) || !Number.isInteger(data.totalBatches)
      || data.completedBatches < 0 || data.completedBatches > data.totalBatches) {
      throw new Error('Invalid generation checkpoint. Refresh the project before retrying.')
    }
    onProgress?.(data.completedBatches, data.totalBatches)
    requestId = data.clientRequestId
    continueFrom = data.continueFrom
  }
  throw new Error('Generation exceeded its step limit.')
}
