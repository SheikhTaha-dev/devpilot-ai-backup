const mongoose = require("mongoose");

const MAX_DIAGNOSTIC_EVENTS = 128;
const MAX_EVENT_FILES = 8;
const MAX_EVENT_ISSUE_CODES = 20;
const MAX_PATH_LENGTH = 160;
const MAX_ISSUE_CODE_LENGTH = 64;
const MAX_DOCUMENT_BYTES = 256 * 1024;
const MAX_BUDGET_DIAGNOSTIC_MS = 1700000;
// Keep Stage B measurements bounded while retaining legitimate manifest and
// serialized-context sizes seen in multi-page generation.
const MAX_STAGED_DIAGNOSTIC_BYTES = 10000000;
const MAX_STAGED_DIAGNOSTIC_COUNT = 1000;
const MAX_STAGED_OUTPUT_TOKEN_LIMIT = 100000;
const MAX_STAGED_WORKLOAD_UNITS = 10000;
const MAX_STAGED_WORKLOAD_CATEGORIES = 12;
const MAX_PROVIDER_USAGE_TOKENS = 10000000;
const MAX_PROVIDER_USAGE_TOTAL_TOKENS = 1000000000;
const STAGED_WORKLOAD_CATEGORIES = Object.freeze([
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
const STAGED_LATENCY_ESTIMATE_SOURCES = Object.freeze([
  "completed-and-timeout-evidence",
  "completed-observation",
  "timeout-lower-bound",
  "cold-start-baseline",
]);
const MAX_ASSET_USAGE_ENTRIES = 20;
const MAX_ASSET_USAGE_FILES = 12;
const MAX_ASSET_USAGE_BATCHES = 12;
const MAX_STAGED_DESIGN_PLAN_FINDINGS = 24;
const MAX_VERIFICATION_VIEWPORTS = 2;
const MAX_STAGED_MANIFEST_CORRECTION_ATTEMPTS = 1;
const MAX_STAGED_MANIFEST_CORRECTION_SUMMARY = 320;
const MAX_UNKNOWN_FILE_DEPENDENCY_DIAGNOSTICS = 12;
const MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES = 64;
const MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS = 12;

const unknownFileDependencyDiagnosticSchema = new mongoose.Schema({
  path: { type: String, trim: true, maxlength: MAX_PATH_LENGTH, required: true },
  dependency: { type: String, trim: true, maxlength: MAX_PATH_LENGTH, required: true },
}, { _id: false, strict: true });

const validationDiagnosticSchema = new mongoose.Schema({
  code: { type: String, trim: true, maxlength: MAX_ISSUE_CODE_LENGTH, default: null },
  file: { type: String, trim: true, maxlength: MAX_PATH_LENGTH, default: null },
  line: { type: Number, min: 1, max: 100000, default: null },
  column: { type: Number, min: 0, max: 100000, default: null },
  message: { type: String, trim: true, maxlength: 240, default: null },
  path: { type: String, trim: true, maxlength: MAX_PATH_LENGTH, default: null },
  dependency: { type: String, trim: true, maxlength: MAX_PATH_LENGTH, default: null },
  reason: { type: String, trim: true, maxlength: 240, default: null },
  detectionRule: { type: String, enum: ["private-key", "credential-assignment", "provider-key-pattern"], default: null },
}, { _id: false, strict: true });

const verificationViewportSchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: 24, required: true },
  outcome: { type: String, enum: ["passed", "advisory", "inconclusive"], required: true },
  issueCodes: {
    type: [{ type: String, maxlength: MAX_ISSUE_CODE_LENGTH }],
    default: [],
    validate: [
      (codes) => codes.length <= MAX_EVENT_ISSUE_CODES,
      `A browser verification viewport cannot contain more than ${MAX_EVENT_ISSUE_CODES} issue codes.`,
    ],
  },
}, { _id: false, strict: true });

const boundedString = (max) => ({
  type: String,
  trim: true,
  maxlength: max,
  default: null,
});

const assetUsageSchema = new mongoose.Schema({
  assetId: { type: String, trim: true, maxlength: 120, default: null },
  filename: { type: String, trim: true, maxlength: 120, default: null },
  manifestAssigned: { type: Boolean, default: null },
  assignedFiles: {
    type: [{ type: String, maxlength: MAX_PATH_LENGTH }],
    default: [],
    validate: [(files) => files.length <= MAX_ASSET_USAGE_FILES, "Too many asset assignment files."],
  },
  assignedBatches: {
    type: [{ type: Number, min: 1, max: 1000 }],
    default: [],
    validate: [(batches) => batches.length <= MAX_ASSET_USAGE_BATCHES, "Too many asset assignment batches."],
  },
  attachedBatches: {
    type: [{ type: Number, min: 1, max: 1000 }],
    default: [],
    validate: [(batches) => batches.length <= MAX_ASSET_USAGE_BATCHES, "Too many asset delivery batches."],
  },
  imageInputAttached: { type: Boolean, default: null },
  sourceRecognized: { type: Boolean, default: null },
  validationCode: { type: String, trim: true, maxlength: MAX_ISSUE_CODE_LENGTH, default: null },
  result: { type: String, enum: ["recognized", "not-recognized", "unassigned", "unknown"], default: "unknown" },
}, { _id: false, strict: true });

const providerUsageSchema = new mongoose.Schema({
  promptTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOKENS, default: null },
  completionTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOKENS, default: null },
  totalTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOKENS, default: null },
  cachedPromptTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOKENS, default: null },
}, { _id: false, strict: true });

const manifestOwnershipSummarySchema = new mongoose.Schema({
  ownershipEntryCount: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
  ownershipEntriesTruncated: { type: Boolean, default: null },
  roleCounts: {
    page: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
    shared: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
    invalid: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
  },
  requestedPageCoverage: {
    type: [{
      page: { type: String, trim: true, maxlength: 80, required: true },
      pageOwnerCount: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, required: true },
    }],
    default: [],
    validate: [(entries) => entries.length <= MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS, "Too many requested page ownership summaries."],
  },
  missingRequestedPages: {
    type: [{ type: String, trim: true, maxlength: 80 }],
    default: [],
    validate: [(pages) => pages.length <= MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS, "Too many missing requested pages."],
  },
  declaredOwnershipPathCount: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
  undeclaredOwnershipPathCount: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
  undeclaredOwnershipPaths: {
    type: [{ type: String, maxlength: MAX_PATH_LENGTH }],
    default: [],
    validate: [(paths) => paths.length <= MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS, "Too many undeclared ownership paths."],
  },
  backendPathCount: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ENTRIES, default: null },
  backendPaths: {
    type: [{ type: String, maxlength: MAX_PATH_LENGTH }],
    default: [],
    validate: [(paths) => paths.length <= MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS, "Too many backend paths."],
  },
  backendEntrypointPresent: { type: Boolean, default: null },
  backendDependenciesPresent: { type: Boolean, default: null },
  backendDependencyNames: {
    type: [{ type: String, maxlength: MAX_PATH_LENGTH }],
    default: [],
    validate: [(dependencies) => dependencies.length <= MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS, "Too many backend dependency names."],
  },
  backendStackDeclarationCount: { type: Number, min: 0, max: MAX_MANIFEST_OWNERSHIP_SUMMARY_ITEMS, default: null },
  summaryTruncated: { type: Boolean, default: null },
}, { _id: false, strict: true });

const diagnosticEventSchema = new mongoose.Schema({
  kind: { type: String, enum: ["stage", "provider", "batch", "validation", "budget", "controller", "unknown"], required: true },
  phase: boundedString(64),
  event: boundedString(64),
  scope: boundedString(64),
  outcome: boundedString(40),
  generationStartedAt: boundedString(40),
  hardDeadlineAt: boundedString(40),
  durationMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  remainingBudgetMs: { type: Number, min: -MAX_BUDGET_DIAGNOSTIC_MS, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  remainingBudgetBeforeMs: { type: Number, min: -MAX_BUDGET_DIAGNOSTIC_MS, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  remainingBudgetAfterMs: { type: Number, min: -MAX_BUDGET_DIAGNOSTIC_MS, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  configuredBudgetMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  requiredBudgetMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  budgetShortfallMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  reservationBeforeMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  reservationAfterMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  batchIndex: { type: Number, min: 0, max: 1000, default: null },
  recoveryDepth: { type: Number, min: 0, max: 1000, default: null },
  requestedFileCount: { type: Number, min: 0, max: 1000, default: null },
  unattributedFileCount: { type: Number, min: 0, max: MAX_STAGED_DIAGNOSTIC_COUNT, default: null },
  acceptedManifestFileCount: { type: Number, min: 0, max: MAX_STAGED_DIAGNOSTIC_COUNT, default: null },
  plannedBatchCount: { type: Number, min: 0, max: MAX_STAGED_DIAGNOSTIC_COUNT, default: null },
  manifestSerializedBytes: { type: Number, min: 0, max: MAX_STAGED_DIAGNOSTIC_BYTES, default: null },
  stageContextSerializedBytes: { type: Number, min: 0, max: MAX_STAGED_DIAGNOSTIC_BYTES, default: null },
  completedDependencyContextBytes: { type: Number, min: 0, max: MAX_STAGED_DIAGNOSTIC_BYTES, default: null },
  outputTokenLimit: { type: Number, min: 0, max: MAX_STAGED_OUTPUT_TOKEN_LIMIT, default: null },
  estimatedCurrentRequestMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  estimatedFutureProviderWorkMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  plannedProviderWorkMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  retryAllowanceMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  existingLocalReserveMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  remainingDownstreamReserveMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  totalRequiredBudgetMs: { type: Number, min: 0, max: MAX_BUDGET_DIAGNOSTIC_MS, default: null },
  workloadUnits: { type: Number, min: 0, max: MAX_STAGED_WORKLOAD_UNITS, default: null },
  workloadCategories: {
    type: [{ type: String, enum: STAGED_WORKLOAD_CATEGORIES, maxlength: 32 }],
    default: [],
    validate: [
      (categories) => categories.length <= MAX_STAGED_WORKLOAD_CATEGORIES,
      `A generation diagnostic event cannot contain more than ${MAX_STAGED_WORKLOAD_CATEGORIES} workload categories.`,
    ],
  },
  latencyEstimateSource: { type: String, enum: STAGED_LATENCY_ESTIMATE_SOURCES, default: null },
  files: {
    type: [{ type: String, maxlength: MAX_PATH_LENGTH }],
    default: [],
    validate: [
      (files) => files.length <= MAX_EVENT_FILES,
      `A generation diagnostic event cannot contain more than ${MAX_EVENT_FILES} files.`,
    ],
  },
  providerAttemptIndex: { type: Number, min: 1, max: 1000, default: null },
  configuredAttemptCount: { type: Number, min: 0, max: 1000, default: null },
  providerCallCount: { type: Number, min: 0, max: 10000, default: null },
  model: boundedString(120),
  providerUsage: { type: providerUsageSchema, default: undefined },
  manifestOwnershipSummary: { type: manifestOwnershipSummarySchema, default: undefined },
  rawResponseCharacterCount: { type: Number, min: 0, max: 10000000, default: null },
  finishReason: boundedString(32),
  responseTruncated: { type: Boolean, default: null },
  normalizedErrorCategory: boundedString(48),
  errorCode: boundedString(80),
  budgetFailureType: boundedString(80),
  decision: boundedString(32),
  refusalReason: boundedString(80),
  issueCodes: {
    type: [{ type: String, maxlength: MAX_ISSUE_CODE_LENGTH }],
    default: [],
    validate: [
      (codes) => codes.length <= MAX_EVENT_ISSUE_CODES && codes.every((code) => code.length <= MAX_ISSUE_CODE_LENGTH),
      `A generation diagnostic event cannot contain more than ${MAX_EVENT_ISSUE_CODES} issue codes.`,
    ],
  },
  validationDiagnostics: {
    type: [validationDiagnosticSchema],
    default: undefined,
    validate: [(diagnostics) => diagnostics.length <= MAX_EVENT_ISSUE_CODES, "Too many validation diagnostics."],
  },
  assetUsage: {
    type: [assetUsageSchema],
    default: [],
    validate: [
      (assets) => assets.length <= MAX_ASSET_USAGE_ENTRIES,
      `A generation diagnostic event cannot contain more than ${MAX_ASSET_USAGE_ENTRIES} asset usage entries.`,
    ],
  },
  evaluatorValid: { type: Boolean, default: null },
  pageCount: { type: Number, min: 0, max: 32, default: null },
  handoffCount: { type: Number, min: 0, max: 32, default: null },
  blockingFindings: {
    type: [{ type: String, maxlength: 128 }],
    default: [],
    validate: [(findings) => findings.length <= MAX_STAGED_DESIGN_PLAN_FINDINGS, "Too many staged design-plan blocking findings."],
  },
  advisoryFindings: {
    type: [{ type: String, maxlength: 128 }],
    default: [],
    validate: [(findings) => findings.length <= MAX_STAGED_DESIGN_PLAN_FINDINGS, "Too many staged design-plan advisory findings."],
  },
  correctionRequired: { type: Boolean, default: null },
  correctionAttemptCount: { type: Number, min: 0, max: MAX_STAGED_MANIFEST_CORRECTION_ATTEMPTS, default: null },
  correctionRevalidated: { type: Boolean, default: null },
  revalidatedIssueCodes: {
    type: [{ type: String, maxlength: MAX_ISSUE_CODE_LENGTH }],
    default: null,
    validate: [
      (codes) => codes == null || codes.length <= MAX_EVENT_ISSUE_CODES,
      `A generation diagnostic event cannot contain more than ${MAX_EVENT_ISSUE_CODES} revalidated issue codes.`,
    ],
  },
  manifestDisposition: { type: String, enum: ["accepted", "corrected-accepted", "corrected-invalid", "correction-failed"], default: null },
  correctionIssueSummary: { type: String, trim: true, maxlength: MAX_STAGED_MANIFEST_CORRECTION_SUMMARY, default: null },
  verificationVersion: { type: Number, min: 1, max: 10, default: null },
  verificationGenerationId: boundedString(80),
  generatedFilesHash: boundedString(64),
  verifiedAt: boundedString(40),
  verificationOutcome: { type: String, enum: ["passed", "advisory", "inconclusive"], default: null },
  verificationViewports: {
    type: [verificationViewportSchema],
    default: [],
    validate: [
      (viewports) => viewports.length <= MAX_VERIFICATION_VIEWPORTS,
      `A browser verification event cannot contain more than ${MAX_VERIFICATION_VIEWPORTS} viewports.`,
    ],
  },
  unknownFileDependencyDiagnostics: {
    type: [unknownFileDependencyDiagnosticSchema],
    default: [],
    validate: [
      (issues) => issues.length <= MAX_UNKNOWN_FILE_DEPENDENCY_DIAGNOSTICS,
      `A staged manifest correction event cannot contain more than ${MAX_UNKNOWN_FILE_DEPENDENCY_DIAGNOSTICS} dependency diagnostics.`,
    ],
  },
}, { _id: false, strict: true });

const finalOutcomeSchema = new mongoose.Schema({
  errorCode: boundedString(80),
  phase: boundedString(64),
  issueCodes: {
    type: [{ type: String, maxlength: MAX_ISSUE_CODE_LENGTH }],
    default: [],
    validate: [(codes) => codes.length <= MAX_EVENT_ISSUE_CODES, "Too many final issue codes."],
  },
  affectedFiles: {
    type: [{ type: String, maxlength: MAX_PATH_LENGTH }],
    default: [],
    validate: [(files) => files.length <= 20, "Too many final affected files."],
  },
}, { _id: false, strict: true });

const summarySchema = new mongoose.Schema({
  providerCallCount: { type: Number, min: 0, max: 10000, default: 0 },
  stageCount: { type: Number, min: 0, max: 1000, default: 0 },
  batchCount: { type: Number, min: 0, max: 1000, default: 0 },
  droppedEventCount: { type: Number, min: 0, max: 100000, default: 0 },
  providerUsage: {
    type: new mongoose.Schema({
      promptTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOTAL_TOKENS, default: null },
      completionTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOTAL_TOKENS, default: null },
      totalTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOTAL_TOKENS, default: null },
      cachedPromptTokens: { type: Number, min: 0, max: MAX_PROVIDER_USAGE_TOTAL_TOKENS, default: null },
      measuredAttemptCount: { type: Number, min: 1, max: 10000, default: null },
    }, { _id: false, strict: true }),
    default: undefined,
  },
}, { _id: false, strict: true });

const generationRunSchema = new mongoose.Schema({
  generationId: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: "Project", required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  kind: { type: String, enum: ["initial", "follow-up"], required: true },
  model: { type: String, trim: true, maxlength: 120, required: true },
  strategy: { type: String, enum: ["whole-project", "staged", "unknown"], default: "unknown" },
  generationScope: { type: String, enum: ["frontend-only", "mern", "unknown"], default: "unknown" },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, default: null },
  status: { type: String, enum: ["running", "completed", "failed", "cancelled", "superseded", "continued"], required: true },
  finalOutcome: { type: finalOutcomeSchema, default: () => ({}) },
  summary: { type: summarySchema, default: () => ({}) },
  diagnostics: {
    events: {
      type: [diagnosticEventSchema],
      default: [],
      validate: [
        (events) => events.length <= MAX_DIAGNOSTIC_EVENTS,
        `A generation run cannot contain more than ${MAX_DIAGNOSTIC_EVENTS} diagnostic events.`,
      ],
    },
  },
  expiresAt: { type: Date, required: true },
}, { timestamps: true, strict: true });

generationRunSchema.index({ projectId: 1, userId: 1, startedAt: -1 });
generationRunSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
generationRunSchema.pre("validate", function validateGenerationRunSize(next) {
  if (Buffer.byteLength(JSON.stringify(this.toObject()), "utf8") > MAX_DOCUMENT_BYTES) {
    this.invalidate("diagnostics", "Generation diagnostic history exceeds the bounded document size.");
  }
  next();
});

module.exports = mongoose.model("GenerationRun", generationRunSchema);
