const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

const controllerPath = path.resolve(__dirname, "../src/controllers/projectController.js");
const completeRequirements = {
  projectType: "Education",
  targetAudience: "University students",
  designPreferences: ["Style: Modern", "Primary Color: Blue (#2563EB)", "Secondary Color: Slate (#334155)"],
  pages: ["Home"],
  features: ["Search"],
  devices: ["Desktop"],
  notes: "Frontend-only prototype.",
  assetIds: [],
};
const projectStore = { _id: "507f1f77bcf86cd799439011", user: "user-a", projectName: "Old name", prompt: "Build a cafe website", requirements: completeRequirements, assetsSkipped: true, inspirations: [{ inspirationId: "minimal" }], generationStatus: "ready", generatedFiles: [{ path: "old.txt", content: "keep previous output" }] };
let claimAvailable;
let generateMode;
let generationCalls;
let savedBeforeResponse;
let supersedeOnCommit;
let lastClaimFilter;
let lastPersistenceFilter;
let generationContextOptions;
let authenticatedUserType;
let diagnosticEvents;
let persistenceStarted;
let releasePersistence;
let generationRunEvents;
let generationRunStartCalls;
let generationRunTerminalCalls;
let diagnosticPersistenceFails;
let terminalDiagnosticPersistenceMode;
let terminalDiagnosticPersistenceStarted;
let releaseTerminalDiagnosticPersistence;
let generationRunListCalls;
let verificationCalls;
let verificationScheduleMode;

class MockGenerationError extends Error {
  constructor(message, code, diagnostics = {}) {
    super(message);
    this.name = "ProjectGenerationError";
    this.code = code;
    Object.assign(this, diagnostics);
  }
}

const mockProject = {
  async findOne(query = {}) {
    if (query.user && query.user !== projectStore.user) return null;
    const project = { ...projectStore, requirements: projectStore.requirements, inspirations: projectStore.inspirations };
    project.save = async () => project;
    return project;
  },
  findOneAndUpdate(query, update) {
    const result = this.applyUpdate(query, update);
    result.select = () => result;
    return result;
  },
  async applyUpdate(query, update) {
    if (query.generationRunId && query.generationRunId !== projectStore.generationRunId) return null;
    if (query.generationClientRequestId) {
      if (query.user !== projectStore.user || query.generationClientRequestId !== projectStore.generationClientRequestId || projectStore.generationStatus !== "generating") return null;
      Object.assign(projectStore, update.$set);
      return { ...projectStore };
    }
    if (query.generationRunId) {
      lastPersistenceFilter = query;
      if (supersedeOnCommit) return null;
      if (generateMode === "save-fails") throw new Error("private database detail");
      if (generateMode === "slow-save") {
        persistenceStarted = true;
        await new Promise((resolve) => { releasePersistence = resolve; });
      }
      Object.assign(projectStore, update.$set);
      savedBeforeResponse = true;
      return { ...projectStore };
    }
    lastClaimFilter = query;
    if (!claimAvailable) return null;
    claimAvailable = false;
    Object.assign(projectStore, update.$set);
    return {
      ...projectStore,
      generatedFiles: projectStore.generatedFiles,
    };
  },
  async updateOne(_query, update) {
    Object.assign(projectStore, update.$set);
    for (const key of Object.keys(update.$unset || {})) delete projectStore[key];
    return { matchedCount: 1 };
  },
};

const mockUser = {
  findById() {
    return { select: async () => ({ userType: authenticatedUserType }) };
  },
};

const originalLoad = Module._load;
Module._load = function loadWithGenerationMocks(request, parent, isMain) {
  if (parent?.filename === controllerPath && request === "../models/Project") return mockProject;
  if (parent?.filename === controllerPath && request === "../models/User") return mockUser;
  if (parent?.filename === controllerPath && request === "../services/generationRunService") return {
    createGenerationRunCollector: () => ({
      record(event) { generationRunEvents.push(event); },
      setStrategy() {},
      snapshot() { return { events: generationRunEvents }; },
    }),
    persistGenerationRunStart: async (details) => {
      generationRunStartCalls.push(details);
      if (diagnosticPersistenceFails) throw new Error("diagnostic store unavailable");
      return true;
    },
    persistGenerationRunTerminal: async (details) => {
      generationRunTerminalCalls.push(details);
      if (terminalDiagnosticPersistenceMode === "slow") {
        terminalDiagnosticPersistenceStarted = true;
        await new Promise((resolve) => { releaseTerminalDiagnosticPersistence = resolve; });
      }
      if (terminalDiagnosticPersistenceMode === "reject") throw new Error("terminal diagnostic store unavailable");
      if (diagnosticPersistenceFails) throw new Error("diagnostic store unavailable");
      return true;
    },
    listGenerationRuns: async (details) => { generationRunListCalls.push(details); return [{ generationId: "run-1", projectId: projectStore._id, userId: projectStore.user, status: "completed" }]; },
  };
  if (parent?.filename === controllerPath && request === "../services/previewVerificationService") return {
    hashGeneratedFiles: (files) => JSON.stringify(files),
    schedulePostGenerationVerification: (details) => {
      verificationCalls.push({ ...details, persistenceObserved: savedBeforeResponse });
      if (verificationScheduleMode === "pending") return new Promise(() => {});
      return { scheduled: true };
    },
  };
  if (parent?.filename === controllerPath && request === "../services/frontendBuildabilityService") return {
    checkFrontendBuildability: async () => ({ ok: true }),
  };
  if (parent?.filename === controllerPath && request === "../generation/context/projectGenerationContext") return { buildProjectGenerationContext: async (_project, options) => { generationContextOptions = options; return {}; } };
  if (parent?.filename === controllerPath && request === "../services/projectGenerationService") return {
    ProjectGenerationError: MockGenerationError,
    getGenerationBudgetMs: () => generateMode === "long-local" ? 1700000 : generateMode === "expired-before-persist" ? -1 : (generateMode === "slow-save" ? 1000 : 270000),
    runGenerationPhase: async (_options, operation) => {
      if (generateMode === "expires-before-persistence-operation" && _options.phase === "project-persistence") {
        Date.now = () => _options.deadlineAt + 1;
      }
      return operation();
    },
    logGenerationDiagnostic: (event) => { diagnosticEvents.push(event); },
    async generateProject() {
      const options = arguments[1] || {};
      generationCalls += 1;
      if (generateMode === "checkpoint") {
        const { previous, pause } = options.continuation;
        pause({ groups: previous ? [[]] : [], calls: previous ? 2 : 1 }, 3);
      }
      const finish = (result) => {
        const candidateFiles = (Array.isArray(result.generatedFiles) ? result.generatedFiles : []).map((file, index) => {
          const path = /\.(?:js|mjs|cjs|jsx|ts|tsx|json|html|css|md|svg)$/i.test(file.path || "")
            ? file.path
            : `frontend/src/Mock${index + 1}.jsx`;
          return {
            ...file,
            path,
            language: file.language || (path.endsWith(".css") ? "css" : path.endsWith(".jsx") ? "jsx" : "javascript"),
          };
        });
        Object.defineProperty(result, "completionAuthorizationInput", {
          value: {
            authorizationKind: "initial-candidate",
            strategy: generateMode === "staged-authorized" || generateMode === "legacy-completion-denied" ? "legacy-staged" : "whole-project",
            status: "passed",
            eligibleForCompletion: true,
            generationId: options.generationId,
            candidate: {
              project: {
                name: result.projectName || "Mock generated project",
                entrypoints: { frontend: "frontend/src/main.jsx" },
              },
              files: candidateFiles,
            },
            candidateValidation: {
              valid: true,
              blockingIssues: [],
              frontendBackendIntegrationEvidence: { frontend: {}, backend: {}, results: [] },
              featureObligationEvidence: { complete: true, status: "proven", features: [] },
            },
          },
          enumerable: false,
          configurable: true,
        });
        if (generateMode === "completion-denied" || generateMode === "legacy-completion-denied") {
          result.completionAuthorizationInput.candidateValidation.blockingIssues = [{ code: "FEATURE_OBLIGATION_NOT_PROVEN" }];
          result.completionAuthorizationInput.candidateValidation.valid = false;
        }
        return result;
      };
      if (generateMode === "wait-for-cancel") {
        await new Promise((resolve, reject) => {
          options.signal?.addEventListener("abort", () => reject(new MockGenerationError("cancelled", "GENERATION_CANCELLED")), { once: true });
        });
      }
      if (generateMode === "provider-fails") throw new MockGenerationError("safe provider failure", "PROVIDER_ERROR");
      if (generateMode === "staged-unauthorized") throw new MockGenerationError("staged completion was not authorized", "STAGED_COMPLETION_NOT_AUTHORIZED");
      if (generateMode === "staged-late-fails") throw new MockGenerationError("safe staged file failure", "STAGED_FILE_INCOMPLETE");
      if (generateMode === "staged-malformed") throw new MockGenerationError("staged files were malformed", "STAGED_FILE_INVALID");
      if (generateMode === "layout-fails") throw new MockGenerationError("layout identity rejected", "LAYOUT_IDENTITY_INVALID", {
        issueCodes: ["LAYOUT_SOURCE_PARSE_FAILED", "UNDECLARED_ELEMENT_IDENTITY"],
        affectedFiles: ["frontend/src/App.jsx", "../secret.js", "backend/src/server.js"],
        validationDiagnostics: [{ code: "LAYOUT_SOURCE_PARSE_FAILED", file: "frontend/src/App.jsx", line: 12, column: 8, message: "Parser error: Unexpected token in JSX expression" }],
      });
      if (generateMode === "stylesheet-success") return finish({
        projectName: "Styled project",
        generatedFiles: [
          { path: "frontend/src/main.jsx", language: "jsx", content: 'import "./index.css"; import App from "./App.jsx";' },
          { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App(){return <main className=\"page\" /> }" },
          { path: "frontend/src/index.css", language: "css", content: ".page { display: grid; }" },
        ],
        generationMetadata: {},
      });
      if (generateMode === "staged-authorized") {
        const stagedFiles = [{ path: "frontend/src/App.jsx", content: "export default function StagedApp() {}" }];
        return finish({
          projectName: "Authorized staged project",
          generatedFiles: stagedFiles,
          generationMetadata: { name: "Authorized staged project", summary: "Exact staged metadata" },
        });
      }
      if (generateMode === "design-artifact") return finish({
        projectName: "Design artifact project",
        generatedFiles: [{ path: "frontend/src/App.jsx", content: "export default function App() {}" }],
        generationMetadata: {},
        designArtifact: {
          version: 1,
          source: "whole-project-design-profiles",
          designProfiles: [{ referenceId: "ref-1", purpose: "design-reference", placement: "ai", placementDetails: "Whole interface", customPurpose: "", instructions: "Keep the direction", palette: ["ink", "paper"], contrast: "High contrast", typography: "Editorial", navigation: "Shared nav", composition: "Split sections", spacing: "Generous", components: "Framed cards", imageTreatment: "Contained media", mood: "Warm", distinctiveFeatures: ["Thin rules"] }],
        },
      });
      return finish({ projectName: "New name", generatedFiles: [{ path: "new.txt", content: "new output" }], generationMetadata: {} });
    },
  };
  return originalLoad.call(this, request, parent, isMain);
};
const { generateProjectForUser, cancelProjectGeneration, getProject, getProjectGenerationRuns, updateProject } = require(controllerPath);
Module._load = originalLoad;

function setup(mode = "success") {
  Object.assign(projectStore, { projectName: "Old name", generationStatus: "ready", generationError: "", requirements: { ...completeRequirements }, assetsSkipped: true, inspirations: [{ inspirationId: "minimal" }], generatedFiles: [{ path: "old.txt", content: "keep previous output" }] });
  projectStore.generationStartedAt = null;
  projectStore.generationRunId = "";
  projectStore.generationClientRequestId = "";
  projectStore.generationCancellationRequested = false;
  projectStore.designArtifact = null;
  claimAvailable = true;
  generateMode = mode;
  generationCalls = 0;
  savedBeforeResponse = false;
  supersedeOnCommit = false;
  lastClaimFilter = null;
  lastPersistenceFilter = null;
  generationContextOptions = null;
  authenticatedUserType = "technical";
  diagnosticEvents = [];
  persistenceStarted = false;
  releasePersistence = null;
  generationRunEvents = [];
  generationRunStartCalls = [];
  generationRunTerminalCalls = [];
  diagnosticPersistenceFails = false;
  terminalDiagnosticPersistenceMode = null;
  terminalDiagnosticPersistenceStarted = false;
  releaseTerminalDiagnosticPersistence = null;
  generationRunListCalls = [];
  verificationCalls = [];
  verificationScheduleMode = "immediate";
}

test("generation rejects complete requirements when no inspirations are selected", async () => {
  setup();
  projectStore.inspirations = [];
  const res = await invoke();
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "REQUIREMENTS_INCOMPLETE");
  assert.ok(res.body.issues.some((issue) => issue.code === "MISSING_INSPIRATION"));
  assert.equal(generationCalls, 0);
  assert.equal(projectStore.generationStatus, "ready");
});

test("generation still requires mandatory project requirements without inspirations", async () => {
  setup();
  projectStore.inspirations = [];
  projectStore.requirements = {};
  const res = await invoke();
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /complete project requirements/i);
  assert.equal(generationCalls, 0);
});

test("direct generation cannot bypass the effective mandatory requirements contract", async () => {
  setup();
  projectStore.requirements = { ...completeRequirements, pages: [] };

  const res = await invoke();

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "REQUIREMENTS_INCOMPLETE");
  assert.ok(res.body.issues.some((issue) => issue.code === "MISSING_PAGES"));
  assert.equal(generationCalls, 0);
  assert.equal(projectStore.generationStatus, "ready");
});

test("direct generation accepts an explicitly empty optional feature selection", async () => {
  setup();
  projectStore.requirements = { ...completeRequirements, features: [] };

  const res = await invoke();

  assert.equal(res.statusCode, 200);
  assert.equal(generationCalls, 1);
  assert.deepEqual(projectStore.requirements.features, []);
  assert.equal(projectStore.generationStatus, "completed");
});

test("marking a project ready rejects an incomplete effective requirements update", async () => {
  setup();
  projectStore.generationStatus = "draft";

  const response = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(data) { this.payload = data; return this; } };
  await updateProject({
    params: { id: projectStore._id },
    userId: projectStore.user,
    body: { requirements: { pages: [] }, generationStatus: "ready" },
  }, response);

  assert.equal(response.statusCode, 400);
  assert.equal(response.payload.code, "REQUIREMENTS_INCOMPLETE");
  assert.ok(response.payload.issues.some((issue) => issue.code === "MISSING_PAGES"));
  assert.equal(projectStore.generationStatus, "draft");
});

test("draft partial updates validate supplied values without requiring the whole contract", async () => {
  setup();
  projectStore.generationStatus = "draft";

  const validResponse = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(data) { this.payload = data; return this; } };
  await updateProject({
    params: { id: projectStore._id },
    userId: projectStore.user,
    body: { requirements: { targetAudience: "Students" } },
  }, validResponse);
  assert.equal(validResponse.statusCode, 200);
  assert.equal(validResponse.payload.project.requirements.targetAudience, "Students");

  const invalidResponse = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(data) { this.payload = data; return this; } };
  await updateProject({
    params: { id: projectStore._id },
    userId: projectStore.user,
    body: { requirements: { projectType: "Unsupported industry" } },
  }, invalidResponse);
  assert.equal(invalidResponse.statusCode, 400);
  assert.equal(invalidResponse.payload.code, "REQUIREMENTS_INCOMPLETE");
  assert.ok(invalidResponse.payload.issues.some((issue) => issue.code === "INVALID_PROJECT_TYPE"));
});

test("requirements submission preserves an explicit empty optional feature selection", async () => {
  setup();
  projectStore.generationStatus = "draft";

  const response = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(data) { this.payload = data; return this; } };
  await updateProject({
    params: { id: projectStore._id },
    userId: projectStore.user,
    body: { requirements: { features: [] } },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.project.requirements.features, []);
});

async function invoke(body = { userType: "non-technical" }) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await generateProjectForUser({ params: { id: projectStore._id }, userId: "user-a", body }, res);
  return res;
}

async function invokeCancel(clientRequestId, userId = "user-a") {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await cancelProjectGeneration({ params: { id: projectStore._id }, userId, body: { clientRequestId } }, res);
  return res;
}

test("hosted steps rotate the lease, reject replays and cancel between batches", async () => {
  setup();
  const vercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    generateMode = "checkpoint";
    const body = { resumable: true, clientRequestId: "initial-demo-generation-123" };
    const first = await invoke(body);
    assert.equal(first.statusCode, 202);
    assert.equal(first.body.completedBatches, 0);
    assert.equal(first.body.generationCheckpoint, undefined);
    const next = { ...body, continueFrom: first.body.continueFrom };
    const second = await invoke(next);
    assert.equal(second.statusCode, 202);
    assert.equal(second.body.completedBatches, 1);
    assert.notEqual(second.body.continueFrom, first.body.continueFrom);
    assert.equal((await invoke(next)).statusCode, 409);
    assert.equal((await invokeCancel(body.clientRequestId)).statusCode, 202);
    assert.equal(projectStore.generationStatus, "failed");
    assert.equal(projectStore.generationCheckpoint, undefined);
    assert.equal(generationCalls, 2);
  } finally {
    if (vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = vercel;
  }
});

async function invokeHistory(userId = "user-a", projectId = projectStore._id) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await getProjectGenerationRuns({ params: { id: projectId }, query: { limit: "100" }, userId }, res);
  return res;
}

async function invokeProject(userId = "user-a", projectId = projectStore._id) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await getProject({ params: { id: projectId }, userId }, res);
  return res;
}

test("project polling reports expired builds as retryable without changing saved output or ownership", async () => {
  setup();
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  const result = await invokeProject();
  assert.equal(result.body.project.generationStatus, "failed");
  assert.match(result.body.project.generationError, /retry/);
  assert.deepEqual(result.body.project.generatedFiles, projectStore.generatedFiles);
  assert.equal(projectStore.generationStatus, "generating");
  assert.equal((await invokeProject("user-b")).statusCode, 404);
  projectStore.updatedAt = projectStore.generationStartedAt;
  projectStore.generationStartedAt = null;
  assert.equal((await invokeProject()).body.project.generationStatus, "failed");
  delete projectStore.updatedAt;
});

test("polling keeps active and extended local builds running", async () => {
  setup("long-local");
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date(Date.now() - 16 * 60 * 1000);
  assert.equal((await invokeProject()).body.project.generationStatus, "generating");
  setup();
  projectStore.generationStatus = "generating";
  projectStore.generationStartedAt = new Date();
  assert.equal((await invokeProject()).body.project.generationStatus, "generating");
});

test("generation persists files before returning success", async () => {
  setup();
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(savedBeforeResponse, true);
  assert.equal(projectStore.generationStatus, "completed");
  assert.equal(projectStore.generatedFiles[0].path, "new.txt");
  assert.deepEqual(generationContextOptions, { userType: "technical" });
});

test("browser verification is scheduled only after guarded persistence and does not delay success", async () => {
  setup();
  verificationScheduleMode = "pending";
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(verificationCalls.length, 1);
  assert.equal(verificationCalls[0].persistenceObserved, true);
  assert.equal(verificationCalls[0].projectId, projectStore._id);
  assert.equal(verificationCalls[0].generationId, lastPersistenceFilter.generationRunId);
  assert.equal(verificationCalls[0].generatedFilesHash, JSON.stringify(projectStore.generatedFiles));
  assert.equal(projectStore.generationStatus, "completed");
});

test("browser verification is not scheduled when guarded persistence fails", async () => {
  setup("save-fails");
  const res = await invoke();
  assert.equal(res.statusCode, 500);
  assert.equal(verificationCalls.length, 0);
});

test("persisted and retrieved generated projects retain recovered CSS files", async () => {
  setup("stylesheet-success");
  const response = await invoke();
  assert.equal(response.statusCode, 200);
  assert.equal(projectStore.generatedFiles.some((file) => file.path === "frontend/src/index.css"), true);
  const retrieved = await invokeProject();
  assert.equal(retrieved.statusCode, 200);
  assert.equal(retrieved.body.project.generatedFiles.find((file) => file.path === "frontend/src/index.css").content, ".page { display: grid; }");
});

test("successful generation records a terminal run without changing the project contract", async () => {
  setup();
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(generationRunStartCalls.length, 1);
  assert.equal(generationRunTerminalCalls.length, 1);
  assert.equal(generationRunTerminalCalls[0].status, "completed");
  assert.equal(generationRunTerminalCalls[0].kind, "initial");
});

test("authorized staged result reaches guarded initial persistence unchanged", async () => {
  setup("staged-authorized");
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(generationCalls, 1);
  assert.equal(lastPersistenceFilter._id, projectStore._id);
  assert.equal(lastPersistenceFilter.user, "user-a");
  assert.equal(lastPersistenceFilter.generationStatus, "generating");
  assert.equal(typeof lastPersistenceFilter.generationRunId, "string");
  assert.ok(lastPersistenceFilter.generationRunId.length > 0);
  assert.deepEqual(lastPersistenceFilter.generationCancellationRequested, { $ne: true });
  assert.deepEqual(projectStore.generatedFiles, [{ path: "frontend/src/App.jsx", content: "export default function StagedApp() {}" }]);
  assert.equal(projectStore.projectName, "Authorized staged project");
  assert.deepEqual(res.body.project.generatedFiles, projectStore.generatedFiles);
  assert.deepEqual(res.body.generation, { name: "Authorized staged project", summary: "Exact staged metadata" });
});

test("whole-project and legacy staged initial candidates cannot bypass completion authorization", async () => {
  for (const mode of ["completion-denied", "legacy-completion-denied"]) {
    setup(mode);
    const res = await invoke();
    assert.equal(res.statusCode, 422, mode);
    assert.equal(res.body.code, "STAGED_COMPLETION_NOT_AUTHORIZED", mode);
    assert.equal(savedBeforeResponse, false, mode);
    assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }], mode);
  }
});

test("initial generation persists an accepted design artifact with the generated project", async () => {
  setup("design-artifact");
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.designArtifact.source, "whole-project-design-profiles");
  assert.equal(res.body.project.designArtifact.designProfiles[0].referenceId, "ref-1");
});

test("diagnostic persistence failure does not change successful generation response or files", async () => {
  setup();
  diagnosticPersistenceFails = true;
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.generationStatus, "completed");
  assert.equal(projectStore.generatedFiles[0].path, "new.txt");
});

test("slow terminal diagnostic persistence does not delay successful initial generation", async () => {
  setup();
  terminalDiagnosticPersistenceMode = "slow";
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(terminalDiagnosticPersistenceStarted, true);
  assert.equal(projectStore.generationStatus, "completed");
  assert.equal(projectStore.generatedFiles[0].path, "new.txt");
  releaseTerminalDiagnosticPersistence?.();
});

test("rejected terminal diagnostic persistence is isolated from initial generation", async () => {
  setup();
  terminalDiagnosticPersistenceMode = "reject";
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(projectStore.generationStatus, "completed");
  assert.equal(projectStore.generatedFiles[0].path, "new.txt");
});

test("controller diagnostics include safe persistence correlation fields", async () => {
  setup();
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  const events = diagnosticEvents.filter((event) => event.phase === "controller-total");
  assert.deepEqual(events.map((event) => event.event), ["start", "end"]);
  assert.equal(events[0].runId, events[0].generationId);
  assert.equal(events[0].projectId, projectStore._id);
  assert.equal(events[0].strategy, "initial");
  assert.equal(events[1].outcome, "success");
  assert.equal(events[1].errorCode, null);
  assert.equal(JSON.stringify(events).includes(projectStore.prompt), false);
  assert.equal(JSON.stringify(events).includes("keep previous output"), false);
});

test("generation history is owner-scoped and caps the requested result limit", async () => {
  setup();
  const res = await invokeHistory();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.runs, [{ generationId: "run-1", projectId: projectStore._id, userId: projectStore.user, status: "completed" }]);
  assert.equal(generationRunListCalls[0].userId, "user-a");
  assert.equal(generationRunListCalls[0].limit, 50);
  const denied = await invokeHistory("user-b");
  assert.equal(denied.statusCode, 404);
});

test("generation history rejects invalid project identifiers", async () => {
  setup();
  const res = await invokeHistory("user-a", "not-an-object-id");
  assert.equal(res.statusCode, 400);
});

test("every persisted persona controls generation context over a conflicting client value", async () => {
  for (const userType of ["non-technical", "designer", "technical"]) {
    setup();
    authenticatedUserType = userType;
    const res = await invoke();
    assert.equal(res.statusCode, 200, userType);
    assert.deepEqual(generationContextOptions, { userType }, userType);
  }
});

test("provider failure marks the attempt failed and preserves previous generated files", async () => {
  setup("provider-fails");
  const res = await invoke();
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, "PROVIDER_ERROR");
  assert.ok(res.body.requestId);
  assert.equal(projectStore.generationStatus, "failed");
  assert.equal(projectStore.generatedFiles[0].content, "keep previous output");
});

test("unauthorized staged result fails before persistence and preserves previous generated files", async () => {
  setup("staged-unauthorized");
  const res = await invoke();
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, "STAGED_COMPLETION_NOT_AUTHORIZED");
  assert.equal(savedBeforeResponse, false);
  assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
  assert.equal(projectStore.generationStatus, "failed");
});

test("a later staged-file failure preserves the previously saved project output", async () => {
  setup("staged-late-fails");
  const res = await invoke();
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, "STAGED_FILE_INCOMPLETE");
  assert.equal(projectStore.generationStatus, "failed");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
});

test("staged assembly validation failure preserves the previously saved project output", async () => {
  setup("staged-malformed");
  const res = await invoke();
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, "STAGED_FILE_INVALID");
  assert.equal(projectStore.generationStatus, "failed");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
});

test("layout identity failures preserve sanitized diagnostics and do not persist output", async () => {
  setup("layout-fails");
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => {
    if (args[0] === "Project generation failed:") logs.push(args[1]);
  };
  let res;
  try {
    res = await invoke();
  } finally {
    console.error = originalError;
  }
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, "LAYOUT_IDENTITY_INVALID");
  assert.match(res.body.message, /LAYOUT_SOURCE_PARSE_FAILED/);
  assert.equal(savedBeforeResponse, false);
  assert.equal(projectStore.generationStatus, "failed");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
  assert.equal(logs.length, 1);
  const diagnostic = JSON.parse(logs[0]);
  assert.deepEqual(diagnostic.issueCodes, ["LAYOUT_SOURCE_PARSE_FAILED", "UNDECLARED_ELEMENT_IDENTITY"]);
  assert.deepEqual(diagnostic.affectedFiles, ["frontend/src/App.jsx", "backend/src/server.js"]);
  assert.deepEqual(diagnostic.validationDiagnostics, [{ code: "LAYOUT_SOURCE_PARSE_FAILED", file: "frontend/src/App.jsx", line: 12, column: 8, message: "Parser error: Unexpected token in JSX expression" }]);
  assert.equal(JSON.stringify(diagnostic).includes("private generated source"), false);
  assert.equal(JSON.stringify(diagnostic).includes("secret.js"), false);
});

test("persistence failure marks generation failed and leaves the prior files intact", async () => {
  setup("save-fails");
  const res = await invoke();
  assert.equal(res.statusCode, 500);
  assert.equal(projectStore.generationStatus, "failed");
  assert.equal(projectStore.generatedFiles[0].content, "keep previous output");
});

test("expired generation deadline is rejected before persistence begins", async () => {
  setup("expired-before-persist");
  const res = await invoke();
  assert.equal(res.statusCode, 504);
  assert.equal(res.body.code, "GENERATION_BUDGET_EXHAUSTED");
  assert.equal(savedBeforeResponse, false);
  assert.equal(projectStore.generationStatus, "failed");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
});

test("deadline expiry before the persistence operation prevents the database write", async () => {
  const originalNow = Date.now;
  try {
    setup("expires-before-persistence-operation");
    const res = await invoke();
    assert.equal(res.statusCode, 504);
    assert.equal(res.body.code, "GENERATION_BUDGET_EXHAUSTED");
    assert.equal(savedBeforeResponse, false);
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
  } finally {
    Date.now = originalNow;
  }
});

test("an already-started persistence write is awaited even after the deadline passes", async () => {
  const originalNow = Date.now;
  const start = originalNow();
  let now = start;
  Date.now = () => now;
  try {
    setup("slow-save");
    const pending = invoke();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(persistenceStarted, true);
    now = start + 1001;
    assert.equal(projectStore.generationStatus, "generating");
    releasePersistence();
    const res = await pending;
    assert.equal(res.statusCode, 200);
    assert.equal(savedBeforeResponse, true);
    assert.equal(projectStore.generationStatus, "completed");
  } finally {
    Date.now = originalNow;
  }
});

test("competing generate requests cannot both claim and write a project", async () => {
  setup();
  const responses = await Promise.all([invoke(), invoke()]);
  assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
  assert.equal(generationCalls, 1);
  assert.equal(projectStore.generationStatus, "completed");
});

test("an owned initial generation can be stopped without persisting partial output", async () => {
  setup("wait-for-cancel");
  const pending = invoke({ userType: "non-technical", clientRequestId: "initial-stop-1" });
  await new Promise((resolve) => setImmediate(resolve));
  const staleCancel = await invokeCancel("initial-stop-newer");
  assert.equal(staleCancel.statusCode, 409);
  const cancel = await invokeCancel("initial-stop-1");
  assert.equal(cancel.statusCode, 202);
  assert.equal(cancel.body.taskStatus, "cancelling");
  const repeatedCancel = await invokeCancel("initial-stop-1");
  assert.ok([202, 409].includes(repeatedCancel.statusCode));
  const result = await pending;
  assert.equal(result.statusCode, 499);
  assert.equal(result.body.code, "GENERATION_CANCELLED");
  assert.equal(result.body.taskStatus, "cancelled");
  assert.equal(projectStore.generationStatus, "failed");
  assert.deepEqual(projectStore.generatedFiles, [{ path: "old.txt", content: "keep previous output" }]);
});

test("a superseded generation cannot overwrite the newer run's project files", async () => {
  setup();
  supersedeOnCommit = true;
  const res = await invoke();
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "GENERATION_SUPERSEDED");
  assert.equal(projectStore.generatedFiles[0].content, "keep previous output");
});

test("a stale generating record can be reclaimed using the lease timestamp", async () => {
  setup();
  projectStore.generationStatus = "generating";
  projectStore.updatedAt = new Date(Date.now() - 16 * 60 * 1000);
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.ok(lastClaimFilter.$or.some((branch) => branch.generationStatus === "generating" && branch.generationStartedAt === null && branch.updatedAt.$lt instanceof Date));
  assert.equal(projectStore.generationStatus, "completed");
});
