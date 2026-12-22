export const WORKSPACE_PROJECT_ID_KEY = 'devpilot-current-project-id'

export function resolveWorkspaceProjectId(searchParams, storage) {
  const queryProjectId = searchParams?.get?.('project')
  return queryProjectId || storage?.getItem?.(WORKSPACE_PROJECT_ID_KEY) || null
}

export function getConversationMessages(response) {
  return Array.isArray(response?.messages) ? response.messages : []
}

export function getWorkspaceSourceFiles(files) {
  if (!Array.isArray(files)) return []
  return files.filter((file) => typeof file?.path === 'string' && file.path.trim() && typeof file?.content === 'string')
}

export function resolveWorkspaceSourceFile(files, selectedPath = '') {
  const sourceFiles = getWorkspaceSourceFiles(files)
  return sourceFiles.find((file) => file.path === selectedPath) || sourceFiles[0] || null
}

export function shouldCollapseWorkspaceMessage(message) {
  if (message?.role !== 'user' || typeof message?.content !== 'string') return false
  const content = message.content.trim()
  return content.length > 320 || content.split(/\r?\n/).length > 3
}

export function classifyFollowUpFailure(error) {
  if (error?.code === 'GENERATION_CANCELLED') return 'cancelled'
  if (error?.code === 'FOLLOW_UP_PERSISTENCE_FAILED') return 'persistence-failed'
  if (typeof error?.code === 'string' && error.code) return 'generation-failed'
  return 'network-unknown'
}

export function getFollowUpStatusMessage(status) {
  switch (status) {
    case 'sending':
      return 'Sending your change request...'
    case 'working':
      return 'Generating and saving changes. The preview will update only after persistence succeeds.'
    case 'stopping':
      return 'Stopping generation. The previous preview and project files will remain available.'
    case 'completed':
      return 'Changes saved. Preview refreshed from the persisted project.'
    case 'cancelled':
      return 'Generation stopped. The previous preview and project files are still available.'
    case 'generation-failed':
      return 'Generation failed. The previous preview and project files are still available.'
    case 'persistence-failed':
      return 'Generation finished, but the changes could not be saved. The previous preview and project files are still available.'
    case 'network-unknown':
      return 'The result could not be confirmed. Refresh the workspace before retrying.'
    default:
      return ''
  }
}

export function getWorkspaceMessageDeliveryStatus(message) {
  if (message?.deliveryStatus === 'sent') return 'Sent'
  if (message?.deliveryStatus === 'failed') return 'Failed'
  if (message?.deliveryStatus === 'sending') return 'Sending'
  if (message?.status === 'pending') return 'Sending'
  if (message?.role === 'user' && message?.status === 'failed') return 'Failed'
  if (message?.role === 'user' && message?.status === 'completed' && !message?.local) return 'Sent'
  return ''
}

export function markConversationMessageDelivered(messages, messageId) {
  if (!Array.isArray(messages)) return []
  return messages.map((message) => message?.id === messageId
    ? { ...message, deliveryStatus: 'sent' }
    : message)
}

function getConversationMessageIdentity(message) {
  const clientMessageId = typeof message?.clientMessageId === 'string' ? message.clientMessageId.trim() : ''
  if (clientMessageId) return `request:${clientMessageId}`
  const id = typeof message?.id === 'string' ? message.id.trim() : typeof message?._id === 'string' ? message._id.trim() : ''
  if (!id) return ''
  return message?.role === 'user' ? `request:${id}` : `message:${id}`
}

function getConversationMessageProgress(message) {
  const delivery = ['sent', 'failed'].includes(message?.deliveryStatus) ? 2 : message?.deliveryStatus === 'sending' ? 1 : 0
  const task = ['completed', 'failed'].includes(message?.status) ? 2 : message?.status === 'pending' ? 1 : 0
  return delivery * 10 + task
}

export function mergeWorkspaceConversationMessages(current, incoming) {
  const currentMessages = Array.isArray(current) ? current : []
  const incomingMessages = Array.isArray(incoming) ? incoming : []
  if (!currentMessages.length) return incomingMessages
  if (!incomingMessages.length) return currentMessages

  const currentByIdentity = new Map()
  currentMessages.forEach((message) => {
    const identity = getConversationMessageIdentity(message)
    if (identity) currentByIdentity.set(identity, message)
  })
  const incomingIdentities = new Set()
  const merged = incomingMessages.map((message) => {
    const identity = getConversationMessageIdentity(message)
    if (!identity) return message
    incomingIdentities.add(identity)
    const currentMessage = currentByIdentity.get(identity)
    return currentMessage && getConversationMessageProgress(currentMessage) > getConversationMessageProgress(message)
      ? currentMessage
      : message
  })

  const currentOnly = currentMessages.filter((message) => {
    const identity = getConversationMessageIdentity(message)
    if (!identity || incomingIdentities.has(identity)) return false
    return message?.local || (message?.role === 'user' && Boolean(message?.clientMessageId))
  })
  return [...merged, ...currentOnly]
}

export function shouldStartInitialGeneration(project, hasAttempted) {
  if (hasAttempted || !project) return false
  return project.generationStatus === 'ready'
}

export function shouldReconcileWorkspaceGeneration(project, initialSubmitting = false) {
  // A GET can beat the initial POST to the server and return the previous attempt.
  return !initialSubmitting && project?.generationStatus === 'generating'
}

export async function recoverInitialGeneration(error, readProject) {
  if (error?.code && error.code !== 'GENERATION_IN_PROGRESS') return null
  try {
    const saved = await readProject()
    if (saved?.generationStatus === 'generating') return saved
    if (saved?.generationStatus === 'completed' && getWorkspaceSourceFiles(saved.generatedFiles).length) return saved
  } catch {
    // Preserve the original generation error and reference if the status read also fails.
  }
  return null
}

export function isStaleFollowUpTerminalSnapshot(project, messages, activeClientMessageId = '') {
  const activeId = typeof activeClientMessageId === 'string' ? activeClientMessageId.trim() : ''
  if (!activeId || project?.generationStatus === 'generating') return false
  return !(Array.isArray(messages) && messages.some((message) => (
    message?.role === 'user' && message?.clientMessageId === activeId
  )))
}

export function getPersistedWorkspaceTaskStatus(project, messages, activeClientMessageId = '') {
  const persistedMessages = Array.isArray(messages) ? messages : []
  const activeId = typeof activeClientMessageId === 'string' ? activeClientMessageId.trim() : ''
  const hasFollowUp = persistedMessages.some((message) => (
    message?.role === 'user'
    && (!activeId || message?.clientMessageId === activeId)
    && (Boolean(message?.clientMessageId) || message?.status === 'pending' || message?.status === 'failed')
  ))
  if (!hasFollowUp) return ''
  if (project?.generationStatus === 'completed') return 'completed'
  if (project?.generationStatus !== 'failed') return ''

  const error = typeof project?.generationError === 'string' ? project.generationError.toLowerCase() : ''
  if (error.includes('cancel')) return 'cancelled'
  if (error.includes('save') || error.includes('persist')) return 'persistence-failed'
  return 'generation-failed'
}

export function hasWorkspacePreviewOutput(project, workspaceState) {
  const hasGeneratedFiles = Array.isArray(project?.generatedFiles) && project.generatedFiles.length > 0
  return hasGeneratedFiles && ['completed', 'preserved', 'generating'].includes(workspaceState)
}

export function getWorkspaceGenerationState(project, isSubmitting = false) {
  const hasGeneratedFiles = Array.isArray(project?.generatedFiles) && project.generatedFiles.length > 0
  if (isSubmitting || project?.generationStatus === 'generating') return 'generating'
  if (project?.generationStatus === 'completed' && hasGeneratedFiles) return 'completed'
  if (project?.generationStatus === 'failed' && hasGeneratedFiles) return 'preserved'
  if (project?.generationStatus === 'failed') return 'failed'
  if (project?.generationStatus === 'ready') return 'ready'
  return 'setup'
}

export function createPendingConversationMessage(content, id = `local-${Date.now()}`) {
  return {
    id,
    role: 'user',
    content,
    status: 'pending',
    deliveryStatus: 'sending',
    local: true,
  }
}

export function createGenerationClientRequestId(prefix = 'generation') {
  const safePrefix = String(prefix || 'generation').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24) || 'generation'
  const randomId = typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
  return `${safePrefix}-${randomId}`.slice(0, 120)
}

export function getWorkspaceComposerState({ hasPreviewOutput = false, sendingFollowUp = false, generationSubmitting = false, stoppingGeneration = false, instruction = '' } = {}) {
  return {
    inputDisabled: !hasPreviewOutput,
    sendDisabled: !hasPreviewOutput || sendingFollowUp || generationSubmitting || !String(instruction || '').trim(),
    stopVisible: sendingFollowUp || generationSubmitting,
    stopDisabled: stoppingGeneration,
  }
}

export function resolveGenerationSummary(project) {
  const requirements = project?.requirements || {}
  const files = Array.isArray(project?.generatedFiles) ? project.generatedFiles : []
  const pages = Array.isArray(requirements.pages) ? requirements.pages.filter(Boolean) : []
  const features = Array.isArray(requirements.features) ? requirements.features.filter(Boolean) : []
  const designPreferences = Array.isArray(requirements.designPreferences)
    ? requirements.designPreferences.filter(Boolean)
    : []
  const sections = files
    .map((file) => typeof file?.path === 'string' ? file.path.match(/(?:components|pages)\/([^/]+)\.(?:jsx?|tsx?)$/i)?.[1] : '')
    .filter(Boolean)
    .slice(0, 8)

  return {
    pages: pages.slice(0, 8),
    features: features.slice(0, 6),
    designDirection: designPreferences.slice(0, 4),
    sections,
    fileCount: files.length,
  }
}

function findDesignPreference(preferences, label) {
  return preferences.find((preference) => typeof preference === 'string' && preference.toLowerCase().startsWith(`${label.toLowerCase()}:`)) || ''
}

export function buildInitialRequestMessage(project) {
  const requirements = project?.requirements || {}
  const pages = Array.isArray(requirements.pages) ? requirements.pages.filter(Boolean).slice(0, 8) : []
  const designPreferences = Array.isArray(requirements.designPreferences) ? requirements.designPreferences.filter(Boolean) : []
  const details = [
    pages.length ? `Pages: ${pages.join(', ')}` : '',
    findDesignPreference(designPreferences, 'Primary Color'),
    findDesignPreference(designPreferences, 'Secondary Color'),
    Array.isArray(requirements.features) && requirements.features.length ? `Features: ${requirements.features.slice(0, 6).join(', ')}` : '',
  ].filter(Boolean)
  const prompt = typeof project?.prompt === 'string' && project.prompt.trim()
    ? project.prompt.trim()
    : 'Create the requested website.'
  return `${prompt}${details.length ? `\n\n${details.join('\n')}` : ''}`.slice(0, 6000)
}

export function buildInitialResponseMessage(project) {
  const summary = resolveGenerationSummary(project)
  const pages = summary.pages.length ? summary.pages.join(', ') : 'the requested pages'
  const direction = summary.designDirection.length ? summary.designDirection.join(', ') : 'the saved design direction'
  const features = summary.features.length ? ` Key functionality includes ${summary.features.join(', ')}.` : ''
  return `I created ${summary.fileCount} saved project files for ${pages}, using ${direction}.${features} The project is ready to review in Preview and refine through this conversation.`
}

export function getWorkspaceConversationMessages(project, messages) {
  const persistedMessages = Array.isArray(messages) ? messages : []
  const prompt = typeof project?.prompt === 'string' ? project.prompt.trim() : ''
  const hasPersistedInitialRequest = Boolean(prompt) && persistedMessages.some((message) => (
    message?.role === 'user' && typeof message.content === 'string' && message.content.trim() === prompt
  ))
  const hasPersistedInitialResponse = hasPersistedInitialRequest && persistedMessages.some((message) => message?.role === 'assistant')
  const initialMessages = []

  if (!hasPersistedInitialRequest) {
    initialMessages.push({
      id: 'workspace-initial-request',
      role: 'user',
      content: buildInitialRequestMessage(project),
      status: 'completed',
      local: true,
    })
  }

  const hasGeneratedOutput = Array.isArray(project?.generatedFiles) && project.generatedFiles.length > 0
  if (hasGeneratedOutput && !hasPersistedInitialResponse) {
    initialMessages.push({
      id: 'workspace-initial-response',
      role: 'assistant',
      content: buildInitialResponseMessage(project),
      status: 'completed',
      local: true,
    })
  }

  return [...initialMessages, ...persistedMessages]
}

export function getWorkspaceActivityLabel({ generationSubmitting = false, sendingFollowUp = false, stoppingGeneration = false } = {}) {
  if (stoppingGeneration) return 'DevPilot is stopping the active generation.'
  if (generationSubmitting) return 'DevPilot is preparing the generated project.'
  if (sendingFollowUp) return 'DevPilot is applying your requested change.'
  return ''
}
