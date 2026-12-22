import test from 'node:test'
import assert from 'node:assert/strict'
import { runGenerationSteps } from '../src/services/generationSteps.js'

const step = (continueFrom, completedBatches) => ({
  status: 202, data: { continueFrom, completedBatches, clientRequestId: 'test-run', totalBatches: 1 }
})

test('only the final response completes generation, with progress reported after each save', async () => {
  const responses = [step('plan', 0), step('batch', 1), { status: 200, data: { project: 'ready' } }]
  const sent = []
  const progress = []
  const result = await runGenerationSteps(body => {
    sent.push(body)
    return responses.shift()
  }, '', (...counts) => progress.push(counts))
  assert.deepEqual(result, { project: 'ready' })
  assert.deepEqual(progress, [[0, 1], [1, 1]])
  assert.deepEqual(sent.map(body => body.continueFrom), [undefined, 'plan', 'batch'])
  assert.deepEqual(sent.map(body => body.clientRequestId), [undefined, 'test-run', 'test-run'])
  assert.ok(sent.every(body => body.resumable))
})

test('invalid cursors and changed request identities stop the loop', async () => {
  await assert.rejects(runGenerationSteps(() => step('duplicate', 0)), /Invalid generation checkpoint/)
  await assert.rejects(runGenerationSteps(() => step('plan', 0), 'different'), /Invalid generation checkpoint/)
  await assert.rejects(runGenerationSteps(() => step('plan', 2)), /Invalid generation checkpoint/)
})

test('single responses need no cursor and failures never silently retry', async () => {
  assert.equal(await runGenerationSteps(() => ({ status: 201, data: 'done' })), 'done')
  let calls = 0
  await assert.rejects(runGenerationSteps(() => { calls++; throw Error('offline') }), /offline/)
  assert.equal(calls, 1)
})
