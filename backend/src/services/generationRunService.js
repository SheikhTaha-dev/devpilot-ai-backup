const mongoose = require("mongoose");

const GenerationRun = require("../models/GenerationRun");
const {
  sanitizeAssetUsageDiagnostics,
  sanitizeGenerationMetadata,
  sanitizeUnknownFileDependencyDiagnostics,
} = require("./generationDiagnostics");

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 128;
const MAX_DOCUMENT_BYTES = 256 * 1024;
// Existing staged estimates reach 402,945 ms; retain headroom while keeping
// budget fields bounded well below the GenerationRun document-size limit.
const MAX_BUDGET_DIAGNOSTIC_MS = 1700000;
// Stage B payload measurements are numeric diagnostics only. Keep enough room
// for the largest bounded manifest/context observed in practice without
// allowing them to approach the GenerationRun document-size limit.
const MAX_STAGED_DIAGNOSTIC_BYTES = 10000000;
const MAX_STAGED_DIAGNOSTIC_COUNT = 1000;
const MAX_STAGED_OUTPUT_TOKEN_LIMIT = 100000;
const MAX_STAGED_WORKLOAD_UNITS = 10000;
const MAX_PROVIDER_USAGE_TOKENS = 10000000;
const MAX_PROVIDER_USAGE_TOTAL_TOKENS = 1000000000;
const MAX_STAGED_WORKLOAD_CATEGORIES = 12;
const STAGED_WORKLOAD_CATEGORIES = new Set([
  "configuration",
  "documentation",
  "backend",
  "stylesheet",
  "application-shell",
  "page",
  "component",
  "frontend-source",
  "project-support",
  "other",
]);
const STAGED_LATENCY_ESTIMATE_SOURCES = new Set([
  "completed-and-timeout-evidence",
  "completed-observation",
  "timeout-lower-bound",
  "cold-start-baseline",
]);
const GENERATION_SCOPES = new Set(["frontend-only", "mern", "unknown"]);
const MAX_ISSUE_CODES = 20;
const MAX_FILES = 20;
const MAX_FEATURE_OBLIGATION_SUMMARY_FEATURES = 32;
const MAX_FEATURE_OBLIGATION_SUMMARY_COUNT = 32;
const MAX_FEATURE_OBLIGATION_SUMMARY_AMBIGUITIES = 24;
const MAX_STAGED_DESIGN_PLAN_SUMMARY_FINDINGS = 24;
const MAX_STAGED_MANIFEST_CORRECTION_ATTEMPTS = 1;
const MAX_STAGED_MANIFEST_CORRECTION_SUMMARY = 320;
const MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES = 64;
const MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS = 12;
// The summary's independent bounds (12 items, 80-character page labels and
// 160-character paths/dependency names) keep its serialized form below the
// 12 KB diagnostic target. There is therefore no separate byte-truncation
// branch: the bounded fields are the authoritative size protection.
const MAX_VERIFICATION_VIEWPORTS = 2;
const MAX_VERIFICATION_ISSUE_CODES = 8;

const EVENT_KINDS = new Set(["stage", "provider", "batch", "validation", "budget", "controller"]);
const OUTCOMES = new Set(["success", "failure", "budget-exhausted", "cancelled", "refused", "partial", "unknown"]);
const FEATURE_OBLIGATION_STATUSES = new Set(["proven", "partial", "inconclusive"]);
const FEATURE_OBLIGATION_BACKEND_STATUSES = new Set(["matched", "missing", "method_mismatch", "inconclusive", "not_required"]);
const FEATURE_RESOLUTION_STATUSES = new Set(["unresolved", "ambiguous"]);
const ERROR_CATEGORIES = new Set([
  "timeout",
  "token_limit",
  "incomplete_response",
  "network_error",
  "http_error",
  "provider_error",
  "provider_failure",
  "execution_budget_exhausted",
  "cancelled",
  "malformed_response",
  "provider_call_limit",
]);
const FINISH_REASONS = new Set(["stop", "length", "content_filter", "tool_calls", "function_call"]);

function safeLabel(value, max = 80) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value)
    ? value.slice(0, max)
    : null;
}

function safeGenerationScope(value) {
  return GENERATION_SCOPES.has(value) ? value : "unknown";
}

function safeNumber(value, { min = -300000, max = 300000, integer = false } = {}) {
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return integer ? Math.round(value) : value;
}

function safeBudgetNumber(value) {
  return safeNumber(value, { min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, integer: true });
}

function safeDiagnosticDuration(value) {
  return safeNumber(value, { min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, integer: true });
}

function safeDiagnosticRemainingBudget(value) {
  return safeNumber(value, { min: -MAX_BUDGET_DIAGNOSTIC_MS, max: MAX_BUDGET_DIAGNOSTIC_MS, integer: true });
}

function sanitizeProviderUsage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const boundedTokens = (candidate) => Number.isSafeInteger(candidate)
    && candidate >= 0
    && candidate <= MAX_PROVIDER_USAGE_TOKENS
    ? candidate
    : null;
  const usage = {
    promptTokens: boundedTokens(value.promptTokens),
    completionTokens: boundedTokens(value.completionTokens),
    totalTokens: boundedTokens(value.totalTokens),
    cachedPromptTokens: boundedTokens(value.cachedPromptTokens),
  };
  return Object.values(usage).some((candidate) => candidate !== null) ? usage : null;
}

function sanitizeWorkloadCategories(event = {}) {
  const source = Array.isArray(event.workloadCategories)
    ? event.workloadCategories
    : Array.isArray(event.filePurposeClassifications)
      ? event.filePurposeClassifications.map((item) => item?.category)
      : [];
  return [...new Set(source
    .filter((category) => typeof category === "string" && STAGED_WORKLOAD_CATEGORIES.has(category.trim()))
    .map((category) => category.trim()))].slice(0, MAX_STAGED_WORKLOAD_CATEGORIES);
}

function safeBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

function safeHash(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;
}

function safeTimestamp(value) {
  const timestamp = value instanceof Date ? value : new Date(value);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

function sanitizeVerificationViewport(value = {}) {
  const outcome = ["passed", "advisory", "inconclusive"].includes(value.outcome) ? value.outcome : "inconclusive";
  const issueCodes = sanitizeGenerationMetadata({ issueCodes: value.issueCodes }).issueCodes
    .slice(0, MAX_VERIFICATION_ISSUE_CODES);
  const name = typeof value.name === "string" && /^[A-Za-z0-9 _-]{1,24}$/.test(value.name)
    ? value.name
    : "Unknown";
  return { name, outcome, issueCodes };
}

function sanitizeBrowserVerification(event = {}) {
  const viewports = (Array.isArray(event.verificationViewports) ? event.verificationViewports : [])
    .slice(0, MAX_VERIFICATION_VIEWPORTS)
    .map(sanitizeVerificationViewport);
  return {
    verificationVersion: safeNumber(event.verificationVersion, { min: 1, max: 10, integer: true }),
    verificationGenerationId: safeLabel(event.verificationGenerationId, 80),
    generatedFilesHash: safeHash(event.generatedFilesHash),
    verifiedAt: safeTimestamp(event.verifiedAt),
    verificationOutcome: ["passed", "advisory", "inconclusive"].includes(event.verificationOutcome)
      ? event.verificationOutcome
      : null,
    verificationViewports: viewports,
  };
}

function boundedDiagnosticInteger(value, max) {
  if (!Number.isFinite(value)) return null;
  return Math.min(max, Math.max(0, Math.round(value)));
}

function sanitizeFeatureText(value) {
  if (typeof value !== "string") return null;
  const normalized = value.split(/[\r\n]/, 1)[0]
    .replace(/\b(?:bearer|token|password|secret|api[_-]?key)\s*[:=]?\s*\S+/gi, "[redacted]")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? normalized.slice(0, 160) : null;
}

function sanitizeFeatureResolutionIssues(value) {
  return (Array.isArray(value) ? value : [])
    .slice(0, MAX_FEATURE_OBLIGATION_SUMMARY_FEATURES)
    .map((issue) => {
      const featureId = safeLabel(issue?.featureId, 64);
      const resolutionStatus = FEATURE_RESOLUTION_STATUSES.has(issue?.resolutionStatus) ? issue.resolutionStatus : null;
      if (!featureId || !resolutionStatus) return null;
      const unresolvedPaths = (Array.isArray(issue?.unresolvedPaths) ? issue.unresolvedPaths : [])
        .map(sanitizeFeatureText)
        .filter(Boolean)
        .slice(0, 8);
      const ambiguityCodes = [...new Set((Array.isArray(issue?.ambiguityCodes) ? issue.ambiguityCodes : [])
        .filter((code) => typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)))].slice(0, 8);
      return {
        featureId,
        featureName: sanitizeFeatureText(issue?.featureName),
        resolutionStatus,
        unresolvedPaths,
        ambiguityCodes,
      };
    })
    .filter(Boolean);
}

function sanitizeFeatureObligationSummary(event = {}) {
  const statusCounts = {};
  if (event.statusCounts && typeof event.statusCounts === "object" && !Array.isArray(event.statusCounts)) {
    for (const status of FEATURE_OBLIGATION_STATUSES) {
      if (!Object.prototype.hasOwnProperty.call(event.statusCounts, status)) continue;
      const count = boundedDiagnosticInteger(event.statusCounts[status], MAX_FEATURE_OBLIGATION_SUMMARY_COUNT);
      if (count !== null) statusCounts[status] = count;
    }
  }
  const featureStatuses = (Array.isArray(event.featureStatuses) ? event.featureStatuses : [])
    .slice(0, MAX_FEATURE_OBLIGATION_SUMMARY_FEATURES)
    .map((feature) => {
      const featureId = safeLabel(feature?.featureId, 64);
      const status = FEATURE_OBLIGATION_STATUSES.has(feature?.status) ? feature.status : null;
      if (!featureId || !status) return null;
      const backendStatus = FEATURE_OBLIGATION_BACKEND_STATUSES.has(feature?.backendStatus)
        ? feature.backendStatus
        : null;
      return { featureId, status, backendStatus };
    })
    .filter(Boolean);
  return {
    featureCount: boundedDiagnosticInteger(event.featureCount, MAX_FEATURE_OBLIGATION_SUMMARY_FEATURES),
    statusCounts,
    ambiguityCount: boundedDiagnosticInteger(event.ambiguityCount, MAX_FEATURE_OBLIGATION_SUMMARY_AMBIGUITIES),
    featureStatuses,
    featureResolutionIssues: sanitizeFeatureResolutionIssues(event.featureResolutionIssues),
  };
}

function sanitizeStagedDesignPlanSummary(event = {}) {
  const boundedFindings = (value) => (Array.isArray(value) ? value : [])
    .slice(0, MAX_STAGED_DESIGN_PLAN_SUMMARY_FINDINGS)
    .map((finding) => {
      if (typeof finding !== "string") return null;
      const normalized = finding
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/https?:\/\/\S+/gi, "[url]")
        .replace(/[^A-Za-z0-9_.:-]+/g, "_")
        .trim();
      return normalized && normalized.length <= 128 ? normalized : null;
    })
    .filter(Boolean);
  return {
    evaluatorValid: safeBoolean(event.evaluatorValid),
    pageCount: boundedDiagnosticInteger(event.pageCount, 32),
    handoffCount: boundedDiagnosticInteger(event.handoffCount, 32),
    blockingFindings: boundedFindings(event.blockingFindings),
    advisoryFindings: boundedFindings(event.advisoryFindings),
  };
}

function sanitizeManifestSummaryPage(value) {
  if (typeof value !== "string") return null;
  const normalized = value.split(/[\r\n]/, 1)[0]
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? normalized.slice(0, 80) : null;
}

function sanitizeManifestSummaryPaths(values) {
  return sanitizeGenerationMetadata({ affectedFiles: values })
    .affectedFiles
    .slice(0, MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS);
}

function sanitizeManifestSummaryDependencies(values) {
  return sanitizeUnknownFileDependencyDiagnostics((Array.isArray(values) ? values : [])
    .slice(0, MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS)
    .map((dependency) => ({
      path: "frontend/src/manifest-dependency.js",
      dependency,
    })))
    .map((entry) => entry.dependency)
    .slice(0, MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS);
}

function sanitizeManifestOwnershipSummary(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const boundedCount = (candidate) => safeNumber(candidate, {
    min: 0,
    max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES,
    integer: true,
  });
  const roleCounts = value.roleCounts && typeof value.roleCounts === "object" && !Array.isArray(value.roleCounts)
    ? {
      page: boundedCount(value.roleCounts.page),
      shared: boundedCount(value.roleCounts.shared),
      invalid: boundedCount(value.roleCounts.invalid),
    }
    : { page: null, shared: null, invalid: null };
  const requestedPageCoverage = (Array.isArray(value.requestedPageCoverage) ? value.requestedPageCoverage : [])
    .slice(0, MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS)
    .map((entry) => ({
      page: sanitizeManifestSummaryPage(entry?.page),
      pageOwnerCount: boundedCount(entry?.pageOwnerCount),
    }))
    .filter((entry) => entry.page);
  const safeSummary = {
    ownershipEntryCount: boundedCount(value.ownershipEntryCount),
    ownershipEntriesTruncated: safeBoolean(value.ownershipEntriesTruncated),
    roleCounts,
    requestedPageCoverage,
    missingRequestedPages: [...new Set((Array.isArray(value.missingRequestedPages) ? value.missingRequestedPages : [])
      .slice(0, MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS)
      .map(sanitizeManifestSummaryPage)
      .filter(Boolean))],
    declaredOwnershipPathCount: boundedCount(value.declaredOwnershipPathCount),
    undeclaredOwnershipPathCount: boundedCount(value.undeclaredOwnershipPathCount),
    undeclaredOwnershipPaths: sanitizeManifestSummaryPaths(value.undeclaredOwnershipPaths),
    backendPathCount: boundedCount(value.backendPathCount),
    backendPaths: sanitizeManifestSummaryPaths(value.backendPaths),
    backendEntrypointPresent: safeBoolean(value.backendEntrypointPresent),
    backendDependenciesPresent: safeBoolean(value.backendDependenciesPresent),
    backendDependencyNames: sanitizeManifestSummaryDependencies(value.backendDependencyNames),
    backendStackDeclarationCount: boundedCount(value.backendStackDeclarationCount),
    // Retain the optional field for compatibility with already-shaped
    // summaries; current independent bounds make byte truncation unnecessary.
    summaryTruncated: false,
  };
  return safeSummary;
}

function sanitizeStagedManifestCorrectionSummary(event = {}, issueCodes = []) {
  const disposition = ["accepted", "corrected-accepted", "corrected-invalid", "correction-failed"].includes(event.manifestDisposition)
    ? event.manifestDisposition
    : null;
  const issueSummary = issueCodes.length
    ? issueCodes.join(", ").slice(0, MAX_STAGED_MANIFEST_CORRECTION_SUMMARY)
    : null;
  return {
    correctionRequired: safeBoolean(event.correctionRequired),
    correctionAttemptCount: safeNumber(event.correctionAttemptCount, {
      min: 0,
      max: MAX_STAGED_MANIFEST_CORRECTION_ATTEMPTS,
      integer: true,
    }),
    correctionRevalidated: safeBoolean(event.correctionRevalidated),
    revalidatedIssueCodes: typeof event.correctionRevalidated === "boolean" && Array.isArray(event.revalidatedIssueCodes)
      ? sanitizeGenerationMetadata({ issueCodes: event.revalidatedIssueCodes }).issueCodes
      : null,
    manifestDisposition: disposition,
    correctionIssueSummary: issueSummary,
    unknownFileDependencyDiagnostics: sanitizeUnknownFileDependencyDiagnostics(event.unknownFileDependencyDiagnostics),
  };
}

function normalizeErrorCategory(value) {
  return ERROR_CATEGORIES.has(value) ? value : null;
}

function normalizeFinishReason(value) {
  return FINISH_REASONS.has(value) ? value : (value == null ? null : "unknown");
}

function sanitizeFinalOutcome(value = {}) {
  return {
    errorCode: safeLabel(value.errorCode, 80),
    phase: safeLabel(value.phase, 64),
    ...sanitizeGenerationMetadata(value),
  };
}

function sanitizeEvent(event = {}) {
  const inferredKind = event.scope === "provider-attempt"
    ? "provider"
    : event.scope === "staged-file-request"
      || event.scope === "staged-file-workflow"
      || event.scope === "staged-whole-workflow"
      ? "budget"
      : event.scope === "controller"
        ? "controller"
        : /validation|quality|repair/i.test(String(event.phase || ""))
          ? "validation"
          : "stage";
  const kind = EVENT_KINDS.has(event.kind) ? event.kind : inferredKind;
  const diagnosticFiles = Array.isArray(event.files)
    ? event.files.map((file) => typeof file === "string" ? file : file?.path)
    : event.files;
  const sanitizedMetadata = sanitizeGenerationMetadata({
    issueCodes: event.issueCodes,
    affectedFiles: diagnosticFiles,
    validationDiagnostics: event.validationDiagnostics,
  });
  const issueCodes = sanitizedMetadata.issueCodes.slice(0, MAX_ISSUE_CODES);
  const files = sanitizedMetadata.affectedFiles.slice(0, 8);
  const hasValidationDiagnostics = Array.isArray(event.validationDiagnostics);
  const hasFeatureObligationSummary = ["featureCount", "statusCounts", "ambiguityCount", "featureStatuses", "featureResolutionIssues"]
    .some((field) => Object.prototype.hasOwnProperty.call(event, field));
  const hasStagedDesignPlanSummary = event.phase === "staged-design-plan"
    && event.event === "summary"
    && event.scope === "staged-design-plan";
  const hasStagedManifestCorrectionSummary = event.event === "staged-manifest-correction"
    && event.scope === "staged-manifest-validation";
  const hasStagedManifestResponseShape = event.event === "staged-manifest-response-shape"
    && event.scope === "provider-response";
  const manifestOwnershipSummary = hasStagedManifestResponseShape
    ? sanitizeManifestOwnershipSummary(event.manifestOwnershipSummary)
    : null;
  const hasBrowserVerificationSummary = event.phase === "browser-verification"
    && event.scope === "browser-verification";
  const isBudgetAdmission = kind === "budget";
  const safeRemainingMs = event.remainingMs === undefined
    ? null
    : safeBudgetNumber(event.remainingMs);
  const persistedRemainingBudgetMs = safeRemainingMs === null
    ? safeDiagnosticRemainingBudget(event.remainingBudgetMs)
    : safeRemainingMs;
  const isProviderAttemptEnd = event.scope === "provider-attempt" && event.event === "end";
  return {
    kind,
    phase: safeLabel(event.phase, 64),
    event: safeLabel(event.event, 64),
    scope: safeLabel(event.scope, 64),
    outcome: OUTCOMES.has(event.outcome) ? event.outcome : (event.outcome == null ? null : "unknown"),
    durationMs: safeDiagnosticDuration(event.durationMs),
    generationStartedAt: safeTimestamp(event.generationStartedAt),
    hardDeadlineAt: safeTimestamp(event.hardDeadlineAt),
    // remainingMs is the in-memory budget name; remainingBudgetMs is the
    // existing persisted field retained for backward compatibility.
    remainingBudgetMs: persistedRemainingBudgetMs,
    remainingBudgetBeforeMs: safeDiagnosticRemainingBudget(event.remainingBudgetBeforeMs),
    remainingBudgetAfterMs: safeDiagnosticRemainingBudget(event.remainingBudgetAfterMs),
    configuredBudgetMs: safeBudgetNumber(event.configuredBudgetMs),
    requiredBudgetMs: safeNumber(event.requiredBudgetMs ?? event.totalRequiredBudgetMs, { min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS }),
    budgetShortfallMs: safeNumber(event.budgetShortfallMs, { min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS }),
    reservationBeforeMs: safeNumber(event.reservationBeforeMs, { min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, integer: true }),
    reservationAfterMs: safeNumber(event.reservationAfterMs, { min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, integer: true }),
    batchIndex: safeNumber(event.batchIndex ?? event.currentBatchIndex, { min: 0, max: 1000, integer: true }),
    recoveryDepth: safeNumber(event.recoveryDepth, { min: 0, max: 1000, integer: true }),
    requestedFileCount: safeNumber(event.requestedFileCount, { min: 0, max: 1000, integer: true }),
    unattributedFileCount: safeNumber(event.unattributedFileCount, { min: 0, max: MAX_STAGED_DIAGNOSTIC_COUNT, integer: true }),
    acceptedManifestFileCount: safeNumber(event.acceptedManifestFileCount, { min: 0, max: MAX_STAGED_DIAGNOSTIC_COUNT, integer: true }),
    plannedBatchCount: safeNumber(event.plannedBatchCount, { min: 0, max: MAX_STAGED_DIAGNOSTIC_COUNT, integer: true }),
    manifestSerializedBytes: safeNumber(event.manifestSerializedBytes, { min: 0, max: MAX_STAGED_DIAGNOSTIC_BYTES, integer: true }),
    stageContextSerializedBytes: safeNumber(event.stageContextSerializedBytes, { min: 0, max: MAX_STAGED_DIAGNOSTIC_BYTES, integer: true }),
    completedDependencyContextBytes: safeNumber(event.completedDependencyContextBytes, { min: 0, max: MAX_STAGED_DIAGNOSTIC_BYTES, integer: true }),
    outputTokenLimit: safeNumber(event.outputTokenLimit, { min: 0, max: MAX_STAGED_OUTPUT_TOKEN_LIMIT, integer: true }),
    ...(isBudgetAdmission ? {
      estimatedCurrentRequestMs: safeBudgetNumber(event.estimatedCurrentRequestMs),
      estimatedFutureProviderWorkMs: safeBudgetNumber(event.estimatedFutureProviderWorkMs),
      plannedProviderWorkMs: safeBudgetNumber(event.plannedProviderWorkMs),
      retryAllowanceMs: safeBudgetNumber(event.retryAllowanceMs ?? event.retryReservationMs),
      existingLocalReserveMs: safeBudgetNumber(event.existingLocalReserveMs),
      remainingDownstreamReserveMs: safeBudgetNumber(event.remainingDownstreamReserveMs),
      totalRequiredBudgetMs: safeBudgetNumber(event.totalRequiredBudgetMs ?? event.requiredBudgetMs),
      workloadUnits: safeNumber(event.workloadUnits, { min: 0, max: MAX_STAGED_WORKLOAD_UNITS }),
      workloadCategories: sanitizeWorkloadCategories(event),
      latencyEstimateSource: STAGED_LATENCY_ESTIMATE_SOURCES.has(event.latencyEstimateSource)
        ? event.latencyEstimateSource
        : null,
    } : {}),
    files,
    providerAttemptIndex: safeNumber(event.providerAttemptIndex ?? event.attempt, { min: 1, max: 1000, integer: true }),
    configuredAttemptCount: safeNumber(event.configuredAttemptCount, { min: 0, max: 1000, integer: true }),
    providerCallCount: safeNumber(event.providerCallCount, { min: 0, max: 10000, integer: true }),
    model: safeLabel(event.model, 120),
    ...(isProviderAttemptEnd ? { providerUsage: sanitizeProviderUsage(event.providerUsage) } : {}),
    rawResponseCharacterCount: safeNumber(event.rawResponseCharacterCount, { min: 0, max: 10000000, integer: true }),
    finishReason: normalizeFinishReason(event.finishReason ?? event.providerFinishReason),
    responseTruncated: safeBoolean(event.responseTruncated),
    normalizedErrorCategory: normalizeErrorCategory(event.normalizedErrorCategory),
    errorCode: safeLabel(event.errorCode, 80),
    budgetFailureType: safeLabel(event.budgetFailureType, 80),
    decision: safeLabel(event.decision, 32),
    refusalReason: safeLabel(event.refusalReason || event.reason, 80),
    issueCodes,
    ...(hasValidationDiagnostics ? { validationDiagnostics: sanitizedMetadata.validationDiagnostics } : {}),
    assetUsage: sanitizeAssetUsageDiagnostics(event.assetUsage),
    ...(hasFeatureObligationSummary ? sanitizeFeatureObligationSummary(event) : {}),
    ...(hasStagedDesignPlanSummary ? sanitizeStagedDesignPlanSummary(event) : {}),
    ...(hasStagedManifestCorrectionSummary ? sanitizeStagedManifestCorrectionSummary(event, issueCodes) : {}),
    ...(manifestOwnershipSummary ? { manifestOwnershipSummary } : {}),
    ...(hasBrowserVerificationSummary ? sanitizeBrowserVerification(event) : {}),
  };
}

function aggregateProviderUsage(events = []) {
  const totals = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedPromptTokens: 0,
    measuredAttemptCount: 0,
  };
  const countedAttempts = new Set();
  for (const event of events) {
    if (event.scope !== "provider-attempt" || event.event !== "end" || !event.providerUsage) continue;
    const attemptKey = [
      event.phase || "",
      Number.isInteger(event.batchIndex) ? event.batchIndex : "",
      Number.isInteger(event.providerAttemptIndex) ? event.providerAttemptIndex : "",
      Number.isInteger(event.providerCallCount) ? event.providerCallCount : "",
    ].join("|");
    if (countedAttempts.has(attemptKey)) continue;
    countedAttempts.add(attemptKey);
    totals.measuredAttemptCount += 1;
    for (const field of ["promptTokens", "completionTokens", "totalTokens", "cachedPromptTokens"]) {
      if (Number.isInteger(event.providerUsage[field])) {
        totals[field] = Math.min(MAX_PROVIDER_USAGE_TOTAL_TOKENS, totals[field] + event.providerUsage[field]);
      }
    }
  }
  return totals.measuredAttemptCount ? totals : null;
}

function isImportantEvent(event) {
  return event.kind === "validation"
    || event.outcome === "failure"
    || event.outcome === "budget-exhausted"
    || event.outcome === "cancelled"
    || event.decision === "refused";
}

function boundedEvents(events, onDrop) {
  const bounded = [...events];
  while (bounded.length > MAX_EVENTS) {
    const removableIndex = bounded.findIndex((event) => !isImportantEvent(event));
    bounded.splice(removableIndex >= 0 ? removableIndex : 0, 1);
    onDrop();
  }
  return bounded;
}

function boundedSnapshot(snapshot) {
  const finalMetadata = sanitizeFinalOutcome(snapshot.finalOutcome || {});
  const collector = createGenerationRunCollector(snapshot.metadata || {});
  for (const event of snapshot.events || []) collector.record(event);
  const result = collector.snapshot({
    status: snapshot.status,
    endedAt: snapshot.endedAt,
    finalOutcome: finalMetadata,
  });
  result.summary.droppedEventCount += Number.isInteger(snapshot.droppedEventCount)
    ? snapshot.droppedEventCount
    : (Number.isInteger(snapshot.summary?.droppedEventCount) ? snapshot.summary.droppedEventCount : 0);
  return result;
}

function createGenerationRunCollector(metadata = {}) {
  const events = [];
  let droppedEventCount = 0;
  let strategy = metadata.strategy;
  let generationScope = safeGenerationScope(metadata.generationScope);
  const record = (event = {}) => {
    const safeEvent = sanitizeEvent(event);
    if (!safeEvent.phase && !safeEvent.event && !safeEvent.kind) return;
    events.push(safeEvent);
    const bounded = boundedEvents(events, () => { droppedEventCount += 1; });
    events.splice(0, events.length, ...bounded);
    if (event.strategy === "staged" || event.strategy === "whole-project") strategy = event.strategy;
    if (GENERATION_SCOPES.has(event.generationScope)) generationScope = event.generationScope;
  };
  const snapshot = ({ status = "running", endedAt = null, finalOutcome = {} } = {}) => {
    const safeFinal = sanitizeFinalOutcome(finalOutcome);
    const stageCount = events.filter((event) => event.kind === "stage").length;
    const batchIndexes = new Set(events
      .filter((event) => event.kind === "budget" && Number.isInteger(event.batchIndex))
      .map((event) => event.batchIndex));
    const batchCount = batchIndexes.size || events.filter((event) => event.kind === "batch").length;
    const providerCallCount = events.reduce((max, event) => Math.max(max, event.providerCallCount || 0), 0);
    const providerUsage = aggregateProviderUsage(events);
    const record = {
      metadata: {
        ...metadata,
        strategy: strategy === "staged" || strategy === "whole-project" ? strategy : "unknown",
        generationScope,
      },
      status,
      endedAt,
      finalOutcome: safeFinal,
      summary: {
        providerCallCount,
        stageCount,
        batchCount,
        droppedEventCount,
        ...(providerUsage ? { providerUsage } : {}),
      },
      events: events.map((event) => ({ ...event })),
    };
    if (JSON.stringify(record).length > MAX_DOCUMENT_BYTES) {
      while (record.events.length && JSON.stringify(record).length > MAX_DOCUMENT_BYTES) {
        const removableIndex = record.events.findIndex((event) => !isImportantEvent(event));
        record.events.splice(removableIndex >= 0 ? removableIndex : 0, 1);
        record.summary.droppedEventCount += 1;
      }
    }
    return record;
  };
  return {
    record,
    setStrategy(value) {
      if (value === "staged" || value === "whole-project") strategy = value;
    },
    setGenerationScope(value) {
      if (GENERATION_SCOPES.has(value)) generationScope = value;
    },
    snapshot,
    get eventCount() { return events.length; },
  };
}

function modelName(value) {
  return safeLabel(value, 120) || safeLabel(process.env.OPENAI_MODEL, 120) || "gpt-4.1-mini";
}

function buildRunDocument(snapshot, { generationId, projectId, userId, kind, model } = {}) {
  const safeSnapshot = boundedSnapshot(snapshot);
  const now = new Date();
  const startedAt = snapshot.metadata?.startedAt instanceof Date ? snapshot.metadata.startedAt : now;
  const document = {
    generationId: safeLabel(generationId, 80),
    projectId,
    userId,
    kind: kind === "follow-up" ? "follow-up" : "initial",
    model: modelName(model),
    strategy: safeSnapshot.metadata.strategy || "unknown",
    generationScope: safeGenerationScope(safeSnapshot.metadata.generationScope),
    startedAt,
    endedAt: safeSnapshot.endedAt || null,
    status: ["running", "completed", "failed", "cancelled", "superseded", "continued"].includes(safeSnapshot.status) ? safeSnapshot.status : "running",
    finalOutcome: safeSnapshot.finalOutcome,
    summary: safeSnapshot.summary,
    diagnostics: { events: safeSnapshot.events },
    expiresAt: new Date((safeSnapshot.endedAt ? new Date(safeSnapshot.endedAt).getTime() : now.getTime()) + RETENTION_MS),
  };
  while (Buffer.byteLength(JSON.stringify(document), "utf8") > MAX_DOCUMENT_BYTES && document.diagnostics.events.length) {
    const removableIndex = document.diagnostics.events.findIndex((event) => !isImportantEvent(event));
    document.diagnostics.events.splice(removableIndex >= 0 ? removableIndex : 0, 1);
    document.summary.droppedEventCount += 1;
  }
  return document;
}

async function persistGenerationRunStart({ collector, generationId, projectId, userId, kind, model } = {}) {
  try {
    const document = buildRunDocument(collector.snapshot({ status: "running" }), { generationId, projectId, userId, kind, model });
    await GenerationRun.updateOne({ generationId }, { $setOnInsert: document }, { upsert: true, runValidators: true });
    return true;
  } catch {
    console.error("Generation run diagnostic persistence failed:", JSON.stringify({ generationId: safeLabel(generationId), phase: "start", errorCategory: "persistence_failure" }));
    return false;
  }
}

async function persistGenerationRunTerminal({ collector, generationId, projectId, userId, kind, model, status, endedAt = new Date(), finalOutcome = {} } = {}) {
  try {
    const document = buildRunDocument(collector.snapshot({ status, endedAt, finalOutcome }), { generationId, projectId, userId, kind, model });
    const { generationId: _generationId, projectId: _projectId, userId: _userId, kind: _kind, model: _model, startedAt: _startedAt, ...terminalFields } = document;
    await GenerationRun.updateOne(
      { generationId, status: "running" },
      { $set: terminalFields, $setOnInsert: { generationId, projectId, userId, kind: _kind, model: _model, startedAt: document.startedAt } },
      { upsert: true, runValidators: true },
    );
    return true;
  } catch {
    console.error("Generation run diagnostic persistence failed:", JSON.stringify({ generationId: safeLabel(generationId), phase: "terminal", errorCategory: "persistence_failure" }));
    return false;
  }
}

async function persistGenerationRunDiagnostic({ generationId, projectId, userId, event = {} } = {}) {
  try {
    const sanitizedEvent = sanitizeEvent({
      ...event,
      kind: event.kind || "validation",
      scope: event.scope || "browser-verification",
    });
    await GenerationRun.updateOne(
      { generationId, projectId, userId },
      { $push: { "diagnostics.events": { $each: [sanitizedEvent], $slice: -MAX_EVENTS } } },
      { runValidators: true },
    );
    return true;
  } catch {
    console.error("Generation run diagnostic persistence failed:", JSON.stringify({ generationId: safeLabel(generationId), phase: "browser-verification", errorCategory: "persistence_failure" }));
    return false;
  }
}

async function listGenerationRuns({ projectId, userId, limit = 50 } = {}) {
  const boundedLimit = Math.min(50, Math.max(1, Number.isInteger(limit) ? limit : 50));
  return GenerationRun.find({ projectId, userId })
    .sort({ startedAt: -1 })
    .limit(boundedLimit)
    .select("generationId projectId userId kind model strategy generationScope startedAt endedAt status finalOutcome summary diagnostics expiresAt")
    .lean();
}

function isValidProjectReference(value) {
  return mongoose.isValidObjectId(value);
}

module.exports = {
  MAX_DOCUMENT_BYTES,
  MAX_EVENTS,
  RETENTION_MS,
  createGenerationRunCollector,
  isValidProjectReference,
  persistGenerationRunStart,
  persistGenerationRunTerminal,
  persistGenerationRunDiagnostic,
  listGenerationRuns,
  sanitizeEvent,
};
