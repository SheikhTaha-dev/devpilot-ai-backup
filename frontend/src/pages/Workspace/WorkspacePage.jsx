import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import GeneratedAppPreview from '../Preview/GeneratedAppPreview'
import BrowserVerificationStatus from '../Preview/BrowserVerificationStatus'
import { cancelProjectGeneration, getProject, getProjectConversation, generateProject, sendProjectFollowUp } from '../../services/projectService'
import { useCurrentUser } from '../../services/authService'
import { getPersonaCapabilities } from '../../utils/personaCapabilities'
import { getPreviewProjectFromResponse } from '../../services/previewProjectState'
import {
  createPendingConversationMessage,
  createGenerationClientRequestId,
  classifyFollowUpFailure,
  getWorkspaceConversationMessages,
  getWorkspaceComposerState,
  getWorkspaceActivityLabel,
  getConversationMessages,
  getFollowUpStatusMessage,
  getWorkspaceMessageDeliveryStatus,
  markConversationMessageDelivered,
  mergeWorkspaceConversationMessages,
  resolveWorkspaceSourceFile,
  getWorkspaceGenerationState,
  getWorkspaceSourceFiles,
  getPersistedWorkspaceTaskStatus,
  hasWorkspacePreviewOutput,
  isStaleFollowUpTerminalSnapshot,
  resolveWorkspaceProjectId,
  shouldCollapseWorkspaceMessage,
  shouldReconcileWorkspaceGeneration,
  recoverInitialGeneration,
  shouldStartInitialGeneration,
  WORKSPACE_PROJECT_ID_KEY,
} from './workspaceState'
import styles from './WorkspacePage.module.css'

const PROJECT_ID_KEY = WORKSPACE_PROJECT_ID_KEY
const WORKSPACE_STATUS_POLL_INTERVAL_MS = 1500

function getProjectFromResponse(data) {
  return getPreviewProjectFromResponse(data)
}

function getProjectId(project) {
  return project?._id || project?.id || ''
}

function getMessageRole(message) {
  return message?.role === 'user' ? 'You' : 'DevPilot'
}

function isInitialGenerationRequestId(value) {
  return typeof value === 'string' && value.startsWith('initial-')
}

export default function WorkspacePage({ isSidebarOpen = false, onSidebarToggle }) {
  const user = useCurrentUser()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [loadState, setLoadState] = useState('loading')
  const [project, setProject] = useState(null)
  const [conversation, setConversation] = useState([])
  const [conversationError, setConversationError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [generationError, setGenerationError] = useState('')
  const [followUpError, setFollowUpError] = useState('')
  const [followUpStatus, setFollowUpStatus] = useState('')
  const [followUp, setFollowUp] = useState('')
  const [sendingFollowUp, setSendingFollowUp] = useState(false)
  const [completedActivity, setCompletedActivity] = useState('')
  const [batchProgress, setBatchProgress] = useState('')
  const [generationSubmitting, setGenerationSubmitting] = useState(false)
  const [stoppingGeneration, setStoppingGeneration] = useState(false)
  const [activeWorkspaceView, setActiveWorkspaceView] = useState('preview')
  const [mobilePane, setMobilePane] = useState('preview')
  const [selectedFilePath, setSelectedFilePath] = useState('')
  const [currentRoute, setCurrentRoute] = useState({ pathname: '/', search: '', hash: '' })
  const composerInputRef = useRef(null)
  const generationAttemptedRef = useRef(false)
  const projectIdRef = useRef('')
  const activeGenerationClientIdRef = useRef('')
  const activeFollowUpClientIdRef = useRef('')
  const reconciliationSequenceRef = useRef(0)
  const reconciliationInFlightRef = useRef(false)
  const reconciliationTimerRef = useRef(null)

  const reconcileWorkspaceStatus = useCallback(async (projectId, sequence) => {
    if (reconciliationInFlightRef.current) return { active: true, skipped: true }
    reconciliationInFlightRef.current = true
    try {
      const [projectResult, conversationResult] = await Promise.allSettled([
        getProject(projectId),
        getProjectConversation(projectId),
      ])
      if (sequence !== reconciliationSequenceRef.current) return null
      if (projectResult.status !== 'fulfilled') return { active: true, failed: true }

      const savedProject = getProjectFromResponse(projectResult.value)
      if (!savedProject) return { active: true, failed: true }
      const savedConversation = conversationResult.status === 'fulfilled'
        ? getConversationMessages(conversationResult.value)
        : null
      const activeFollowUpClientId = activeFollowUpClientIdRef.current
      if (isStaleFollowUpTerminalSnapshot(savedProject, savedConversation, activeFollowUpClientId)) {
        return { active: true, stale: true }
      }

      setProject((current) => {
        if (!current || getProjectId(current) !== projectId) return current
        return savedProject
      })
      if (savedConversation) {
        setConversation((current) => mergeWorkspaceConversationMessages(current, savedConversation))
        setConversationError('')
      }

      const taskStatus = getPersistedWorkspaceTaskStatus(savedProject, savedConversation, activeFollowUpClientId)
      if (taskStatus) {
        setFollowUpStatus(taskStatus)
        if (taskStatus === 'completed') setCompletedActivity('Change completed and saved to the project.')
      }
      if (savedProject.generationStatus === 'generating') {
        const persistedClientRequestId = savedProject.generationClientRequestId || activeGenerationClientIdRef.current
        activeGenerationClientIdRef.current = persistedClientRequestId
        if (!activeFollowUpClientIdRef.current && !isInitialGenerationRequestId(persistedClientRequestId)) {
          activeFollowUpClientIdRef.current = persistedClientRequestId
        }
      }
      return { active: savedProject.generationStatus === 'generating' }
    } finally {
      reconciliationInFlightRef.current = false
    }
  }, [])

  const loadWorkspace = useCallback(async () => {
    reconciliationSequenceRef.current += 1
    if (reconciliationTimerRef.current) {
      window.clearTimeout(reconciliationTimerRef.current)
      reconciliationTimerRef.current = null
    }
    const projectId = resolveWorkspaceProjectId(searchParams, sessionStorage)
    if (!projectId) {
      setLoadState('missing')
      setLoadError('No active project was found. Open a saved project or start from a new prompt.')
      return
    }

    if (projectIdRef.current && projectIdRef.current !== projectId) generationAttemptedRef.current = false
    projectIdRef.current = projectId
    sessionStorage.setItem(PROJECT_ID_KEY, projectId)
    setLoadState('loading')
    setLoadError('')
    setConversation([])
    setConversationError('')

    const [projectResult, conversationResult] = await Promise.allSettled([
      getProject(projectId),
      getProjectConversation(projectId),
    ])

    if (projectResult.status === 'rejected') {
      setProject(null)
      setLoadState('error')
      setLoadError(projectResult.reason?.message || 'The saved project could not be loaded.')
      return
    }

    const loadedProject = getProjectFromResponse(projectResult.value)
    if (!loadedProject) {
      setProject(null)
      setLoadState('error')
      setLoadError('The saved project could not be loaded.')
      return
    }

    setProject(loadedProject)
    activeGenerationClientIdRef.current = loadedProject.generationStatus === 'generating'
      ? (loadedProject.generationClientRequestId || '')
      : ''
    setLoadState('success')
    const loadedConversation = conversationResult.status === 'fulfilled'
      ? getConversationMessages(conversationResult.value)
      : []
    const persistedFollowUpMessageId = loadedConversation.find((message) => (
      message?.role === 'user' && message?.clientMessageId === loadedProject.generationClientRequestId
    ))?.clientMessageId || ''
    const loadedClientRequestId = loadedProject.generationClientRequestId || ''
    activeFollowUpClientIdRef.current = loadedProject.generationStatus === 'generating'
      ? (persistedFollowUpMessageId || (!isInitialGenerationRequestId(loadedClientRequestId)
        ? loadedClientRequestId
        : ''))
      : ''
    if (conversationResult.status === 'fulfilled') setConversation(loadedConversation)
    else setConversationError('Conversation history could not be restored. Refresh this workspace to try again.')
    if (loadedProject.generationStatus !== 'ready') generationAttemptedRef.current = true
  }, [searchParams])

  useEffect(() => {
    loadWorkspace().catch((error) => {
      setLoadState('error')
      setLoadError(error?.message || 'The workspace could not be loaded.')
    })
  }, [loadWorkspace])

  const workspaceProjectId = getProjectId(project)
  const workspaceGenerationStatus = project?.generationStatus || ''

  useEffect(() => {
    if (!shouldReconcileWorkspaceGeneration({ generationStatus: workspaceGenerationStatus }, generationSubmitting)) return undefined
    const projectId = workspaceProjectId
    if (!projectId) return undefined

    const sequence = reconciliationSequenceRef.current + 1
    reconciliationSequenceRef.current = sequence
    let disposed = false

    const poll = async () => {
      if (disposed || sequence !== reconciliationSequenceRef.current) return
      const result = await reconcileWorkspaceStatus(projectId, sequence)
      if (disposed || sequence !== reconciliationSequenceRef.current) return
      if (result?.active !== false) {
        reconciliationTimerRef.current = window.setTimeout(poll, WORKSPACE_STATUS_POLL_INTERVAL_MS)
      }
    }

    void poll()
    return () => {
      disposed = true
      if (reconciliationTimerRef.current) {
        window.clearTimeout(reconciliationTimerRef.current)
        reconciliationTimerRef.current = null
      }
      if (reconciliationSequenceRef.current === sequence) reconciliationSequenceRef.current += 1
    }
  }, [workspaceGenerationStatus, workspaceProjectId, reconcileWorkspaceStatus, generationSubmitting])

  useEffect(() => {
    const input = composerInputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 132)}px`
  }, [followUp])

  const startGeneration = useCallback(async () => {
    const projectId = projectIdRef.current || getProjectId(project)
    if (!projectId || generationSubmitting || generationAttemptedRef.current) return
    generationAttemptedRef.current = true
    const clientRequestId = createGenerationClientRequestId('initial')
    activeGenerationClientIdRef.current = clientRequestId
    activeFollowUpClientIdRef.current = ''
    setBatchProgress('')
    setGenerationSubmitting(true)
    setGenerationError('')
    setProject((current) => current ? { ...current, generationStatus: 'generating', generationError: '' } : current)

    try {
      const result = await generateProject(projectId, clientRequestId, (done, total) => {
        if (activeGenerationClientIdRef.current !== clientRequestId) return
        setBatchProgress(done === total
          ? 'All file batches saved. Checking the complete project.'
          : `Saved ${done} of ${total} file batches. Keep this tab open to continue.`)
      })
      if (projectIdRef.current !== projectId) return
      const generatedProject = getProjectFromResponse(result)
      if (!generatedProject) throw new Error('Generation completed, but the saved project result was missing.')
      setProject(generatedProject)
    } catch (error) {
      const saved = await recoverInitialGeneration(error, async () => getProjectFromResponse(await getProject(projectId)))
      if (projectIdRef.current !== projectId) return
      if (saved) {
        setProject(saved)
        return
      }
      setGenerationError(error?.requestId ? `${error.message} (Reference: ${error.requestId})` : (error?.message || 'Generation failed.'))
      setProject((current) => current ? { ...current, generationStatus: 'failed' } : current)
    } finally {
      if (activeGenerationClientIdRef.current === clientRequestId) activeGenerationClientIdRef.current = ''
      setGenerationSubmitting(false)
      setStoppingGeneration(false)
    }
  }, [generationSubmitting, project])

  useEffect(() => {
    if (shouldStartInitialGeneration(project, generationAttemptedRef.current)) {
      startGeneration()
    }
  }, [project, startGeneration])

  function retryGeneration() {
    if (!project || generationSubmitting) return
    generationAttemptedRef.current = false
    setGenerationError('')
    setProject((current) => current ? { ...current, generationStatus: 'ready' } : current)
  }

  const sendFollowUpInstruction = useCallback(async (rawInstruction) => {
    const instruction = typeof rawInstruction === 'string' ? rawInstruction.trim() : ''
    const projectId = projectIdRef.current || getProjectId(project)
    const canEditProject = ['completed', 'failed'].includes(project?.generationStatus)
      && Array.isArray(project?.generatedFiles)
      && project.generatedFiles.length > 0
    if (!instruction || !projectId || sendingFollowUp || generationSubmitting || !canEditProject) return

    const pendingMessage = createPendingConversationMessage(instruction)
    activeGenerationClientIdRef.current = pendingMessage.id
    activeFollowUpClientIdRef.current = pendingMessage.id
    setConversation((current) => [...current, pendingMessage])
    setFollowUp('')
    setProject((current) => current ? { ...current, generationStatus: 'generating', generationError: '' } : current)
    setSendingFollowUp(true)
    setCompletedActivity('')
    setFollowUpError('')
    setFollowUpStatus('sending')

    let deliveryMonitorStopped = false
    const monitorFollowUpDelivery = async () => {
      const monitorDeadline = Date.now() + 15000
      let delayMs = 160
      while (!deliveryMonitorStopped && Date.now() < monitorDeadline) {
        try {
          const response = await getProjectConversation(projectId)
          const messages = Array.isArray(response?.messages) ? response.messages : []
          const persistedMessage = [...messages].reverse().find((message) => (
            message?.role === 'user'
            && message?.clientMessageId === pendingMessage.id
            && message?.deliveryStatus === 'sent'
          ))
          if (persistedMessage && !deliveryMonitorStopped) {
            setConversation((current) => markConversationMessageDelivered(current, pendingMessage.id))
            setFollowUpStatus((current) => current === 'sending' ? 'working' : current)
            return
          }
        } catch { /* The final follow-up response remains the fallback acknowledgement. */ }
        await new Promise((resolve) => window.setTimeout(resolve, delayMs))
        delayMs = Math.min(750, Math.round(delayMs * 1.5))
      }
    }
    void monitorFollowUpDelivery()

    try {
      const result = await sendProjectFollowUp(projectId, instruction, pendingMessage.id)
      deliveryMonitorStopped = true
      if (result?.deliveryStatus === 'sent') {
        setConversation((current) => markConversationMessageDelivered(current, pendingMessage.id))
      }
      const updatedProject = getProjectFromResponse(result)
      if (!updatedProject) throw new Error('The AI change completed without a saved project result.')
      setProject(updatedProject)
      if (Array.isArray(updatedProject.conversation)) {
        setConversation((current) => mergeWorkspaceConversationMessages(current, updatedProject.conversation))
      } else {
        const assistantMessage = result?.message && typeof result.message === 'object'
          ? result.message
          : typeof result?.message === 'string'
            ? { role: 'assistant', content: result.message, status: 'completed' }
            : null
        setConversation((current) => [
          ...current.map((message) => message.id === pendingMessage.id
            ? { ...message, status: 'completed', deliveryStatus: 'sent' }
            : message),
          ...(assistantMessage ? [assistantMessage] : []),
        ])
      }
      setCompletedActivity('Change completed and saved to the project.')
      setFollowUpStatus('completed')
    } catch (error) {
      deliveryMonitorStopped = true
      setFollowUpError(error?.message || 'The AI change could not be applied.')
      setFollowUpStatus(classifyFollowUpFailure(error))
      setConversation((current) => current.map((message) => message.id === pendingMessage.id
        ? (() => {
          const deliveryConfirmed = error?.deliveryStatus === 'sent' || message.deliveryStatus === 'sent'
          return {
            ...message,
            status: 'failed',
            deliveryStatus: deliveryConfirmed ? 'sent' : 'failed',
            error: error?.message || 'The AI change failed.',
          }
        })()
        : message))
      try {
        const [reconciledProject, reconciledConversation] = await Promise.allSettled([
          getProject(projectId),
          getProjectConversation(projectId),
        ])
        if (reconciledProject.status === 'fulfilled') {
          const savedProject = getProjectFromResponse(reconciledProject.value)
          if (savedProject) setProject(savedProject)
        }
        if (reconciledConversation.status === 'fulfilled' && Array.isArray(reconciledConversation.value?.messages)) {
          setConversation((current) => mergeWorkspaceConversationMessages(current, reconciledConversation.value.messages))
        }
      } catch { /* Keep the failed local message when reconciliation is unavailable. */ }
    } finally {
      deliveryMonitorStopped = true
      if (activeGenerationClientIdRef.current === pendingMessage.id) activeGenerationClientIdRef.current = ''
      if (activeFollowUpClientIdRef.current === pendingMessage.id) activeFollowUpClientIdRef.current = ''
      setSendingFollowUp(false)
      setStoppingGeneration(false)
    }
  }, [generationSubmitting, project, sendingFollowUp])

  const stopGeneration = useCallback(async () => {
    const projectId = projectIdRef.current || getProjectId(project)
    const clientRequestId = activeGenerationClientIdRef.current
    const isActive = sendingFollowUp || generationSubmitting || project?.generationStatus === 'generating'
    if (!projectId || !clientRequestId || !isActive || stoppingGeneration) return

    setStoppingGeneration(true)
    setGenerationError('')
    if (sendingFollowUp || project?.generationStatus === 'generating') setFollowUpStatus('stopping')
    try {
      await cancelProjectGeneration(projectId, clientRequestId)
    } catch (error) {
      setStoppingGeneration(false)
      if (sendingFollowUp) {
        setFollowUpStatus('working')
        setFollowUpError(error?.message || 'The active generation could not be stopped.')
      } else {
        setGenerationError(error?.message || 'The active generation could not be stopped.')
      }
    }
  }, [generationSubmitting, project, sendingFollowUp, stoppingGeneration])

  function submitFollowUp(event) {
    event.preventDefault()
    sendFollowUpInstruction(followUp)
  }

  function handleComposerKeyDown(event) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent?.isComposing) return
    event.preventDefault()
    sendFollowUpInstruction(followUp)
  }

  function retryFollowUp(message) {
    sendFollowUpInstruction(message?.content)
  }

  const capabilities = getPersonaCapabilities(user?.userType)
  const workspaceState = getWorkspaceGenerationState(project, generationSubmitting)
  const projectId = workspaceProjectId
  const hasPreviewOutput = hasWorkspacePreviewOutput(project, workspaceState)
  const visibleGenerationError = generationError || (project?.generationStatus === 'failed' ? project.generationError : '')
  const sourceFiles = useMemo(() => getWorkspaceSourceFiles(project?.generatedFiles), [project?.generatedFiles])
  const selectedFile = resolveWorkspaceSourceFile(sourceFiles, selectedFilePath)
  const displayMessages = useMemo(() => getWorkspaceConversationMessages(project, conversation), [project, conversation])
  const persistedGenerationActive = shouldReconcileWorkspaceGeneration(project)
  const activityLabel = (generationSubmitting && !stoppingGeneration && batchProgress) || getWorkspaceActivityLabel({ generationSubmitting: generationSubmitting || (persistedGenerationActive && !sendingFollowUp), sendingFollowUp, stoppingGeneration })
  const composerState = getWorkspaceComposerState({ hasPreviewOutput, sendingFollowUp, generationSubmitting: generationSubmitting || persistedGenerationActive, stoppingGeneration, instruction: followUp })

  if (loadState === 'loading') return <WorkspaceShell><WorkspaceLoading /></WorkspaceShell>
  if (loadState !== 'success' || !project) {
    return (
      <WorkspaceShell>
        <WorkspaceState
          kicker={loadState === 'missing' ? 'Workspace' : 'Project unavailable'}
          title={loadError || 'This project could not be opened'}
          copy="Your saved projects remain unchanged. Return to the project list and open a project with a valid saved ID."
          action={<Link className={styles.action} to="/dashboard/projects">My Projects</Link>}
        />
      </WorkspaceShell>
    )
  }

  return (
    <main className={styles.page} aria-label="AI project workspace">
      <div className={styles.shell}>
        <WorkspaceToolbar
          project={project}
          activeView={activeWorkspaceView}
          onViewChange={setActiveWorkspaceView}
          mobilePane={mobilePane}
          onMobilePaneChange={setMobilePane}
          isSidebarOpen={isSidebarOpen}
          onSidebarToggle={onSidebarToggle}
          canEdit={capabilities.canUseVisualEditor || capabilities.canEditSource}
          onEdit={() => navigate(`/edit?project=${encodeURIComponent(projectId)}`)}
        />
        <div className={styles.body}>
          <section className={`${styles.chatPane} ${mobilePane === 'preview' ? styles.mobilePaneHidden : ''}`} aria-label="AI project chat">
            <Conversation messages={displayMessages} error={conversationError} user={user} activityLabel={activityLabel} completedActivity={completedActivity} onRetryMessage={retryFollowUp} />
            <form className={styles.composer} onSubmit={submitFollowUp}>
              {followUpError && <p className={styles.errorText} role="alert">{followUpError}</p>}
              {followUpStatus && <p className={followUpStatus.endsWith('failed') || followUpStatus === 'network-unknown' ? styles.errorText : styles.composerNote} role="status">{getFollowUpStatusMessage(followUpStatus)}</p>}
              <div className={styles.composerRow}>
                <textarea
                  className={styles.composerInput}
                  value={followUp}
                  onChange={(event) => setFollowUp(event.target.value)}
                  onKeyDown={handleComposerKeyDown}
                  ref={composerInputRef}
                  placeholder={hasPreviewOutput ? 'Ask DevPilot to refine the website...' : 'Chat will be available after generation.'}
                  aria-label="Describe a change for DevPilot"
                  disabled={composerState.inputDisabled}
                  rows={2}
                />
                <button className={styles.sendButton} type="submit" disabled={composerState.sendDisabled}>
                  {sendingFollowUp ? 'Working' : <><span>Send</span><span aria-hidden="true">↗</span></>}
                </button>
                {composerState.stopVisible && (
                  <button className={styles.sendButton} type="button" onClick={stopGeneration} disabled={composerState.stopDisabled}>
                    {stoppingGeneration ? 'Stopping…' : 'Stop'}
                  </button>
                )}
              </div>
              <p className={styles.composerNote}>{hasPreviewOutput ? 'Changes are applied through the existing project follow-up workflow.' : 'Generation status updates here before the chat opens.'}</p>
            </form>
          </section>
          <section className={`${styles.previewPane} ${mobilePane === 'chat' ? styles.mobilePaneHidden : ''}`} aria-label="Generated website preview">
            <div className={styles.previewHeader}>
              <div className={styles.previewHeaderTitle}>
                <p className={styles.previewLabel}>{activeWorkspaceView === 'preview' ? 'Live preview' : 'Project source'}</p>
                {activeWorkspaceView === 'code' && (
                  <label className={styles.fileSelectLabel}>
                    <span>File</span>
                    <select
                      className={styles.fileSelect}
                      value={selectedFile?.path || ''}
                      onChange={(event) => setSelectedFilePath(event.target.value)}
                      disabled={!sourceFiles.length}
                      aria-label="Select source file"
                    >
                      {!sourceFiles.length && <option value="">No source files</option>}
                      {sourceFiles.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
                    </select>
                  </label>
                )}
              </div>
              {visibleGenerationError && <p className={styles.errorText} role="alert">{visibleGenerationError}</p>}
            </div>
            <BrowserVerificationStatus project={project} />
            <div className={styles.previewStage}>
              {hasPreviewOutput
                ? <div className={styles.previewFrame}><GeneratedAppPreview files={project.generatedFiles} selectedFile={selectedFile} mode={activeWorkspaceView} initialRoute={currentRoute} onNavigation={setCurrentRoute} /></div>
                : <GenerationState state={workspaceState} onRetry={retryGeneration} />}
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}

function WorkspaceShell({ children }) {
  return <main className={styles.page} aria-label="AI project workspace">{children}</main>
}

function WorkspaceLoading() {
  return <WorkspaceState kicker="Workspace" title="Restoring your project" copy="Loading the saved brief, conversation, and preview state." />
}

function WorkspaceState({ kicker, title, copy, action }) {
  return (
    <section className={styles.shell}>
      <div className={styles.generationState} role="status">
        <div className={styles.generationStateInner}>
          <p className={styles.stateKicker}>{kicker}</p>
          <h1 className={styles.stateTitle}>{title}</h1>
          <p className={styles.stateCopy}>{copy}</p>
          {action && <div className={styles.toolbarActions}>{action}</div>}
        </div>
      </div>
    </section>
  )
}

function WorkspaceToolbar({ project, activeView, onViewChange, mobilePane, onMobilePaneChange, isSidebarOpen, onSidebarToggle, canEdit, onEdit }) {
  const projectId = getProjectId(project)
  const exportUrl = `/projects/${encodeURIComponent(projectId)}/export`

  return (
    <header className={styles.toolbar}>
      <div className={styles.identity}>
        <p className={styles.eyebrow}>AI website workspace</p>
        <h1 className={styles.title}>{project?.projectName || 'Untitled project'}</h1>
      </div>
      <div className={styles.toolbarActions}>
        <div className={styles.toolbarTabs} aria-label="Workspace views">
          <button
            className={styles.sidebarToggle}
            type="button"
            aria-label={isSidebarOpen ? 'Hide dashboard navigation' : 'Show dashboard navigation'}
            aria-expanded={isSidebarOpen}
            aria-controls="dashboard-navigation"
            onClick={onSidebarToggle}
          >
            <span aria-hidden="true">☰</span>
            <span>Menu</span>
          </button>
          <button className={`${styles.tab} ${activeView === 'preview' ? styles.activeTab : ''}`} type="button" aria-pressed={activeView === 'preview'} onClick={() => onViewChange('preview')}>Preview</button>
          <button className={`${styles.tab} ${activeView === 'code' ? styles.activeTab : ''}`} type="button" aria-pressed={activeView === 'code'} onClick={() => onViewChange('code')}>Code</button>
          {canEdit
            ? <button className={`${styles.action} ${styles.primaryAction}`} type="button" onClick={onEdit}>Edit</button>
            : <button className={styles.disabledAction} type="button" disabled title="Editing is not enabled for this persona">Edit</button>}
          <Link className={styles.action} to={exportUrl}>Export</Link>
        </div>
        <div className={styles.mobilePaneToggle} aria-label="Mobile workspace panel">
          <button className={mobilePane === 'chat' ? styles.mobilePaneActive : ''} type="button" aria-pressed={mobilePane === 'chat'} onClick={() => onMobilePaneChange('chat')}>Chat</button>
          <button className={mobilePane === 'preview' ? styles.mobilePaneActive : ''} type="button" aria-pressed={mobilePane === 'preview'} onClick={() => onMobilePaneChange('preview')}>Preview</button>
        </div>
      </div>
    </header>
  )
}

function MessageAvatar({ role, user }) {
  if (role === 'user' && typeof user?.avatar === 'string' && user.avatar.trim()) {
    return <img className={styles.avatarImage} src={user.avatar} alt="Your profile" />
  }
  return (
    <span className={`${styles.avatar} ${role === 'user' ? styles.userAvatar : styles.aiAvatar}`} aria-label={role === 'user' ? 'You' : 'DevPilot'}>
      {role === 'user' ? <UserAvatarIcon /> : <DevPilotMark />}
    </span>
  )
}

function UserAvatarIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5.5 20c.8-3.1 3-4.8 6.5-4.8s5.7 1.7 6.5 4.8" strokeLinecap="round" />
    </svg>
  )
}

function DevPilotMark() {
  return (
    <svg viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <rect x="4" y="10" width="22" height="22" rx="7" fill="currentColor" />
      <rect x="20" y="2" width="14" height="14" rx="5" fill="currentColor" />
    </svg>
  )
}

function ActivityMessage({ label, completedLabel = '' }) {
  const [isExpanded, setIsExpanded] = useState(false)

  if (completedLabel) {
    return (
      <li className={styles.activityRow}>
        <span className={`${styles.avatar} ${styles.aiAvatar}`} aria-hidden="true"><DevPilotMark /></span>
        <div className={styles.activityMessage}>
          <button className={styles.activitySummary} type="button" aria-expanded={isExpanded} onClick={() => setIsExpanded((current) => !current)}>
            <span>Completed update</span>
            <span>{isExpanded ? 'Hide' : 'View'}</span>
          </button>
          {isExpanded && <p>{completedLabel}</p>}
        </div>
      </li>
    )
  }

  return (
    <li className={styles.activityRow} aria-live="polite">
      <span className={`${styles.avatar} ${styles.aiAvatar}`} aria-hidden="true"><DevPilotMark /></span>
      <div className={styles.activityMessage}>
        <div className={styles.activityHeader}><span>DevPilot is working</span><span className={styles.activityIndicator} aria-hidden="true" /></div>
        <p>{label}</p>
        <span className={styles.activityNote}>You can review the files once validation finishes.</span>
      </div>
    </li>
  )
}

function Conversation({ messages, error = '', user, activityLabel = '', completedActivity = '', onRetryMessage }) {
  const conversationRef = useRef(null)
  const bottomRef = useRef(null)
  const nearBottomRef = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const [expandedMessageIds, setExpandedMessageIds] = useState(() => new Set())

  useEffect(() => {
    const element = conversationRef.current
    if (!element) return
    if (nearBottomRef.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [messages.length, activityLabel])

  function handleScroll() {
    const element = conversationRef.current
    if (!element) return
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 72
    nearBottomRef.current = nearBottom
    setShowJump(!nearBottom)
  }

  function jumpToLatest() {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    nearBottomRef.current = true
    setShowJump(false)
  }

  return (
    <div className={styles.conversation} ref={conversationRef} onScroll={handleScroll} aria-live="polite">
      {error && <p className={styles.errorText} role="alert">{error}</p>}
      {!messages.length && !activityLabel && <div className={styles.emptyConversation}>Your saved AI conversation will appear here. Ask for a focused visual or functional change after the preview is ready.</div>}
      <ol className={styles.messageList}>
        {messages.map((message, index) => {
          const status = getWorkspaceMessageDeliveryStatus(message)
          const isUser = message?.role === 'user'
          const isFailed = message?.status === 'failed'
          const messageId = message?.id || message?._id || `${message?.role}-${index}`
          const isCollapsible = shouldCollapseWorkspaceMessage(message)
          const isExpanded = expandedMessageIds.has(messageId)
          return (
            <li className={`${styles.messageRow} ${isUser ? styles.messageUserRow : ''}`} key={messageId}>
              <MessageAvatar role={message?.role} user={user} />
              <article className={`${styles.message} ${isUser ? styles.messageUser : ''} ${isFailed ? styles.messageFailed : ''}`}>
                <div className={styles.messageHeader}><span>{getMessageRole(message)}</span>{status && <span className={styles.messageStatus}>{status}</span>}</div>
                <p className={`${styles.messageContent} ${isCollapsible && !isExpanded ? styles.messageContentCollapsed : ''}`}>{message?.content || ''}</p>
                {isCollapsible && (
                  <button
                    className={styles.messageExpandButton}
                    type="button"
                    onClick={() => setExpandedMessageIds((current) => {
                      const next = new Set(current)
                      if (next.has(messageId)) next.delete(messageId)
                      else next.add(messageId)
                      return next
                    })}
                  >
                    {isExpanded ? 'See less' : 'See more'}
                  </button>
                )}
                {isFailed && (
                  <div className={styles.failedMessageFooter}>
                    <p className={styles.failedMessageError}><span className={styles.errorIcon} aria-hidden="true">!</span>{message.error || 'This request could not be applied.'}</p>
                    <button className={styles.retryMessageButton} type="button" onClick={() => onRetryMessage?.(message)}>Retry</button>
                  </div>
                )}
              </article>
            </li>
          )
        })}
        {(activityLabel || completedActivity) && <ActivityMessage label={activityLabel} completedLabel={completedActivity} />}
      </ol>
      <div ref={bottomRef} />
      {showJump && <button className={styles.jumpLatest} type="button" onClick={jumpToLatest}>Jump to latest</button>}
    </div>
  )
}

function GenerationState({ state, onRetry }) {
  const content = state === 'generating'
    ? ['Generation in progress', 'DevPilot is building the project and checking the saved output.']
    : state === 'failed'
      ? ['Generation needs another try', 'The saved project is still available. Retry the existing generation operation when you are ready.']
      : ['Preparing your website', 'The workspace is ready to begin the saved generation request.']

  return (
    <div className={styles.previewFrame}>
      <div className={styles.generationState} role="status" aria-live="polite" aria-busy={state === 'generating'}>
        <div className={styles.generationStateInner}>
          <p className={styles.stateKicker}>Stage status</p>
          <h2 className={styles.stateTitle}>{content[0]}</h2>
          <p className={styles.stateCopy}>{content[1]}</p>
          {state === 'failed' && <button className={styles.retryButton} type="button" onClick={onRetry}>Retry generation</button>}
        </div>
      </div>
    </div>
  )
}
