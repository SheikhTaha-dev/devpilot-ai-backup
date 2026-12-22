const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");

const Project = require("../models/Project");
const User = require("../models/User");
const Asset = require("../models/Asset");
const { normalizeAssetSelections } = require("../services/projectAssetSelections");
const { getGenerationFailureResponse } = require("../services/generationFailureResponse");
const { buildGenerationDiagnostic } = require("../services/generationDiagnostics");
const {
  createGenerationRunCollector,
  persistGenerationRunStart,
  persistGenerationRunTerminal,
  listGenerationRuns,
} = require("../services/generationRunService");
const {
  hashGeneratedFiles,
  schedulePostGenerationVerification: schedulePostGenerationVerificationImpl,
} = require("../services/previewVerificationService");
const schedulePostGenerationVerification = typeof schedulePostGenerationVerificationImpl === "function"
  ? schedulePostGenerationVerificationImpl
  : () => ({ scheduled: false });
const { validateGeneratedPath } = require("../generation/validators/pathValidator");
const { buildProjectGenerationContext } = require("../generation/context/projectGenerationContext");
const { normalizePersistedDesignArtifact } = require("../generation/contracts/persistedDesignArtifact");
const {
  generateProject,
  ProjectGenerationError,
  getGenerationBudgetMs,
  runGenerationPhase,
  logGenerationDiagnostic: logGenerationDiagnosticImpl,
} = require("../services/projectGenerationService");
const logGenerationDiagnostic = typeof logGenerationDiagnosticImpl === "function" ? logGenerationDiagnosticImpl : () => {};
const { validateLayoutIslands } = require("../generation/schemas/layoutIdentitySchema");
const { validateLayoutIslandsAgainstFiles } = require("../generation/validators/layoutIdentityValidator");
const { validateProjectRequirements } = require("../generation/validators/projectRequirementsValidator");
const { authorizeCompletion } = require("../generation/contracts/completionAuthorization");
const { transformLayoutMove } = require("../generation/transformers/layoutIslandTransformer");
const { checkFrontendBuildability } = require("../services/frontendBuildabilityService");

const VISUAL_EDITOR_USER_TYPES = new Set(["designer", "technical"]);
const activeGenerationControllers = new Map();

function generationControllerKey(projectId, clientRequestId) {
  return `${projectId}:${clientRequestId}`;
}

function validClientRequestId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(value) ? value : "";
}

const FOLLOW_UP_RESPONSE_GUIDANCE = Object.freeze({
  "non-technical": "I kept the explanation in plain language and focused on how to use the changed project.",
  designer: "I focused the explanation on the visible design, layout, typography, spacing, responsive behavior, and interaction outcomes.",
  technical: "I included the relevant implementation and file-level details while keeping the explanation concise.",
});

const requestVerificationResponse = (verification) => {
  const status = ["verified", "failed", "inconclusive", "not_applicable"].includes(verification?.status)
    ? verification.status
    : "inconclusive";
  return {
    status,
    level: ["full", "partial", "none"].includes(verification?.verificationLevel) ? verification.verificationLevel : "none",
    category: typeof verification?.requestCategory === "string" ? verification.requestCategory : null,
    findingCodes: [...new Set((verification?.findings || []).map((finding) => finding?.code)
      .filter((code) => typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)))].slice(0, 12),
  };
};

const followUpCompletionSummary = (verification, generatedFileCount) => {
  const summary = requestVerificationResponse(verification);
  if (summary.status === "verified" && summary.level === "full") {
    return `Applied your requested changes and verified the supported request outcome from the generated source (${generatedFileCount} generated files).`;
  }
  if (summary.status === "verified") {
    return `Applied your requested changes and partially verified the supported request outcome from the generated source (${generatedFileCount} generated files).`;
  }
  return `Applied your requested changes and validated the updated project structure (${generatedFileCount} generated files). The requested outcome could not be fully verified automatically.`;
};

const canUseVisualEditor = (userType) => VISUAL_EDITOR_USER_TYPES.has(userType);
const canEditGeneratedFiles = (userType) => userType === "technical";

const assertPersistenceDeadline = (deadlineAt, generationId, phase) => {
  if (Number.isFinite(deadlineAt) && deadlineAt <= Date.now()) {
    throw new ProjectGenerationError("Generation exceeded its execution time budget before persistence began. Please retry generation.", "GENERATION_BUDGET_EXHAUSTED", {
      generationId,
      stage: "persistence",
      phase,
      providerErrorCategory: "execution_budget_exhausted",
    });
  }
};

const logControllerGenerationDiagnostic = ({
  generationId,
  projectId,
  phase,
  event,
  strategy,
  durationMs = null,
  remainingBudgetMs = null,
  configuredBudgetMs = null,
  generationStartedAt = null,
  hardDeadlineAt = null,
  outcome = null,
  errorCode = null,
  issueCodes = null,
  affectedFiles = null,
  diagnosticSink = null,
}) => {
  try {
    const diagnostic = {
      runId: generationId,
      generationId,
      projectId,
      phase,
      event,
      scope: "controller",
      strategy,
      durationMs,
      remainingBudgetMs,
      configuredBudgetMs,
      generationStartedAt,
      hardDeadlineAt,
      providerCallCount: null,
      issueCodes,
      affectedFiles,
      errorCode,
      outcome,
    };
    logGenerationDiagnostic(diagnostic);
    diagnosticSink?.record?.({ ...diagnostic, kind: "controller" });
  } catch {
    // Diagnostics must never affect request handling or persistence.
  }
};

const persistGenerationRunTerminalBestEffort = (details) => {
  try {
    return Promise.resolve(persistGenerationRunTerminal(details)).catch(() => {
      console.error("Generation run diagnostic persistence failed:", JSON.stringify({
        generationId: details?.generationId,
        phase: "terminal",
        errorCategory: "persistence_failure",
      }));
      return false;
    });
  } catch {
    console.error("Generation run diagnostic persistence failed:", JSON.stringify({
      generationId: details?.generationId,
      phase: "terminal",
      errorCategory: "persistence_failure",
    }));
    return Promise.resolve(false);
  }
};

function generationRunOutcome(error, fallbackPhase = null) {
  return {
    errorCode: error?.code || null,
    phase: error?.phase || error?.stage || fallbackPhase,
    issueCodes: error?.issueCodes || [],
    affectedFiles: error?.affectedFiles || [],
  };
}

const ALLOWED_TOP_LEVEL_FIELDS = [
  "projectName",
  "prompt",
  "inspirations",
  "assetSelections",
  "assetsSkipped",
  "noAdditionalNotes",
  "showcaseMode",
  "generationStatus",
];

const ALLOWED_REQUIREMENT_FIELDS = [
  "projectType",
  "targetAudience",
  "designPreferences",
  "pages",
  "features",
  "devices",
  "notes",
  "assetIds",
];

const isValidProjectId = (id) => mongoose.Types.ObjectId.isValid(id);
function generationStaleBefore(budgetMs) {
  // Long local builds can outlive the normal lease. Allow time for persistence too.
  return new Date(Date.now() - Math.max(15 * 60 * 1000, budgetMs + 30000));
}

function hasExpiredGeneration(project, staleBefore) {
  const startedAt = project.generationStartedAt ?? project.updatedAt;
  return project.generationStatus === "generating" && startedAt != null && startedAt < staleBefore;
}
const FOLLOW_UP_MAX_LENGTH = 12000;
const MAX_CONVERSATION_MESSAGES = 100;
const MAX_FOLLOW_UP_CONTEXT_MESSAGES = 20;
const MAX_FOLLOW_UP_FILE_CONTEXT_BYTES = 2 * 1024 * 1024;
const CROSS_LAYOUT_MOVE_KEYS = [
  "version", "mode", "elementId", "sourceContainerId", "destinationContainerId",
  "sourceIndex", "destinationIndex", "originContainerId",
];

const hasOwn = (source, field) =>
  Object.prototype.hasOwnProperty.call(source, field);

const validCrossLayoutMove = (value) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every((key) => CROSS_LAYOUT_MOVE_KEYS.includes(key))
  && value.version === 1 && value.mode === "cross-container-move"
  && [value.elementId, value.sourceContainerId, value.destinationContainerId].every((id) => typeof id === "string" && /^[a-z][a-z0-9_-]{1,63}$/.test(id))
  && value.sourceContainerId !== value.destinationContainerId
  && (value.originContainerId === undefined || (typeof value.originContainerId === "string" && /^[a-z][a-z0-9_-]{1,63}$/.test(value.originContainerId)))
  && Number.isInteger(value.sourceIndex) && value.sourceIndex >= 0 && value.sourceIndex <= 100
  && Number.isInteger(value.destinationIndex) && value.destinationIndex >= 0 && value.destinationIndex <= 100
  && ["elementFingerprint", "sourceContainerFingerprint", "destinationContainerFingerprint"].every((key) => value[key] === undefined || (value[key] && typeof value[key] === "object" && !Array.isArray(value[key])
    && Object.keys(value[key]).every((field) => ["tagName", "id", "classNames"].includes(field))
    && typeof value[key].tagName === "string" && value[key].tagName.length <= 20
    && typeof (value[key].id || "") === "string" && (value[key].id || "").length <= 120
    && typeof (value[key].classNames || "") === "string" && (value[key].classNames || "").length <= 300));

const isMongooseValidationError = (error) => {
  return error?.name === "ValidationError" || error?.name === "CastError";
};

const getFollowUpFileContextBytes = (files) => (Array.isArray(files) ? files : []).reduce(
  (total, file) => total + Buffer.byteLength(JSON.stringify({
    path: file?.path || "",
    language: file?.language || "plaintext",
    content: file?.content || "",
  }), "utf8"),
  0,
);

const validateFollowUpFilePreservation = (existingFiles, updatedFiles) => {
  const existingPaths = new Set((Array.isArray(existingFiles) ? existingFiles : []).map((file) => file?.path).filter(Boolean));
  const updatedPaths = new Set((Array.isArray(updatedFiles) ? updatedFiles : []).map((file) => file?.path).filter(Boolean));
  const missingPaths = [...existingPaths].filter((path) => !updatedPaths.has(path));
  if (missingPaths.length) {
    throw new ProjectGenerationError(
      "The AI follow-up omitted existing project files and cannot be saved safely.",
      "FOLLOW_UP_FILE_PRESERVATION_FAILED",
      { missingPaths: missingPaths.slice(0, 20) },
    );
  }
  return true;
};

const getStaleFollowUpMessageReference = (conversation, staleClientRequestId) => {
  const clientMessageId = validClientRequestId(staleClientRequestId);
  if (clientMessageId) return { clientMessageId };
  const legacyPendingMessages = (Array.isArray(conversation) ? conversation : []).filter((message) => (
    message?.role === "user"
    && message?.status === "pending"
    && !message?.clientMessageId
  ));
  return legacyPendingMessages.length === 1
    ? { legacyContent: legacyPendingMessages[0].content }
    : null;
};

const buildCompletedFollowUpConversation = (conversation, clientMessageId, assistantMessage, staleMessageReference = null) => {
  const messages = (Array.isArray(conversation) ? conversation : []).map((message) => (
    message && typeof message.toObject === "function" ? message.toObject() : { ...message }
  ));
  const completedMessages = messages.map((message) => {
    if (message.role === "user" && message.status === "pending" && message.clientMessageId === clientMessageId) {
      return { ...message, status: "completed" };
    }
    const isStaleMessage = message.role === "user"
      && message.status === "pending"
      && ((staleMessageReference?.clientMessageId && message.clientMessageId === staleMessageReference.clientMessageId)
        || (staleMessageReference?.legacyContent && !message.clientMessageId && message.content === staleMessageReference.legacyContent));
    if (isStaleMessage) {
      return { ...message, status: "failed", error: "The previous AI change expired before completion." };
    }
    return message;
  });
  return [...completedMessages, assistantMessage];
};

const resolveFollowUpLayoutIslands = (existingLayoutIslands, result) => {
  // An omitted manifest means the follow-up did not make an identity decision;
  // retain the already validated project metadata. An explicit empty manifest
  // represents intentional removal and clears stale records.
  if (!result?.layoutIslandsProvided) {
    const existingCheck = validateLayoutIslands(existingLayoutIslands);
    if (!existingCheck.valid) {
      throw new ProjectGenerationError(
        "The existing layout identity metadata is invalid. The follow-up was not saved.",
        "LAYOUT_IDENTITY_INVALID",
        {
          issueCodes: existingCheck.issues.map((issue) => issue.code || issue),
          validationDiagnostics: existingCheck.issues,
        },
      );
    }
    if (!existingCheck.value) return null;
    const allowedIdentityIds = new Set(existingCheck.value.islands.flatMap((island) => [
      island.containerId,
      ...island.elements.map((element) => element.id),
    ]));
    const removableIssues = new Set([
      "MISSING_CONTAINER_IDENTITY",
      "MISSING_ELEMENT_IDENTITY",
      "IDENTITY_SOURCE_FILE_MISMATCH",
      "IDENTITY_TAG_MISMATCH",
      "IDENTITY_NOT_DIRECT_CHILD",
      "UNSAFE_STATIC_LAYOUT_ELEMENT",
    ]);
    const retainedIslands = [];
    for (const island of existingCheck.value.islands) {
      const checkedIsland = validateLayoutIslandsAgainstFiles(
        { version: existingCheck.value.version, islands: [island] },
        result.generatedFiles,
        { allowedIdentityIds },
      );
      if (checkedIsland.valid) {
        retainedIslands.push(island);
        continue;
      }
      const issueCodes = checkedIsland.issues.map((issue) => issue.code || issue);
      if (issueCodes.every((code) => removableIssues.has(code))) continue;
      throw new ProjectGenerationError(
        "The existing layout identity metadata no longer matches the updated source. The follow-up was not saved.",
        "LAYOUT_IDENTITY_INVALID",
        { issueCodes, validationDiagnostics: checkedIsland.issues },
      );
    }
    return { version: existingCheck.value.version, islands: retainedIslands };
  }
  const checked = validateLayoutIslands(result.layoutIslands);
  if (!checked.valid) {
    throw new ProjectGenerationError(
      "The AI follow-up returned unsafe layout identity metadata and cannot be saved.",
      "LAYOUT_IDENTITY_INVALID",
      { issueCodes: checked.issues, validationDiagnostics: checked.issues },
    );
  }
  const sourceChecked = validateLayoutIslandsAgainstFiles(checked.value, result.generatedFiles);
  if (!sourceChecked.valid) {
    throw new ProjectGenerationError(
      "The AI follow-up returned source that does not satisfy its layout identity metadata. The follow-up was not saved.",
      "LAYOUT_IDENTITY_INVALID",
      { issueCodes: sourceChecked.issues.map((issue) => issue.code || issue), validationDiagnostics: sourceChecked.issues },
    );
  }
  return sourceChecked.value;
};

const pickProjectUpdates = (body) => {
  const updates = {};

  ALLOWED_TOP_LEVEL_FIELDS.forEach((field) => {
    if (hasOwn(body, field)) {
      updates[field] = body[field];
    }
  });

  return updates;
};

const mergeRequirements = (currentRequirements, incomingRequirements) => {
  const merged = {
    ...(currentRequirements?.toObject ? currentRequirements.toObject() : currentRequirements),
  };

  ALLOWED_REQUIREMENT_FIELDS.forEach((field) => {
    if (hasOwn(incomingRequirements, field)) {
      merged[field] = field === "targetAudience" && incomingRequirements[field] === null
        ? ""
        : incomingRequirements[field];
    }
  });

  return merged;
};

const requirementsValidationResponse = (res, checked) => res.status(400).json({
  success: false,
  code: "REQUIREMENTS_INCOMPLETE",
  message: "Complete project requirements before continuing; all mandatory fields are required.",
  issues: checked.issues,
});

const shouldValidateEffectiveRequirements = (project, body) => (
  body?.generationStatus === "ready"
  || ["ready", "completed"].includes(project?.generationStatus)
);

const createProject = async (req, res) => {
  try {
    const body = req.body || {};
    const project = await Project.create({
      user: req.userId,
      projectName: body.projectName,
      prompt: body.prompt,
    });

    return res.status(201).json({
      success: true,
      message: "Project created successfully.",
      project,
    });
  } catch (error) {
    console.error("Create project error:", error);

    if (isMongooseValidationError(error)) {
      return res.status(400).json({
        success: false,
        message: "Invalid project data.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Server error while creating project.",
    });
  }
};

const getProjects = async (req, res) => {
  try {
    const projects = await Project.find({ user: req.userId }).sort({
      updatedAt: -1,
    });

    return res.status(200).json({
      success: true,
      projects,
    });
  } catch (error) {
    console.error("Get projects error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error while loading projects.",
    });
  }
};

const getProject = async (req, res) => {
  try {
    if (!isValidProjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid project ID.",
      });
    }

    const project = await Project.findOne({
      _id: req.params.id,
      user: req.userId,
    });

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    // Report retry eligibility without writing during a read or clearing the run guard.
    if (project.generationStatus === "generating" && hasExpiredGeneration(project, generationStaleBefore(getGenerationBudgetMs()))) {
      project.generationStatus = "failed";
      project.generationError = "Generation stopped responding. You can retry without losing saved files.";
    }

    return res.status(200).json({
      success: true,
      project,
    });
  } catch (error) {
    console.error("Get project error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error while loading project.",
    });
  }
};

const updateEditor = async (req, res) => {
  try {
    if (!isValidProjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid project ID." });
    const project = await Project.findOne({ _id: req.params.id, user: req.userId });
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    if (project.generationStatus !== "completed") return res.status(409).json({ success: false, message: "Only completed projects can be edited." });
    const body = req.body || {};
    if (Object.keys(body).some((key) => !["editorDesign", "generatedFiles"].includes(key))) {
      return res.status(400).json({ success: false, message: "Unsupported editor update." });
    }
    const hasVisualChanges = Object.prototype.hasOwnProperty.call(body, "editorDesign");
    const hasSourceChanges = Object.prototype.hasOwnProperty.call(body, "generatedFiles");
    let editorUser;
    if (hasVisualChanges || hasSourceChanges) {
      editorUser = await User.findById(req.userId).select("userType");
    }
    if (hasVisualChanges && !canUseVisualEditor(editorUser?.userType)) {
      return res.status(403).json({ success: false, message: "Visual editing is available to designers and technical users only." });
    }
    if (hasSourceChanges && !canEditGeneratedFiles(editorUser?.userType)) {
      return res.status(403).json({ success: false, message: "Code editing is available to technical users only." });
    }
    if (hasVisualChanges) {
      const design = body.editorDesign;
      const safeProperties = new Set(["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign", "color", "backgroundColor", "width", "height", "maxWidth", "minHeight", "marginTop", "marginRight", "marginBottom", "marginLeft", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderWidth", "borderStyle", "borderColor", "borderRadius", "opacity", "boxShadow", "objectFit"]);
      const safeSelector = (selector) => typeof selector === "string" && selector.length <= 1200 && /^body(?:>[a-z][a-z0-9-]*:nth-of-type\([1-9]\d*\))+$/i.test(selector);
      const safeStringMap = (value, allowed, maxLength) => value && typeof value === "object" && !Array.isArray(value)
        && Object.keys(value).every((key) => allowed.has(key) && typeof value[key] === "string" && value[key].length <= maxLength);
      const safePagePath = (path) => typeof path === "string" && path.startsWith("/") && !path.startsWith("//")
        && path.length <= 500 && !/[?#\\\u0000-\u001f]/.test(path) && !path.split("/").includes("..");
      const validFingerprint = (fingerprint) => fingerprint && typeof fingerprint === "object" && !Array.isArray(fingerprint)
        && Object.keys(fingerprint).every((key) => ["tagName", "id", "classNames"].includes(key))
        && typeof fingerprint.tagName === "string" && /^[a-z][a-z0-9-]{0,19}$/i.test(fingerprint.tagName)
        && typeof (fingerprint.id || "") === "string" && (fingerprint.id || "").length <= 120
        && typeof (fingerprint.classNames || "") === "string" && (fingerprint.classNames || "").length <= 300;
      const validLayout = (layout, elementSelector) => layout && typeof layout === "object" && !Array.isArray(layout)
        && Object.keys(layout).length === 8
        && layout.version === 1 && layout.mode === "same-parent-order"
        && layout.elementSelector === elementSelector && safeSelector(layout.elementSelector)
        && safeSelector(layout.parentSelector) && layout.parentSelector !== layout.elementSelector
        && layout.elementSelector.startsWith(`${layout.parentSelector}>`)
        && validFingerprint(layout.elementFingerprint) && validFingerprint(layout.parentFingerprint)
        && Number.isInteger(layout.originalIndex) && layout.originalIndex >= 0 && layout.originalIndex <= 500
        && Number.isInteger(layout.order) && layout.order >= 0 && layout.order <= 500;
      const validPage = (page) => page && typeof page === "object" && !Array.isArray(page)
        && Object.keys(page).every((key) => ["elements", "layoutMoves"].includes(key))
        && page.elements && typeof page.elements === "object" && !Array.isArray(page.elements)
        && Object.keys(page.elements).length <= 500
        && Object.entries(page.elements).every(([selector, values]) => safeSelector(selector)
          && values && typeof values === "object" && !Array.isArray(values)
          && Object.keys(values).every((key) => ["content", "styles", "image", "layout", "text", "color", "backgroundColor", "fontSize"].includes(key))
          && (values.content === undefined || (typeof values.content === "string" && values.content.length <= 5000))
          && (values.styles === undefined || safeStringMap(values.styles, safeProperties, 200))
          && (values.image === undefined || safeStringMap(values.image, new Set(["src", "alt"]), 2000))
          && (values.layout === undefined || validLayout(values.layout, selector))
          && ["text", "color", "backgroundColor", "fontSize"].every((key) => values[key] === undefined || (typeof values[key] === "string" && values[key].length <= 500)))
        && (page.layoutMoves === undefined || (Array.isArray(page.layoutMoves) && page.layoutMoves.length <= 100 && page.layoutMoves.every(validCrossLayoutMove)));
      const validDesign = design && typeof design === "object" && !Array.isArray(design)
        && Object.keys(design).length === 1 && design.pages && typeof design.pages === "object" && !Array.isArray(design.pages)
        && Object.keys(design.pages).length <= 100
        && Object.entries(design.pages).every(([path, page]) => safePagePath(path) && validPage(page));
      if (!validDesign || JSON.stringify(design).length > 500000) {
        return res.status(400).json({ success: false, message: "Invalid design changes." });
      }
      project.editorDesign = design;
    }
    if (hasSourceChanges) {
      if (!Array.isArray(body.generatedFiles) || body.generatedFiles.length > 300) return res.status(400).json({ success: false, message: "Invalid generated files." });
      const paths = new Set();
      const files = body.generatedFiles.map((file) => {
        const pathCheck = validateGeneratedPath(file?.path);
        if (!file || !pathCheck.valid || typeof file.content !== "string" || file.content.length > 1000000 || typeof file.language !== "string" || file.language.length > 40) throw new Error("Invalid file path, content, or language.");
        paths.add(pathCheck.normalizedPath);
        return { path: pathCheck.normalizedPath, content: file.content, language: file.language };
      });
      if (paths.size !== files.length) return res.status(400).json({ success: false, message: "Duplicate file paths are not allowed." });
      project.generatedFiles = files;
    }
    await project.save();
    return res.json({ success: true, project });
  } catch (error) {
    if (error.message === "Invalid file path, content, or language.") return res.status(400).json({ success: false, message: error.message });
    console.error("Update editor error:", error);
    return res.status(500).json({ success: false, message: "Could not save editor changes." });
  }
};

const moveLayoutElement = async (req, res) => {
  try {
    if (!isValidProjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid project ID." });
    const body = req.body || {};
    const pagePath = body.pagePath;
    if (typeof pagePath !== "string" || !pagePath.startsWith("/") || pagePath.startsWith("//") || pagePath.length > 500 || /[?#\\\u0000-\u001f]/.test(pagePath)) {
      return res.status(400).json({ success: false, message: "Invalid generated page path." });
    }
    if (!validCrossLayoutMove(body.transaction)) return res.status(400).json({ success: false, message: "Invalid layout move transaction." });
    const user = await User.findById(req.userId).select("userType");
    if (!canUseVisualEditor(user?.userType)) return res.status(403).json({ success: false, message: "Visual editing is available to designers and technical users only." });
    const project = await Project.findOne({ _id: req.params.id, user: req.userId });
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    if (project.generationStatus !== "completed") return res.status(409).json({ success: false, message: "Only completed projects can be edited." });
    const current = validateLayoutIslandsAgainstFiles(project.layoutIslands, project.generatedFiles);
    if (!current.valid || !current.value) return res.status(409).json({ success: false, code: "LAYOUT_IDENTITY_UNAVAILABLE", message: "This project does not have valid stable layout identities." });
    const transformed = transformLayoutMove({ generatedFiles: project.generatedFiles, layoutIslands: current.value, transaction: body.transaction });
    const design = project.editorDesign && typeof project.editorDesign === "object" && !Array.isArray(project.editorDesign)
      ? JSON.parse(JSON.stringify(project.editorDesign)) : { pages: {} };
    design.pages = design.pages && typeof design.pages === "object" && !Array.isArray(design.pages) ? design.pages : {};
    const page = design.pages[pagePath] && typeof design.pages[pagePath] === "object" ? design.pages[pagePath] : { elements: {} };
    page.elements = page.elements && typeof page.elements === "object" && !Array.isArray(page.elements) ? page.elements : {};
    page.layoutMoves = [...(Array.isArray(page.layoutMoves) ? page.layoutMoves : []), body.transaction].slice(-100);
    design.pages[pagePath] = page;
    if (JSON.stringify(design).length > 500000) return res.status(400).json({ success: false, message: "Layout history is too large." });
    const persisted = await Project.findOneAndUpdate(
      { _id: project._id, user: req.userId, generationStatus: "completed", updatedAt: project.updatedAt },
      { $set: { generatedFiles: transformed.generatedFiles, layoutIslands: transformed.layoutIslands, editorDesign: design } },
      { new: true, runValidators: true },
    );
    if (!persisted) return res.status(409).json({ success: false, code: "LAYOUT_MOVE_CONFLICT", message: "The project changed while the layout move was being applied. Refresh and try again." });
    return res.json({ success: true, project: persisted, transaction: body.transaction });
  } catch (error) {
    console.error("Layout move error:", error.message);
    return res.status(422).json({ success: false, code: "LAYOUT_MOVE_REJECTED", message: error.message || "The layout move was rejected." });
  }
};

const updateProject = async (req, res) => {
  try {
    const body = req.body || {};

    if (!isValidProjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid project ID.",
      });
    }

    const project = await Project.findOne({
      _id: req.params.id,
      user: req.userId,
    });

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (hasOwn(body, "generationStatus")) {
      if (project.generationStatus === "generating") {
        return res.status(409).json({ success: false, message: "Generation status cannot be changed while generation is in progress." });
      }
      if (body.generationStatus !== "ready") {
        return res.status(400).json({ success: false, message: "Generation status can only be set to ready from project setup." });
      }
    }

    if (hasOwn(body, "showcaseMode") && typeof body.showcaseMode !== "boolean") {
      return res.status(400).json({ success: false, message: "Showcase mode must be a boolean." });
    }

    if (hasOwn(body, "assetsSkipped") && typeof body.assetsSkipped !== "boolean") {
      return res.status(400).json({
        success: false,
        code: "INVALID_ASSET_SKIP_STATE",
        message: "The asset skip selection must be a boolean.",
      });
    }

    if (hasOwn(body, "noAdditionalNotes") && typeof body.noAdditionalNotes !== "boolean") {
      return res.status(400).json({
        success: false,
        code: "INVALID_NOTES_DECISION",
        message: "The no-additional-notes selection must be a boolean.",
      });
    }

    const updates = pickProjectUpdates(body);

    if (hasOwn(body, "assetSelections")) {
      let selections;
      try {
        selections = normalizeAssetSelections(body.assetSelections);
      } catch (error) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (selections.some((selection) => !mongoose.Types.ObjectId.isValid(selection.assetId))) {
        return res.status(400).json({ success: false, message: "One or more selected assets are invalid." });
      }
      const ids = selections.map((selection) => selection.assetId);
      const owned = ids.length
        ? await Asset.find({ _id: { $in: ids }, owner: req.userId, status: "active" }).select("_id mimeType")
        : [];
      const ownedById = new Map(owned.map((asset) => [String(asset._id), asset]));
      if (ownedById.size !== ids.length) {
        return res.status(400).json({ success: false, message: "One or more selected assets are unavailable." });
      }
      for (const selection of selections) {
        const asset = ownedById.get(selection.assetId);
        const isPdf = asset.mimeType === "application/pdf";
        if ((selection.purpose === "requirements-document") !== isPdf) {
          return res.status(400).json({ success: false, message: "PDF files must be requirements documents, and image files must use an image purpose." });
        }
      }
      updates.assetSelections = selections;
    }

    const effectiveProject = {
      ...project,
      projectName: hasOwn(body, "projectName") ? body.projectName : project.projectName,
      showcaseMode: hasOwn(body, "showcaseMode") ? body.showcaseMode : project.showcaseMode,
      assetsSkipped: hasOwn(body, "assetsSkipped") ? body.assetsSkipped : project.assetsSkipped,
      noAdditionalNotes: hasOwn(body, "noAdditionalNotes") ? body.noAdditionalNotes : project.noAdditionalNotes,
      assetSelections: hasOwn(updates, "assetSelections") ? updates.assetSelections : project.assetSelections,
      inspirations: hasOwn(updates, "inspirations") ? updates.inspirations : project.inspirations,
      requirements: mergeRequirements(
        project.requirements,
        body.requirements && typeof body.requirements === "object" && !Array.isArray(body.requirements)
          ? body.requirements
          : {},
      ),
    };

    const requirementUpdate = body.requirements && typeof body.requirements === "object" && !Array.isArray(body.requirements)
      ? body.requirements
      : null;
    const hasRequirementUpdate = Boolean(
      requirementUpdate
      || hasOwn(body, "projectName")
      || hasOwn(body, "showcaseMode")
      || hasOwn(body, "assetsSkipped")
      || hasOwn(body, "noAdditionalNotes")
      || hasOwn(body, "assetSelections"),
    );

    if (!shouldValidateEffectiveRequirements(project, body) && hasRequirementUpdate) {
      const checkedPartialRequirements = validateProjectRequirements({
        ...(hasOwn(body, "projectName") ? { projectName: body.projectName } : {}),
        ...(hasOwn(body, "showcaseMode") ? { showcaseMode: body.showcaseMode } : {}),
        ...(hasOwn(body, "assetsSkipped") ? { assetsSkipped: body.assetsSkipped } : {}),
        ...(hasOwn(body, "noAdditionalNotes") ? { noAdditionalNotes: body.noAdditionalNotes } : {}),
        ...(hasOwn(body, "assetSelections") ? { assetSelections: updates.assetSelections } : {}),
        ...(requirementUpdate ? { requirements: requirementUpdate } : {}),
      }, { requireComplete: false });
      if (!checkedPartialRequirements.valid) return requirementsValidationResponse(res, checkedPartialRequirements);
    }

    if (shouldValidateEffectiveRequirements(project, body)) {
      const checkedRequirements = validateProjectRequirements(effectiveProject, {
        allowLegacyEmptyAssets: project.assetsSkipped == null
          && ["ready", "completed"].includes(project.generationStatus)
          && !hasOwn(body, "assetsSkipped"),
        allowLegacyEmptyNotes: project.noAdditionalNotes == null
          && ["ready", "completed"].includes(project.generationStatus)
          && !hasOwn(body, "noAdditionalNotes"),
        requireInspiration: true,
      });
      if (!checkedRequirements.valid) return requirementsValidationResponse(res, checkedRequirements);
    }

    if (Array.isArray(body.inspirations)) {
      for (const inspiration of body.inspirations) {
        if (inspiration?.source === "userAsset") {
          if (!mongoose.Types.ObjectId.isValid(inspiration.assetId)) {
            return res.status(400).json({ success: false, message: "Invalid inspiration asset." });
          }
          const asset = await Asset.findOne({ _id: inspiration.assetId, owner: req.userId, category: "inspiration", status: "active" });
          if (!asset) return res.status(400).json({ success: false, message: "Inspiration asset is unavailable." });
          inspiration.imageUrl = asset.secureUrl;
          inspiration.inspirationId = "";
        }
      }
    }

    if (body.requirements && Object.prototype.hasOwnProperty.call(body.requirements, "assetIds")) {
      const ids = body.requirements.assetIds;
      if (!Array.isArray(ids) || ids.length > 20 || ids.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
        return res.status(400).json({ success: false, message: "Invalid requirement attachments." });
      }
      const assets = await Asset.find({ _id: { $in: ids }, owner: req.userId, category: "requirements", status: "active" }).select("_id");
      if (assets.length !== new Set(ids.map(String)).size) return res.status(400).json({ success: false, message: "One or more requirement attachments are unavailable." });
    }

    Object.entries(updates).forEach(([field, value]) => {
      project[field] = value;
    });

    if (
      body.requirements &&
      typeof body.requirements === "object" &&
      !Array.isArray(body.requirements)
    ) {
      project.requirements = effectiveProject.requirements;
    }

    await project.save();

    return res.status(200).json({
      success: true,
      message: "Project updated successfully.",
      project,
    });
  } catch (error) {
    console.error("Update project error:", error);

    if (isMongooseValidationError(error)) {
      return res.status(400).json({
        success: false,
        message: "Invalid project data.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Server error while updating project.",
    });
  }
};

const deleteProject = async (req, res) => {
  try {
    if (!isValidProjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid project ID.",
      });
    }

    const project = await Project.findOneAndDelete({
      _id: req.params.id,
      user: req.userId,
    });

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Project deleted successfully.",
    });
  } catch (error) {
    console.error("Delete project error:", error);

    return res.status(500).json({
      success: false,
      message: "Server error while deleting project.",
    });
  }
};

class GenerationCheckpoint extends Error {
  constructor(state, total) {
    super("Validated generation step completed.");
    this.state = state;
    this.total = total;
  }
}

const generateProjectForUser = async (req, res) => {
  const generationId = randomUUID();
  const { id } = req.params;
  const clientRequestId = validClientRequestId(req.body?.clientRequestId) || `generation-${generationId}`;
  if (!isValidProjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid project ID." });
  }

  const configuredGenerationBudgetMs = getGenerationBudgetMs();
  const generationStartedAt = Date.now();
  const generationDeadlineAt = generationStartedAt + configuredGenerationBudgetMs;
  const clientAbortController = new AbortController();
  const controllerStartedAt = process.hrtime.bigint();
  const diagnosticCollector = createGenerationRunCollector({
    startedAt: new Date(),
    strategy: "unknown",
  });
  let generationRunStatus = null;
  let generationRunFinalOutcome = {};
  logControllerGenerationDiagnostic({
    generationId,
    projectId: id,
    phase: "controller-total",
    event: "start",
    remainingBudgetMs: generationDeadlineAt - Date.now(),
    configuredBudgetMs: configuredGenerationBudgetMs,
    generationStartedAt,
    hardDeadlineAt: generationDeadlineAt,
    strategy: "initial",
    diagnosticSink: diagnosticCollector,
  });
  const abortForDisconnect = () => {
    if (!res.writableEnded) clientAbortController.abort();
  };
  const onRequestAborted = () => abortForDisconnect();
  const onRequestError = (error) => {
    if (req.aborted || error?.message === "aborted") abortForDisconnect();
  };
  req.once?.("aborted", onRequestAborted);
  req.on?.("error", onRequestError);
  res.once?.("close", abortForDisconnect);

  let claimedProject;
  let postGenerationVerification = null;
  let generationStage = "load-project";
  try {
    const project = await Project.findOne({ _id: id, user: req.userId });
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    const generationUser = await User.findById(req.userId).select("userType");
    if (!generationUser?.userType) {
      return res.status(403).json({ success: false, message: "A valid user persona is required before generating a project." });
    }
    if (!project.prompt?.trim()) {
      return res.status(400).json({ success: false, message: "Add a project prompt before generating." });
    }
    const checkedRequirements = validateProjectRequirements(project, {
      allowLegacyEmptyAssets: project.assetsSkipped == null
        && ["ready", "completed"].includes(project.generationStatus),
      allowLegacyEmptyNotes: project.noAdditionalNotes == null
        && ["ready", "completed"].includes(project.generationStatus),
      requireInspiration: true,
    });
    if (!checkedRequirements.valid) return requirementsValidationResponse(res, checkedRequirements);
    generationStage = "claim-generation";
    const staleBefore = generationStaleBefore(configuredGenerationBudgetMs);
    const resumable = Boolean(process.env.VERCEL && req.body?.resumable === true);
    const resume = resumable && req.body?.continueFrom;
    // Only explicit retries of failed jobs or expired leases may reuse a saved prefix.
    const restore = resume || (resumable && ["failed", "generating"].includes(project.generationStatus));
    if (resume && (typeof resume !== "string" || !/^[a-f0-9-]{36}$/i.test(resume))) {
      return res.status(400).json({ success: false, message: "Invalid generation cursor." });
    }
    const claim = Project.findOneAndUpdate(
      resume ? {
        _id: id, user: req.userId, generationStatus: "generating", generationRunId: resume,
        generationClientRequestId: clientRequestId, generationCheckpoint: { $exists: true },
        generationCancellationRequested: { $ne: true }, generationStartedAt: { $gte: staleBefore },
      } : {
        _id: id,
        user: req.userId,
        $or: [
          { generationStatus: { $ne: "generating" } },
          { generationStatus: "generating", generationStartedAt: { $lt: staleBefore } },
          { generationStatus: "generating", generationStartedAt: null, updatedAt: { $lt: staleBefore } },
        ],
      },
      { ...(restore ? {} : { $unset: { generationCheckpoint: 1 } }), $set: { generationStatus: "generating", generationError: "", generationStartedAt: new Date(), generationRunId: generationId, generationClientRequestId: clientRequestId, generationCancellationRequested: false } },
      { new: true }
    );
    claimedProject = await (restore ? claim.select("+generationCheckpoint") : claim);
    if (!claimedProject) {
      return res.status(409).json({ success: false, code: "GENERATION_IN_PROGRESS", requestId: generationId, message: "This project is already generating." });
    }
    activeGenerationControllers.set(generationControllerKey(id, clientRequestId), { controller: clientAbortController, generationId });

    persistGenerationRunStart({
      collector: diagnosticCollector,
      generationId,
      projectId: id,
      userId: req.userId,
      kind: "initial",
    }).catch(() => false);

    generationStage = "build-context";
    const context = await runGenerationPhase({ generationId, phase: "context-construction", deadlineAt: generationDeadlineAt, diagnosticSink: diagnosticCollector }, () => buildProjectGenerationContext(claimedProject, {
      userType: generationUser.userType,
      ...(claimedProject.layoutIslands && typeof claimedProject.layoutIslands === "object" ? { layoutIslands: claimedProject.layoutIslands } : {}),
    }));
    generationStage = "provider-generation";
    const continuation = resumable ? {
      previous: restore && claimedProject.generationCheckpoint ? JSON.parse(claimedProject.generationCheckpoint) : null,
      pause(state, total) { throw new GenerationCheckpoint(state, total); },
    } : null;
    const result = await generateProject(context, { continuation, generationId, deadlineAt: generationDeadlineAt, signal: clientAbortController.signal, diagnosticSink: diagnosticCollector });
    if (clientAbortController.signal.aborted) {
      throw new ProjectGenerationError("Generation was cancelled because the client disconnected.", "GENERATION_CANCELLED", { generationId, stage: "provider-network" });
    }
    generationStage = "frontend-buildability";
    const buildabilityResult = await runGenerationPhase({ generationId, phase: "frontend-buildability", deadlineAt: generationDeadlineAt, diagnosticSink: diagnosticCollector }, () => checkFrontendBuildability(result.generatedFiles, {
      frontendEntrypoint: result.generationMetadata?.entrypoints?.frontend,
      deadlineAt: generationDeadlineAt,
      signal: clientAbortController.signal,
      diagnosticSink: diagnosticCollector,
    }));
    if (clientAbortController.signal.aborted) {
      throw new ProjectGenerationError("Generation was cancelled because the client disconnected.", "GENERATION_CANCELLED", { generationId, stage: "frontend-buildability" });
    }
    const generationStateQuery = Project.findOne({
      _id: id,
      user: req.userId,
      generationStatus: "generating",
      generationRunId: generationId,
    });
    const generationState = await (typeof generationStateQuery?.select === "function"
      ? generationStateQuery.select("+generationRunId +generationCancellationRequested")
      : generationStateQuery);
    if (generationState?.generationCancellationRequested === true) {
      throw new ProjectGenerationError("Generation was cancelled before the generated project could be saved.", "GENERATION_CANCELLED", { generationId, stage: "frontend-buildability" });
    }
    if (!generationState) {
      generationRunStatus = "superseded";
      generationRunFinalOutcome = { errorCode: "GENERATION_SUPERSEDED", phase: "completion-authorization" };
      return res.status(409).json({ success: false, code: "GENERATION_SUPERSEDED", requestId: generationId, message: "A newer generation attempt replaced this one. Refresh the project before retrying." });
    }
    generationStage = "persist-generated-project";
    const acceptedDesignArtifact = normalizePersistedDesignArtifact({ value: result.designArtifact, context });
    assertPersistenceDeadline(generationDeadlineAt, generationId, "project-persistence");
    generationStage = "completion-authorization";
    const completionAuthorization = authorizeCompletion({
      ...(result.completionAuthorizationInput || {}),
      buildability: { status: "passed", valid: true, result: buildabilityResult },
      persistence: {
        status: "ready",
        generationId,
        leaseHeld: generationState.generationStatus === "generating" && generationState.generationRunId === generationId,
        cancellationRequested: generationState.generationCancellationRequested === true,
        deadlineValid: generationDeadlineAt > Date.now(),
      },
    });
    if (!completionAuthorization.authorized) {
      throw new ProjectGenerationError(
        "The generated project did not receive completion authorization. The previous project remains unchanged.",
        "STAGED_COMPLETION_NOT_AUTHORIZED",
        {
          generationId,
          stage: "completion-authorization",
          issueCodes: completionAuthorization.diagnostics.map((item) => item.code),
          validationDiagnostics: completionAuthorization.diagnostics,
        },
      );
    }
    generationStage = "persist-generated-project";
    const persistedProject = await runGenerationPhase({ generationId, phase: "project-persistence", deadlineAt: generationDeadlineAt, diagnosticSink: diagnosticCollector }, () => {
      if (clientAbortController.signal.aborted) {
        throw new ProjectGenerationError("Generation was cancelled before the generated project could be saved.", "GENERATION_CANCELLED", { generationId, stage: "project-persistence" });
      }
      assertPersistenceDeadline(generationDeadlineAt, generationId, "project-persistence");
      return Project.findOneAndUpdate(
        { _id: id, user: req.userId, generationStatus: "generating", generationRunId: generationId, generationCancellationRequested: { $ne: true } },
        { $unset: { generationCheckpoint: 1 }, $set: { generatedFiles: result.generatedFiles, layoutIslands: result.layoutIslands || null, projectName: result.projectName, generationStatus: "completed", generationError: "", generationStartedAt: null, generationRunId: "", generationClientRequestId: "", generationCancellationRequested: false, ...(acceptedDesignArtifact ? { designArtifact: acceptedDesignArtifact } : {}) } },
        { new: true },
      );
    });
    if (!persistedProject) {
      console.warn("Generation result was discarded because its lease was superseded:", JSON.stringify({ generationId, stage: "persist-generated-project" }));
      generationRunStatus = "superseded";
      generationRunFinalOutcome = { errorCode: "GENERATION_SUPERSEDED", phase: "project-persistence" };
      return res.status(409).json({ success: false, code: "GENERATION_SUPERSEDED", requestId: generationId, message: "A newer generation attempt replaced this one. Refresh the project before retrying." });
    }

    postGenerationVerification = {
      projectId: id,
      userId: req.userId,
      generationId,
      generatedFilesHash: hashGeneratedFiles(persistedProject.generatedFiles),
    };

    generationRunStatus = "completed";
    return res.status(200).json({
      success: true,
      project: persistedProject,
      generation: result.generationMetadata,
    });
  } catch (error) {
    if (error instanceof GenerationCheckpoint && claimedProject && !clientAbortController.signal.aborted) {
      try {
        const saved = await Project.updateOne(
          { _id: id, user: req.userId, generationStatus: "generating", generationRunId: generationId,
            generationCancellationRequested: { $ne: true } },
          { $set: { generationCheckpoint: JSON.stringify({ ...error.state, total: error.total }), generationStartedAt: new Date() } },
        );
        if (saved.matchedCount) {
          generationRunStatus = "continued";
          return res.status(202).json({ success: true, continueFrom: generationId,
            clientRequestId, completedBatches: error.state.groups.length, totalBatches: error.total });
        }
        error = new ProjectGenerationError("Generation was stopped.", "GENERATION_CANCELLED");
      } catch {
        error = new Error("Could not save the generation checkpoint.");
      }
    }
    const retryable = ["PROVIDER_QUOTA_EXHAUSTED", "STAGED_FILE_INVALID", "PROVIDER_TIMEOUT", "PROVIDER_UNAVAILABLE",
      "INCOMPLETE_PROVIDER_RESPONSE", "MALFORMED_PROVIDER_RESPONSE", "GENERATION_BUDGET_EXHAUSTED"].includes(error?.code);
    let keepPrefix = false;
    if (retryable && claimedProject?.generationCheckpoint) {
      const saved = JSON.parse(claimedProject.generationCheckpoint);
      keepPrefix = saved.groups.length < saved.total || error.code === "PROVIDER_QUOTA_EXHAUSTED";
    }
    const failure = getGenerationFailureResponse(error);
    const expected = error instanceof ProjectGenerationError
      || error?.name === "ProjectGenerationContextError";
    if (claimedProject) {
      try {
        await Project.updateOne(
          { _id: id, user: req.userId, generationStatus: "generating", generationRunId: generationId },
          { ...(keepPrefix ? {} : { $unset: { generationCheckpoint: 1 } }), $set: { generationStatus: "failed", generationError: failure.message, generationStartedAt: null, generationRunId: "", generationClientRequestId: "", generationCancellationRequested: false } }
        );
      } catch (persistError) {
        console.error("Unable to persist failed project generation status:", JSON.stringify(
          buildGenerationDiagnostic(persistError, { stage: "persist-failure-status", status: 500 }),
        ));
      }
    }
    if (!error.generationId) error.generationId = generationId;
    generationRunStatus = error?.code === "GENERATION_CANCELLED" ? "cancelled" : "failed";
    generationRunFinalOutcome = generationRunOutcome(error, generationStage);
    console.error("Project generation failed:", JSON.stringify(buildGenerationDiagnostic(error, {
      stage: generationStage,
      status: failure.status,
      expected,
    })));
    if (res.destroyed || res.writableEnded) return;
    return res.status(failure.status).json({ success: false, code: failure.code, requestId: generationId, message: failure.message, taskStatus: failure.code === "GENERATION_CANCELLED" ? "cancelled" : "failed" });
  } finally {
    logControllerGenerationDiagnostic({
      generationId,
      projectId: id,
      phase: "controller-total",
      event: "end",
      durationMs: Math.max(0, Math.round(Number(process.hrtime.bigint() - controllerStartedAt) / 1e6)),
      remainingBudgetMs: generationDeadlineAt - Date.now(),
      configuredBudgetMs: configuredGenerationBudgetMs,
      generationStartedAt,
      hardDeadlineAt: generationDeadlineAt,
      strategy: "initial",
      outcome: clientAbortController.signal.aborted ? "cancelled" : (res.statusCode >= 400 ? "failure" : "success"),
      diagnosticSink: diagnosticCollector,
    });
    if (claimedProject && generationRunStatus) {
      const terminalPersistence = persistGenerationRunTerminalBestEffort({
        collector: diagnosticCollector,
        generationId,
        projectId: id,
        userId: req.userId,
        kind: "initial",
        status: generationRunStatus,
        finalOutcome: generationRunFinalOutcome,
      });
      if (postGenerationVerification && generationRunStatus === "completed") {
        Promise.resolve(terminalPersistence).then(() => {
          try {
            schedulePostGenerationVerification(postGenerationVerification);
          } catch {
            // Advisory browser verification must never affect successful persistence.
          }
        }).catch(() => {});
      }
    }
    req.off?.("aborted", onRequestAborted);
    req.off?.("error", onRequestError);
    res.off?.("close", abortForDisconnect);
    const activeController = activeGenerationControllers.get(generationControllerKey(id, clientRequestId));
    if (activeController?.generationId === generationId) activeGenerationControllers.delete(generationControllerKey(id, clientRequestId));
  }
};

const getProjectConversation = async (req, res) => {
  try {
    if (!isValidProjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid project ID." });
    const project = await Project.findOne({ _id: req.params.id, user: req.userId }).select("conversation");
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    return res.status(200).json({ success: true, messages: project.conversation || [] });
  } catch (error) {
    console.error("Get project conversation error:", error);
    return res.status(500).json({ success: false, message: "Could not load project conversation." });
  }
};

const getProjectGenerationRuns = async (req, res) => {
  try {
    if (!isValidProjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid project ID." });
    const project = await Project.findOne({ _id: req.params.id, user: req.userId });
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    const requestedLimit = Number.parseInt(req.query?.limit, 10);
    const runs = await listGenerationRuns({
      projectId: req.params.id,
      userId: req.userId,
      limit: Number.isInteger(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 50,
    });
    return res.status(200).json({ success: true, runs });
  } catch (error) {
    console.error("Get project generation runs error:", JSON.stringify({ errorCode: "GENERATION_RUN_HISTORY_UNAVAILABLE" }));
    return res.status(500).json({ success: false, message: "Could not load generation history." });
  }
};

const followUpProject = async (req, res) => {
  const generationId = randomUUID();
  const { id } = req.params;
  const instruction = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const clientMessageId = validClientRequestId(req.body?.clientMessageId).slice(0, 100);
  const clientRequestId = clientMessageId || `follow-up-${generationId}`;
  if (!isValidProjectId(id)) return res.status(400).json({ success: false, message: "Invalid project ID." });
  if (!instruction || instruction.length > FOLLOW_UP_MAX_LENGTH) {
    return res.status(400).json({ success: false, message: `A follow-up instruction between 1 and ${FOLLOW_UP_MAX_LENGTH} characters is required.` });
  }
  const followUpConfiguredBudgetMs = getGenerationBudgetMs();
  const followUpGenerationStartedAt = Date.now();
  const followUpDeadlineAt = followUpGenerationStartedAt + followUpConfiguredBudgetMs;
  const followUpStartedAt = process.hrtime.bigint();
  const diagnosticCollector = createGenerationRunCollector({
    startedAt: new Date(),
    strategy: "unknown",
  });
  let generationRunStatus = null;
  let generationRunFinalOutcome = {};
  const clientAbortController = new AbortController();
  const abortForDisconnect = () => {
    if (!res.writableEnded) clientAbortController.abort();
  };
  const onRequestAborted = () => abortForDisconnect();
  const onRequestError = (error) => {
    if (req.aborted || error?.message === "aborted") abortForDisconnect();
  };
  req.once?.("aborted", onRequestAborted);
  req.on?.("error", onRequestError);
  res.once?.("close", abortForDisconnect);
  logControllerGenerationDiagnostic({
    generationId,
    projectId: id,
    phase: "follow-up-controller-total",
    event: "start",
    strategy: "follow-up",
    configuredBudgetMs: followUpConfiguredBudgetMs,
    generationStartedAt: followUpGenerationStartedAt,
    hardDeadlineAt: followUpDeadlineAt,
    diagnosticSink: diagnosticCollector,
  });

  let claimedProject;
  let postGenerationVerification = null;
  try {
    const user = await User.findById(req.userId).select("userType");
    if (!user?.userType) return res.status(403).json({ success: false, message: "A valid user persona is required before editing a project." });
    const currentProject = await Project.findOne({ _id: id, user: req.userId });
    if (!currentProject) return res.status(404).json({ success: false, message: "Project not found." });
    const staleBefore = generationStaleBefore(followUpConfiguredBudgetMs);
    const staleGenerating = hasExpiredGeneration(currentProject, staleBefore);
    const staleMessageReference = staleGenerating
      ? getStaleFollowUpMessageReference(currentProject.conversation, currentProject.generationClientRequestId)
      : null;
    if (!["completed", "failed"].includes(currentProject.generationStatus) && !staleGenerating) {
      return res.status(409).json({ success: false, message: "Generate the project before requesting AI changes." });
    }
    if (!Array.isArray(currentProject.generatedFiles) || !currentProject.generatedFiles.length) {
      return res.status(409).json({ success: false, message: "Generate the project before requesting AI changes." });
    }
    if ((currentProject.conversation?.length || 0) + 2 > MAX_CONVERSATION_MESSAGES) {
      return res.status(413).json({ success: false, code: "CONVERSATION_LIMIT_EXCEEDED", message: "This project has reached its conversation limit. Start a new project to continue AI editing." });
    }
    if (getFollowUpFileContextBytes(currentProject.generatedFiles) > MAX_FOLLOW_UP_FILE_CONTEXT_BYTES) {
      return res.status(413).json({ success: false, code: "FOLLOW_UP_CONTEXT_TOO_LARGE", message: "This project's generated files are too large to safely prepare for another AI change." });
    }
    const userMessage = { role: "user", content: instruction, status: "pending", deliveryStatus: "sent", clientMessageId: clientRequestId };
    claimedProject = await Project.findOneAndUpdate(
      {
        _id: id,
        user: req.userId,
        $or: [
          { generationStatus: { $in: ["completed", "failed"] }, "conversation.status": { $ne: "pending" } },
          { generationStatus: "generating", generationStartedAt: { $lt: staleBefore } },
          { generationStatus: "generating", generationStartedAt: null, updatedAt: { $lt: staleBefore } },
        ],
      },
      { $set: { generationStatus: "generating", generationError: "", generationStartedAt: new Date(), generationRunId: generationId, generationClientRequestId: clientRequestId, generationCancellationRequested: false }, $push: { conversation: userMessage } },
      { new: true },
    );
    if (!claimedProject) return res.status(409).json({ success: false, code: "GENERATION_IN_PROGRESS", message: "This project is already receiving an AI change. Refresh and try again." });
    activeGenerationControllers.set(generationControllerKey(id, clientRequestId), { controller: clientAbortController, generationId });
    persistGenerationRunStart({
      collector: diagnosticCollector,
      generationId,
      projectId: id,
      userId: req.userId,
      kind: "follow-up",
    }).catch(() => false);
    if (staleMessageReference) {
      const staleMessageFilter = staleMessageReference.clientMessageId
        ? { "message.clientMessageId": staleMessageReference.clientMessageId }
        : { "message.clientMessageId": "", "message.content": staleMessageReference.legacyContent };
      await Project.updateOne(
        { _id: id, user: req.userId, generationStatus: "generating", generationRunId: generationId },
        { $set: { "conversation.$[message].status": "failed", "conversation.$[message].deliveryStatus": "failed", "conversation.$[message].error": "The previous AI change expired before completion." } },
        { arrayFilters: [{ "message.role": "user", "message.status": "pending", ...staleMessageFilter }] },
      );
    }

    const context = await runGenerationPhase({ generationId, phase: "follow-up-context-construction", deadlineAt: followUpDeadlineAt, diagnosticSink: diagnosticCollector }, () => buildProjectGenerationContext(claimedProject, {
      userType: user.userType,
      existingGeneratedFiles: claimedProject.generatedFiles,
      ...(claimedProject.designArtifact ? { designArtifact: claimedProject.designArtifact } : {}),
      ...(claimedProject.layoutIslands && typeof claimedProject.layoutIslands === "object" ? { layoutIslands: claimedProject.layoutIslands } : {}),
      conversation: claimedProject.conversation.slice(-MAX_FOLLOW_UP_CONTEXT_MESSAGES),
      followUpInstruction: instruction,
    }));
    const result = await generateProject(context, { generationId, deadlineAt: followUpDeadlineAt, signal: clientAbortController.signal, isFollowUp: true, diagnosticSink: diagnosticCollector });
    if (clientAbortController.signal.aborted) {
      throw new ProjectGenerationError("Generation was cancelled because the client disconnected.", "GENERATION_CANCELLED", { generationId, stage: "provider-network" });
    }
    validateFollowUpFilePreservation(claimedProject.generatedFiles, result.generatedFiles);
    generationStage = "follow-up-frontend-buildability";
    await runGenerationPhase({ generationId, phase: "frontend-buildability", deadlineAt: followUpDeadlineAt, diagnosticSink: diagnosticCollector }, () => checkFrontendBuildability(result.generatedFiles, {
      frontendEntrypoint: result.generationMetadata?.entrypoints?.frontend,
      deadlineAt: followUpDeadlineAt,
      signal: clientAbortController.signal,
      diagnosticSink: diagnosticCollector,
    }));
    const followUpLayoutIslands = resolveFollowUpLayoutIslands(claimedProject.layoutIslands, result);
    const assistantMessage = {
      role: "assistant",
      content: `${followUpCompletionSummary(result.requestVerification, result.generatedFiles.length)} ${FOLLOW_UP_RESPONSE_GUIDANCE[user.userType] || FOLLOW_UP_RESPONSE_GUIDANCE["non-technical"]}`,
      status: "completed",
    };
    const verification = requestVerificationResponse(result.requestVerification);
    const acceptedDesignArtifact = normalizePersistedDesignArtifact({ value: result.designArtifact, context });
    assertPersistenceDeadline(followUpDeadlineAt, generationId, "follow-up-project-persistence");
    const completedConversation = buildCompletedFollowUpConversation(
      claimedProject.conversation,
      clientRequestId,
      assistantMessage,
      staleMessageReference,
    );
    let persistedProject;
    try {
      if (clientAbortController.signal.aborted) {
        throw new ProjectGenerationError("Generation was cancelled because the client disconnected.", "GENERATION_CANCELLED", { generationId, stage: "follow-up-project-persistence" });
      }
      assertPersistenceDeadline(followUpDeadlineAt, generationId, "follow-up-project-persistence");
      persistedProject = await runGenerationPhase({ generationId, phase: "follow-up-project-persistence", deadlineAt: followUpDeadlineAt, diagnosticSink: diagnosticCollector }, () => {
        assertPersistenceDeadline(followUpDeadlineAt, generationId, "follow-up-project-persistence");
        return Project.findOneAndUpdate(
          { _id: id, user: req.userId, generationStatus: "generating", generationRunId: generationId, generationCancellationRequested: { $ne: true } },
          { $set: { generatedFiles: result.generatedFiles, layoutIslands: followUpLayoutIslands, projectName: result.projectName, generationStatus: "completed", generationError: "", generationStartedAt: null, generationRunId: "", generationClientRequestId: "", generationCancellationRequested: false, conversation: completedConversation, ...(acceptedDesignArtifact ? { designArtifact: acceptedDesignArtifact } : {}) } },
          { new: true },
        );
      });
    } catch (error) {
      if (error instanceof ProjectGenerationError) throw error;
      throw new ProjectGenerationError(
        "The generated changes could not be saved. The previous project remains unchanged.",
        "FOLLOW_UP_PERSISTENCE_FAILED",
        { generationId, phase: "follow-up-project-persistence" },
      );
    }
    if (!persistedProject) {
      generationRunStatus = "superseded";
      generationRunFinalOutcome = { errorCode: "GENERATION_SUPERSEDED", phase: "follow-up-project-persistence" };
      return res.status(409).json({ success: false, code: "GENERATION_SUPERSEDED", message: "A newer generation attempt replaced this one. Refresh the project before retrying." });
    }
    postGenerationVerification = {
      projectId: id,
      userId: req.userId,
      generationId,
      generatedFilesHash: hashGeneratedFiles(persistedProject.generatedFiles),
    };
    generationRunStatus = "completed";
    return res.status(200).json({ success: true, project: persistedProject, message: assistantMessage, deliveryStatus: "sent", taskStatus: "completed", verification });
  } catch (error) {
    const failure = getGenerationFailureResponse(error);
    if (claimedProject) {
      try {
        await Project.updateOne(
          { _id: id, user: req.userId, generationStatus: "generating", generationRunId: generationId },
          { $set: { generationStatus: "failed", generationError: failure.message, generationStartedAt: null, generationRunId: "", generationClientRequestId: "", generationCancellationRequested: false, "conversation.$[message].status": "failed", "conversation.$[message].deliveryStatus": "sent", "conversation.$[message].error": failure.message } },
          { arrayFilters: [{ "message.role": "user", "message.clientMessageId": clientRequestId, "message.status": "pending" }] },
        );
      } catch (persistError) {
        console.error("Unable to persist failed follow-up status:", persistError.message);
      }
    }
    generationRunStatus = error?.code === "GENERATION_CANCELLED" ? "cancelled" : "failed";
    generationRunFinalOutcome = generationRunOutcome(error, "follow-up-generation");
    console.error("Project follow-up failed:", error.message);
    return res.status(failure.status).json({ success: false, code: failure.code, requestId: generationId, message: failure.message, deliveryStatus: claimedProject ? "sent" : "failed", taskStatus: failure.code === "GENERATION_CANCELLED" ? "cancelled" : "failed" });
  } finally {
    logControllerGenerationDiagnostic({
      generationId,
      projectId: id,
      phase: "follow-up-controller-total",
      event: "end",
      durationMs: Math.max(0, Math.round(Number(process.hrtime.bigint() - followUpStartedAt) / 1e6)),
      configuredBudgetMs: followUpConfiguredBudgetMs,
      generationStartedAt: followUpGenerationStartedAt,
      hardDeadlineAt: followUpDeadlineAt,
      strategy: "follow-up",
      outcome: res.statusCode >= 400 ? "failure" : "success",
      diagnosticSink: diagnosticCollector,
    });
    if (claimedProject && generationRunStatus) {
      const terminalPersistence = persistGenerationRunTerminalBestEffort({
        collector: diagnosticCollector,
        generationId,
        projectId: id,
        userId: req.userId,
        kind: "follow-up",
        status: generationRunStatus,
        finalOutcome: generationRunFinalOutcome,
      });
      if (postGenerationVerification && generationRunStatus === "completed") {
        Promise.resolve(terminalPersistence).then(() => {
          try {
            schedulePostGenerationVerification(postGenerationVerification);
          } catch {
            // Advisory browser verification must never affect successful persistence.
          }
        }).catch(() => {});
      }
    }
    req.off?.("aborted", onRequestAborted);
    req.off?.("error", onRequestError);
    res.off?.("close", abortForDisconnect);
    const activeController = activeGenerationControllers.get(generationControllerKey(id, clientRequestId));
    if (activeController?.generationId === generationId) activeGenerationControllers.delete(generationControllerKey(id, clientRequestId));
  }
};

const cancelProjectGeneration = async (req, res) => {
  const { id } = req.params;
  const clientRequestId = validClientRequestId(req.body?.clientRequestId);
  if (!isValidProjectId(id)) return res.status(400).json({ success: false, message: "Invalid project ID." });
  if (!clientRequestId) return res.status(400).json({ success: false, message: "A valid generation request ID is required." });

  try {
    const cancelledProject = await Project.findOneAndUpdate(
      {
        _id: id,
        user: req.userId,
        generationStatus: "generating",
        generationClientRequestId: clientRequestId,
      },
      { $set: { generationCancellationRequested: true } },
      { new: true },
    );
    if (cancelledProject) {
      // Between hosted requests there is no worker to observe cancellation.
      // Revoking the lease also prevents any in-flight batch from committing.
      if (process.env.VERCEL) {
        await Project.updateOne({
          _id: id, user: req.userId, generationRunId: cancelledProject.generationRunId,
          generationStatus: "generating", generationCancellationRequested: true,
          generationCheckpoint: { $exists: true },
        }, {
          $unset: { generationCheckpoint: 1 },
          $set: { generationStatus: "failed", generationError: "Generation cancelled.",
            generationStartedAt: null, generationRunId: "", generationClientRequestId: "", generationCancellationRequested: false },
        });
      }
      activeGenerationControllers.get(generationControllerKey(id, clientRequestId))?.controller?.abort();
      return res.status(202).json({ success: true, clientRequestId, taskStatus: "cancelling" });
    }

    const project = await Project.findOne({ _id: id, user: req.userId });
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    return res.status(409).json({
      success: false,
      code: "GENERATION_NOT_ACTIVE",
      taskStatus: project.generationStatus === "completed" ? "completed" : "failed",
      message: "That generation is no longer active. Refresh the workspace for the latest project state.",
    });
  } catch (error) {
    console.error("Cancel project generation error:", JSON.stringify({ errorCode: "GENERATION_CANCEL_FAILED" }));
    return res.status(500).json({ success: false, code: "GENERATION_CANCEL_FAILED", message: "The active generation could not be stopped. Refresh and try again." });
  }
};

const exportProject = async (req, res) => {
  try {
    const projectId = req.params.id;
    if (!isValidProjectId(projectId)) {
      return res.status(400).json({ success: false, message: "Invalid project ID." });
    }
    const project = await Project.findOne({ _id: projectId, user: req.userId });
    if (!project) {
      return res.status(404).json({ success: false, message: "Project not found." });
    }
    if (project.generationStatus !== "completed" || !Array.isArray(project.generatedFiles) || !project.generatedFiles.length) {
      return res.status(409).json({ success: false, message: "This project has no completed files to export." });
    }

    const entries = [];
    const paths = new Set();
    for (const file of project.generatedFiles) {
      const checked = validateGeneratedPath(file?.path);
      const contentType = typeof file?.content;
      if (!checked.valid || contentType !== "string") {
        const failures = [];
        if (!checked.valid) {
          failures.push(`path validation failed (${checked.error.code}): ${checked.error.message}`);
        }
        if (contentType !== "string") {
          failures.push(`content must be a string (received ${contentType})`);
        }
        return res.status(422).json({ success: false, message: "Project contains an invalid generated file." });
      }
      if (paths.has(checked.normalizedPath)) {
        return res.status(422).json({ success: false, message: "Project contains duplicate generated file paths." });
      }
      paths.add(checked.normalizedPath);
      entries.push({ name: checked.normalizedPath, content: Buffer.from(file.content, "utf8") });
    }

    // Match frontendBuildabilityService's automatic JSX runtime in standalone Vite exports.
    const manifest = entries.find((entry) => entry.name === "frontend/package.json");
    if (manifest && !entries.some((entry) => /^frontend\/vite\.config\.[cm]?[jt]s$/i.test(entry.name))) {
      let pkg;
      try {
        pkg = JSON.parse(manifest.content.toString("utf8"));
      } catch {
        // Preserve legacy exports with a non-JSON manifest.
      }
      if (pkg?.dependencies?.react && (pkg.devDependencies?.vite || pkg.dependencies.vite)) {
        entries.push({
          name: "frontend/vite.config.mjs",
          content: Buffer.from('export default { esbuild: { jsx: "automatic" } };\n'),
        });
      }
    }

    // Visual editor changes are stored separately from source edits. Carry the
    // saved design into the exported Vite app and apply it to the matching route.
    if (project.editorDesign?.pages && Object.keys(project.editorDesign.pages).length) {
      const designJsonPath = "frontend/public/devpilot-editor-design.json";
      const designScriptPath = "frontend/public/devpilot-editor-design.js";
      if (paths.has(designJsonPath) || paths.has(designScriptPath)) {
        return res.status(422).json({ success: false, message: "Project uses a reserved path needed to export saved visual editor changes." });
      }
      const htmlEntry = entries.find((entry) => entry.name === "frontend/index.html");
      if (htmlEntry) {
        const html = htmlEntry.content.toString("utf8");
        if (!/<\/body\s*>/i.test(html)) {
          return res.status(422).json({ success: false, message: "Project HTML is missing a body element required to export saved visual changes." });
        }
        htmlEntry.content = Buffer.from(html.replace(/<\/body\s*>/i, '<script src="/devpilot-editor-design.js" defer></script></body>'), "utf8");
      }
      entries.push({ name: designJsonPath, content: Buffer.from(JSON.stringify(project.editorDesign), "utf8") });
      entries.push({ name: designScriptPath, content: Buffer.from(`(function(){
var scriptUrl=document.currentScript&&document.currentScript.src;
if(!scriptUrl)return;
fetch(new URL("./devpilot-editor-design.json",scriptUrl)).then(function(response){if(!response.ok)throw new Error("Saved editor data unavailable");return response.json()}).then(function(design){
function fingerprintMatches(node,fingerprint){return node&&fingerprint&&node.tagName.toLowerCase()===fingerprint.tagName&&String(node.id||'')===String(fingerprint.id||'')&&(!fingerprint.classNames||String(node.className&&node.className.baseVal||node.className||'')===fingerprint.classNames)}
function uniqueLayoutNode(selector){var matches=document.querySelectorAll(selector);return matches.length===1?matches[0]:null}
function apply(){var page=design&&design.pages&&design.pages[window.location.pathname];if(!page||!page.elements)return;var layouts=[],groups={};Object.keys(page.elements).forEach(function(selector){try{var node=document.querySelector(selector);if(!node)return;var value=page.elements[selector]||{};var styles=value.styles||{};Object.keys(styles).forEach(function(key){node.style[key]=String(styles[key])});if(value.layout){layouts.push(value.layout);(groups[value.layout.parentSelector]||(groups[value.layout.parentSelector]=[])).push(value.layout)}if(typeof value.content==="string"&&node.textContent!==value.content)node.textContent=value.content;if(node.tagName==="IMG"&&value.image){if(typeof value.image.src==="string")node.setAttribute("src",value.image.src);if(typeof value.image.alt==="string")node.setAttribute("alt",value.image.alt)}}catch(_){}});Object.keys(groups).forEach(function(parentSelector){try{var parent=uniqueLayoutNode(parentSelector),group=groups[parentSelector],orders={};var parentStyle=parent&&getComputedStyle(parent);if(!parent||group.length!==parent.children.length||(parentStyle.display!=="flex"&&parentStyle.display!=="inline-flex"&&parentStyle.display!=="grid")||(parentStyle.display==="grid"&&(parentStyle.gridColumnStart!=="auto"||parentStyle.gridColumnEnd!=="auto"||parentStyle.gridRowStart!=="auto"||parentStyle.gridRowEnd!=="auto")))return;for(var i=0;i<group.length;i++){var layout=group[i],node=uniqueLayoutNode(layout.elementSelector);if(orders[layout.order]||!node||node.parentElement!==parent||!fingerprintMatches(node,layout.elementFingerprint)||!fingerprintMatches(parent,layout.parentFingerprint))return;orders[layout.order]=true}group.forEach(function(layout){uniqueLayoutNode(layout.elementSelector).style.order=String(layout.order)})}catch(_){}})}
var queued=false;function schedule(){if(queued)return;queued=true;requestAnimationFrame(function(){queued=false;apply()})}
new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true});window.addEventListener("popstate",schedule);window.addEventListener("hashchange",schedule);schedule();
}).catch(function(error){console.error("Could not apply saved DevPilot editor changes:",error)})
})();\n`, "utf8") });
    }

    const filename = `${String(project.projectName || "devpilot-project")
      .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 80) || "devpilot-project"}.zip`;
    res.status(200);
    res.set({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename=\"${filename}\"`,
      "Cache-Control": "no-store",
    });
    const { ZipArchive } = await import("archiver");
    const archive = new ZipArchive({ zlib: { level: 9 } });
    archive.on("warning", (error) => {
      if (error.code !== "ENOENT") res.destroy(error);
    });
    archive.on("error", (error) => {
      console.error("Project export archive error:", error.message);
      if (!res.headersSent) res.status(500).json({ success: false, message: "Could not create project ZIP." });
      else res.destroy(error);
    });
    archive.pipe(res);
    entries.forEach((entry) => archive.append(entry.content, { name: entry.name }));
    await archive.finalize();
    return undefined;
  } catch (error) {
    console.error("Export project error:", error);
    if (!res.headersSent) return res.status(500).json({ success: false, message: "Could not export project." });
    return res.destroy(error);
  }
};

module.exports = {
  canEditGeneratedFiles,
  canUseVisualEditor,
  getFollowUpFileContextBytes,
  buildCompletedFollowUpConversation,
  validateFollowUpFilePreservation,
  createProject,
  getProjects,
  getProject,
  updateEditor,
  moveLayoutElement,
  updateProject,
  deleteProject,
  generateProjectForUser,
  exportProject,
  getProjectConversation,
  getProjectGenerationRuns,
  followUpProject,
  cancelProjectGeneration,
};
