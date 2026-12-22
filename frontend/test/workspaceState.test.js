import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyFollowUpFailure,
  createPendingConversationMessage,
  getConversationMessages,
  getFollowUpStatusMessage,
  getWorkspaceActivityLabel,
  getWorkspaceConversationMessages,
  getWorkspaceComposerState,
  getWorkspaceGenerationState,
  getWorkspaceMessageDeliveryStatus,
  getPersistedWorkspaceTaskStatus,
  hasWorkspacePreviewOutput,
  getWorkspaceSourceFiles,
  isStaleFollowUpTerminalSnapshot,
  markConversationMessageDelivered,
  mergeWorkspaceConversationMessages,
  resolveWorkspaceSourceFile,
  resolveGenerationSummary,
  resolveWorkspaceProjectId,
  shouldCollapseWorkspaceMessage,
  shouldReconcileWorkspaceGeneration,
  recoverInitialGeneration,
  shouldStartInitialGeneration,
} from '../src/pages/Workspace/workspaceState.js'

test('follow-up failures distinguish persistence, generation, and unknown outcomes', () => {
  assert.equal(classifyFollowUpFailure({ code: 'GENERATION_CANCELLED' }), 'cancelled')
  assert.equal(classifyFollowUpFailure({ code: 'FOLLOW_UP_PERSISTENCE_FAILED' }), 'persistence-failed')
  assert.equal(classifyFollowUpFailure({ code: 'PROVIDER_ERROR' }), 'generation-failed')
  assert.equal(classifyFollowUpFailure(new TypeError('fetch failed')), 'network-unknown')
  assert.match(getFollowUpStatusMessage('persistence-failed'), /could not be saved/i)
  assert.match(getFollowUpStatusMessage('working'), /persistence succeeds/i)
  assert.match(getFollowUpStatusMessage('cancelled'), /stopped/i)
})

test('workspace project resolution prefers a deep-link query parameter', () => {
  const storage = { getItem: () => 'saved-project' }
  assert.equal(resolveWorkspaceProjectId(new URLSearchParams('project=query-project'), storage), 'query-project')
  assert.equal(resolveWorkspaceProjectId(new URLSearchParams(), storage), 'saved-project')
  assert.equal(resolveWorkspaceProjectId(new URLSearchParams(), { getItem: () => null }), null)
})

test('conversation restoration keeps persisted messages distinct from an empty history', () => {
  const messages = [{ role: 'user', content: 'Improve the hero', status: 'completed' }]
  assert.strictEqual(getConversationMessages({ messages }), messages)
  assert.deepEqual(getConversationMessages({ messages: 'not-an-array' }), [])
  assert.deepEqual(getConversationMessages(null), [])
})

test('initial generation is eligible only for a ready project and only once', () => {
  assert.equal(shouldStartInitialGeneration({ generationStatus: 'ready' }, false), true)
  assert.equal(shouldStartInitialGeneration({ generationStatus: 'ready' }, true), false)
  assert.equal(shouldStartInitialGeneration({ generationStatus: 'generating' }, false), false)
  assert.equal(shouldStartInitialGeneration({ generationStatus: 'completed' }, false), false)
})

test('workspace reconciliation is active only for persisted generating projects', () => {
  assert.equal(shouldReconcileWorkspaceGeneration({ generationStatus: 'generating' }), true)
  assert.equal(shouldReconcileWorkspaceGeneration({ generationStatus: 'completed' }), false)
  assert.equal(shouldReconcileWorkspaceGeneration(null), false)
})

test('stale terminal snapshots cannot complete the active follow-up', () => {
  const previousFollowUp = [{ role: 'user', clientMessageId: 'previous-request', status: 'completed' }]
  const activeFollowUp = [{ role: 'user', clientMessageId: 'active-request', status: 'pending' }]
  assert.equal(isStaleFollowUpTerminalSnapshot({ generationStatus: 'completed' }, previousFollowUp, 'active-request'), true)
  assert.equal(isStaleFollowUpTerminalSnapshot({ generationStatus: 'completed' }, activeFollowUp, 'active-request'), false)
  assert.equal(isStaleFollowUpTerminalSnapshot({ generationStatus: 'generating' }, [], 'active-request'), false)
  assert.equal(isStaleFollowUpTerminalSnapshot({ generationStatus: 'completed' }, previousFollowUp, ''), false)
})

test('persisted follow-up terminal states are restored without misclassifying initial generation', () => {
  const followUp = [{ role: 'user', clientMessageId: 'request-1', status: 'completed' }]
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'completed' }, followUp), 'completed')
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'completed' }, followUp, 'request-2'), '')
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'completed' }, followUp, 'request-1'), 'completed')
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'failed', generationError: 'Generation was cancelled by the user.' }, followUp), 'cancelled')
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'failed', generationError: 'The generated changes could not be saved.' }, followUp), 'persistence-failed')
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'failed', generationError: 'The provider failed.' }, followUp), 'generation-failed')
  assert.equal(getPersistedWorkspaceTaskStatus({ generationStatus: 'failed' }, []), '')
})

test('workspace generation states distinguish in-progress, completed, failed, and setup projects', () => {
  assert.equal(getWorkspaceGenerationState({ generationStatus: 'generating' }), 'generating')
  assert.equal(getWorkspaceGenerationState({ generationStatus: 'completed', generatedFiles: [{ path: 'App.jsx' }] }), 'completed')
  assert.equal(getWorkspaceGenerationState({ generationStatus: 'failed', generatedFiles: [{ path: 'App.jsx' }] }), 'preserved')
  assert.equal(getWorkspaceGenerationState({ generationStatus: 'completed', generatedFiles: [] }), 'setup')
  assert.equal(getWorkspaceGenerationState({ generationStatus: 'failed' }), 'failed')
  assert.equal(getWorkspaceGenerationState({ generationStatus: 'draft' }), 'setup')
})

test('an active follow-up keeps the last saved Preview available during reconciliation', () => {
  const project = { generationStatus: 'generating', generatedFiles: [{ path: 'App.jsx', content: 'saved' }] }
  const state = getWorkspaceGenerationState(project)
  assert.equal(hasWorkspacePreviewOutput(project, state), true)
  assert.equal(hasWorkspacePreviewOutput({ generationStatus: 'generating', generatedFiles: [] }, state), false)
})

test('follow-up messages begin in a visible pending state', () => {
  const message = createPendingConversationMessage('Improve the hero section', 'message-1')
  assert.deepEqual(message, {
    id: 'message-1',
    role: 'user',
    content: 'Improve the hero section',
    status: 'pending',
    deliveryStatus: 'sending',
    local: true,
  })
})

test('message delivery status is independent from the follow-up task status', () => {
  const pending = createPendingConversationMessage('Change the background', 'message-1')
  assert.equal(getWorkspaceMessageDeliveryStatus(pending), 'Sending')

  const delivered = markConversationMessageDelivered([pending], 'message-1')[0]
  assert.equal(delivered.status, 'pending')
  assert.equal(delivered.deliveryStatus, 'sent')
  assert.equal(getWorkspaceMessageDeliveryStatus(delivered), 'Sent')

  assert.equal(getWorkspaceMessageDeliveryStatus({ role: 'user', status: 'failed', deliveryStatus: 'sent' }), 'Sent')
  assert.equal(getWorkspaceMessageDeliveryStatus({ role: 'user', status: 'failed', deliveryStatus: 'failed' }), 'Failed')
})

test('stale conversation snapshots cannot remove an accepted local follow-up', () => {
  const pending = createPendingConversationMessage('Improve the hero', 'request-1')
  const stale = [{ role: 'assistant', content: 'Previous result', status: 'completed' }]
  const merged = mergeWorkspaceConversationMessages([pending], stale)
  assert.equal(merged.at(-1).clientMessageId, undefined)
  assert.equal(merged.at(-1).content, 'Improve the hero')
  assert.equal(merged.at(-1).deliveryStatus, 'sending')
})

test('optimistic request identity reconciles with the persisted clientMessageId', () => {
  const pending = createPendingConversationMessage('Improve the hero', 'request-1')
  const persisted = [{
    clientMessageId: 'request-1',
    role: 'user',
    content: 'Improve the hero',
    status: 'pending',
    deliveryStatus: 'sent',
  }]
  const merged = mergeWorkspaceConversationMessages([pending], persisted)
  assert.equal(merged.length, 1)
  assert.equal(merged[0].clientMessageId, 'request-1')
  assert.equal(merged[0].deliveryStatus, 'sent')
})

test('terminal local follow-up state wins over an older persisted pending snapshot', () => {
  const failed = {
    id: 'request-1',
    clientMessageId: 'request-1',
    role: 'user',
    content: 'Improve the hero',
    status: 'failed',
    deliveryStatus: 'sent',
  }
  const persistedPending = [{
    clientMessageId: 'request-1',
    role: 'user',
    content: 'Improve the hero',
    status: 'pending',
    deliveryStatus: 'sent',
  }]
  assert.equal(mergeWorkspaceConversationMessages([failed], persistedPending)[0].status, 'failed')
})

test('generation summary is derived from saved project context without changing files', () => {
  const generatedFiles = [{ path: 'frontend/src/App.jsx', content: 'unchanged' }]
  const summary = resolveGenerationSummary({
    requirements: {
      pages: ['Home', 'About'],
      features: ['Contact form'],
      designPreferences: ['Style: Modern'],
    },
    generatedFiles,
  })
  assert.deepEqual(summary.pages, ['Home', 'About'])
  assert.deepEqual(summary.features, ['Contact form'])
  assert.deepEqual(summary.designDirection, ['Style: Modern'])
  assert.deepEqual(summary.sections, [])
  assert.equal(summary.fileCount, 1)
  assert.equal(generatedFiles[0].content, 'unchanged')
})

test('workspace code mode keeps a valid selected source file and handles empty projects', () => {
  const files = [
    { path: 'README.md', content: '# Project' },
    { path: 'src/App.jsx', content: 'export default function App() {}' },
    { path: '', content: 'ignored' },
    { path: 'binary.png', content: null },
  ]

  assert.deepEqual(getWorkspaceSourceFiles(files).map((file) => file.path), ['README.md', 'src/App.jsx'])
  assert.equal(resolveWorkspaceSourceFile(files, 'src/App.jsx').path, 'src/App.jsx')
  assert.equal(resolveWorkspaceSourceFile(files, 'missing.jsx').path, 'README.md')
  assert.equal(resolveWorkspaceSourceFile([], ''), null)
})

test('workspace presents the original request and generated summary without persisting duplicates', () => {
  const project = {
    prompt: 'Build a calm studio website',
    requirements: {
      pages: ['Home', 'Work'],
      features: ['Contact form'],
      designPreferences: ['Primary Color: Slate (#334155)'],
    },
    generatedFiles: [{ path: 'src/App.jsx', content: 'export default function App() {}' }],
  }
  const messages = getWorkspaceConversationMessages(project, [{ role: 'user', content: 'Improve the hero', status: 'completed' }])
  assert.equal(messages.length, 3)
  assert.match(messages[0].content, /Build a calm studio website/)
  assert.match(messages[0].content, /Primary Color: Slate/)
  assert.equal(messages[1].role, 'assistant')
  assert.equal(getWorkspaceConversationMessages(project, [
    { role: 'user', content: project.prompt, status: 'completed' },
    { role: 'assistant', content: 'Saved summary', status: 'completed' },
  ]).length, 2)
})

test('workspace activity remains honest when only overall status is available', () => {
  assert.match(getWorkspaceActivityLabel({ generationSubmitting: true }), /preparing/i)
  assert.match(getWorkspaceActivityLabel({ sendingFollowUp: true }), /applying/i)
  assert.equal(getWorkspaceActivityLabel(), '')
})

test('composer stays editable but cannot submit while generation is active', () => {
  const state = getWorkspaceComposerState({
    hasPreviewOutput: true,
    sendingFollowUp: true,
    instruction: 'Queue a future change',
  })
  assert.equal(state.inputDisabled, false)
  assert.equal(state.sendDisabled, true)
  assert.equal(state.stopVisible, true)
  assert.equal(state.stopDisabled, false)

  const stopped = getWorkspaceComposerState({
    hasPreviewOutput: true,
    sendingFollowUp: true,
    stoppingGeneration: true,
    instruction: 'Keep this draft',
  })
  assert.equal(stopped.inputDisabled, false)
  assert.equal(stopped.sendDisabled, true)
  assert.equal(stopped.stopDisabled, true)
})

test('long user messages are eligible for presentation-only collapse', () => {
  assert.equal(shouldCollapseWorkspaceMessage({ role: 'user', content: 'short request' }), false)
  assert.equal(shouldCollapseWorkspaceMessage({ role: 'assistant', content: 'x'.repeat(500) }), false)
  assert.equal(shouldCollapseWorkspaceMessage({ role: 'user', content: 'x'.repeat(321) }), true)
  assert.equal(shouldCollapseWorkspaceMessage({ role: 'user', content: 'line one\nline two\nline three\nline four' }), true)
})

test('initial submission owns status until the POST settles, then polling resumes for active builds', () => {
  const project = { generationStatus: 'generating' }
  assert.equal(shouldReconcileWorkspaceGeneration(project, true), false)
  assert.equal(shouldReconcileWorkspaceGeneration(project, false), true)
})

test('lost responses and concurrent builds recover saved state without resubmitting', async () => {
  const completed = { generationStatus: 'completed', generatedFiles: [{ path: 'index.html', content: 'ok' }] }
  const active = { generationStatus: 'generating' }
  assert.equal(await recoverInitialGeneration(new TypeError('network'), async () => completed), completed)
  assert.equal(await recoverInitialGeneration({ code: 'GENERATION_IN_PROGRESS' }, async () => active), active)
  assert.equal(await recoverInitialGeneration({ code: 'GENERATION_CANCELLED' }, async () => completed), null)
  assert.equal(await recoverInitialGeneration({}, async () => ({ generationStatus: 'failed' })), null)
  assert.equal(await recoverInitialGeneration({}, async () => { throw new Error('offline') }), null)
})
