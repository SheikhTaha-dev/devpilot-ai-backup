const assert = require("node:assert/strict");
const test = require("node:test");
const mongoose = require("mongoose");
const {
  generateProject,
  generateProjectStaged,
  buildProviderPayload,
  createProviderCallBudget,
  requestProviderProject,
  stagedFileRequestMetadata,
  assertStagedFileRequestContract,
  createProviderMessages,
  getStagedGenerationLimits,
  normalizeStagedFileEntries,
  validateGenerationManifest,
  assertInitialFrontendOnlyManifestScope,
  validateStagedFileResponse,
  summarizeManifestShape,
  makeStagedFilePayload,
  buildStagedFileResponseFormat,
  createStagedFileResponseFormatSnapshot,
  makeStagedManifestPayload,
  makeStagedManifestRepairPayload,
  planValidatedStagedManifest,
  buildStageBDesignHandoff,
  buildStageBFunctionalHandoff,
  describeStagedFileResponse,
  buildContentAssetUsageDiagnostics,
  validateSelectedAssetUsage,
  normalizeStagedManifest,
  normalizeVisualSpecification,
  normalizeGenerationCandidate,
  assessGenerationComplexity,
  createGenerationPlan,
  COMPLEXITY_THRESHOLDS,
  calculateStagedBatchCount,
  getStagedBatchSize,
  getStagedManifestWorkloadBatchCount,
  classifyStagedManifestFile,
  planStagedFileBatches,
  selectStagedProviderFiles,
  planFollowUpScope,
  assessManifestAssetOwnership,
  assessStagedManifestAttribution,
  logStagedAssetOwnershipDiagnostics,
  calculateSafeStagedRequestWindowMs,
  calculateStagedNominalReservationMs,
  evaluateStagedBudget,
  hasDownstreamReserve,
  createStagedRequestBudget,
  createStagedLatencyEstimator,
  createIntegratedStagedLatencyEstimator,
  createStagedWorkloadProfile,
  createDownstreamReservePolicy,
  STAGED_FRONTEND_BUILDABILITY_RESERVE_MS,
  STAGED_PERSISTENCE_RESERVE_MS,
  evaluateStagedRequestBudget,
  stagedPlanningAdmission,
  assessRequirementsBudget,
  stagedPlanningTimeoutMs,
  MAX_VISUAL_SPECIFICATION_BYTES,
} = require("../src/services/projectGenerationService");
const { validateFrontendQuality } = require("../src/generation/validators/frontendQualityValidator");
const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");
const { validateLayoutIslands } = require("../src/generation/schemas/layoutIdentitySchema");
const { buildGenerationPlan, generationPlanRequiresBackend } = require("../src/generation/planning/generationPlan");
const { normalizeDesignSystemArtifact } = require("../src/generation/contracts/designSystemArtifact");
const GenerationRun = require("../src/models/GenerationRun");
const {
  createGenerationRunCollector,
  persistGenerationRunTerminal,
} = require("../src/services/generationRunService");

const files = [
  { path: "frontend/package.json", language: "json", purpose: "Frontend dependencies", dependencies: [], assetIds: [] },
  { path: "frontend/index.html", language: "html", purpose: "Frontend document", dependencies: [], assetIds: [] },
  { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
  { path: "frontend/src/App.jsx", language: "jsx", purpose: "Main page", dependencies: [], assetIds: [] },
  { path: "backend/package.json", language: "json", purpose: "Backend dependencies", dependencies: [], assetIds: [] },
  { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
  { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
  { path: "README.md", language: "markdown", purpose: "Project instructions", dependencies: [], assetIds: [] },
  { path: ".gitignore", language: "text", purpose: "Ignored files", dependencies: [], assetIds: [] },
  { path: ".env.example", language: "text", purpose: "Safe environment placeholders", dependencies: [], assetIds: [] },
];

const manifest = () => {
  const visualSpecification = validVisualSpecification();
  return {
    schemaVersion: 1,
    project: {
      name: "Cafe",
      summary: "A small cafe website.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
    },
    designProfiles: [],
    sharedContracts: "Keep the frontend entrypoint and application component exports consistent.",
    pageOwnership: [{ path: "frontend/src/App.jsx", role: "page", pages: visualSpecification.pages.map((page) => page.page) }],
    visualSpecification,
    files: files.map((file) => ({ ...file })),
  };
};

const largeManifest = (extraFileCount = 19) => ({
  ...manifest(),
  designProfiles: [validDesignProfile()],
  files: [
    ...manifest().files,
    ...Array.from({ length: extraFileCount }, (_, index) => ({
      path: `frontend/src/sections/Section${String(index + 1).padStart(2, "0")}.jsx`,
      language: "jsx",
      purpose: "Static page section",
      dependencies: [],
      assetIds: [],
    })),
  ],
});

const multiPageManifest = (pageCount) => {
  const pageFiles = Array.from({ length: pageCount }, (_, index) => ({
    path: `frontend/src/pages/Page${index + 1}.jsx`,
    language: "jsx",
    purpose: `Requested page ${index + 1}`,
    dependencies: [],
    assetIds: [],
  }));
  const value = manifest();
  const pageNames = Array.from({ length: pageCount }, (_, index) => `Page ${index + 1}`);
  value.visualSpecification.hero.page = pageNames[0];
  value.visualSpecification.pages = Array.from({ length: pageCount }, (_, index) => ({
    page: pageNames[index] || `Page${index + 1}`,
    sections: [{ id: "hero", purpose: `Introduce page ${index + 1}`, layout: "Editorial composition", content: "Heading and primary action", treatment: "Clear visual hierarchy" }],
  }));
  value.files = value.files.map((file) => file.path === "frontend/src/App.jsx"
    ? { ...file, purpose: "Application route composition", dependencies: pageFiles.map((page) => page.path) }
    : { ...file });
  value.files.push(...pageFiles);
  value.pageOwnership = [
    { path: "frontend/src/App.jsx", role: "shared", pages: pageNames },
    ...pageFiles.map((file, index) => ({ path: file.path, role: "page", pages: [pageNames[index]] })),
  ];
  return value;
};

const sourceByPath = {
  "frontend/package.json": '{"name":"cafe","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}',
  "frontend/index.html": '<!doctype html><html><body><div id="root"></div></body></html>',
  "frontend/src/main.jsx": 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);',
  "frontend/src/App.jsx": 'export default function App() { return <main><h1>Cafe</h1><p>Welcome.</p></main>; }',
  "backend/package.json": '{"name":"cafe-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}',
  "backend/src/server.js": 'const app = require("./app"); app.listen(3000);',
  "backend/src/app.js": 'module.exports = require("express")();',
  "README.md": "# Cafe\nA generated cafe website.",
  ".gitignore": "node_modules\n.env",
  ".env.example": "MONGO_URI=mongodb://localhost:27017/example",
};

function repairedQualityProject() {
  return {
    schemaVersion: 1,
    project: manifest().project,
    designProfiles: [],
    files: [
      ...Object.entries(sourceByPath).map(([path, content]) => ({
        path,
        language: files.find((file) => file.path === path).language,
        content: path === "frontend/src/main.jsx" ? content.replace('import App from "./App.jsx";', 'import "./style.css"; import App from "./App.jsx";')
          : path === "frontend/src/App.jsx" ? 'export default function App() { return <><nav><a href="/">Home</a></nav><main><h1>Cafe</h1></main></>; }'
            : content,
      })),
      { path: "frontend/src/style.css", language: "css", content: "nav { display:flex; gap:1rem; } a { color:#222; text-decoration:none; } @media (max-width:600px) { nav { flex-wrap:wrap; } }" },
    ],
  };
}

const context = () => ({
  project: { prompt: "Create a small cafe website" },
  requirements: { pages: ["Home"] },
  visualReferences: [],
  assetManifest: [],
  attachments: [],
});

const frontendOnlyManifest = () => {
  const value = manifest();
  value.project = {
    ...value.project,
    stack: ["React", "Vite"],
    entrypoints: { frontend: "frontend/src/main.jsx" },
  };
  value.packageConfiguration = {
    frontendDependencies: { ...value.packageConfiguration.frontendDependencies },
  };
  value.files = value.files.filter((file) => !file.path.startsWith("backend/"));
  return value;
};

function targetedFollowUpContext(instruction) {
  const existing = Object.entries({
    ...sourceByPath,
    "frontend/src/style.css": "* { box-sizing: border-box; } body { margin: 0; background: #111; color: #fff; }",
  }).map(([path, content]) => ({
    path,
    language: files.find((file) => file.path === path)?.language || (path.endsWith(".css") ? "css" : "javascript"),
    content: path === "frontend/src/main.jsx" ? `import "./style.css"; ${content}` : content,
  }));
  return {
    ...context(),
    project: { prompt: "Create a three-page cafe website", name: "Cafe" },
    requirements: { pages: ["Home", "About", "Contact"], devices: ["Desktop", "Tablet"] },
    existingGeneratedFiles: existing,
    conversation: [{ role: "user", content: "Create a three-page cafe website" }],
    followUpInstruction: instruction,
  };
}

function inspirationBackedFollowUpContext(instruction, inspiration = {}) {
  return {
    ...targetedFollowUpContext(instruction),
    inspirations: [
      {
        id: inspiration.id || "cafe-reference",
        source: inspiration.source || "devpilot",
        title: inspiration.title || "Cafe visual reference",
        category: inspiration.category || "Minimal cafe",
        type: inspiration.type || "Website inspiration",
        style: inspiration.style || "Warm editorial",
        referenceImage: inspiration.referenceImage || { path: "inspirations/cafe.png" },
      },
    ],
  };
}

function homepageContactFollowUpContext(instruction, { includeSeparateContactPage = true, includeHomepageOwner = true } = {}) {
  const value = targetedFollowUpContext(instruction);
  const homePage = {
    path: "frontend/src/pages/HomePage.jsx",
    language: "jsx",
    content: 'import ContactForm from "../components/ContactForm.jsx"; export default function HomePage() { return <main><ContactForm /></main>; }',
  };
  const contactForm = {
    path: "frontend/src/components/ContactForm.jsx",
    language: "jsx",
    content: 'import "../style.css"; export default function ContactForm() { return <section><h2>Contact</h2><form><input aria-label="Email" /></form></section>; }',
  };
  if (includeHomepageOwner) value.existingGeneratedFiles.push(homePage);
  value.existingGeneratedFiles.push(contactForm);
  if (includeSeparateContactPage) {
    value.existingGeneratedFiles.push({
      path: "frontend/src/pages/Contact.jsx",
      language: "jsx",
      content: 'import "../style.css"; export default function Contact() { return <main><h1>Contact page</h1></main>; }',
    });
  }
  return value;
}

test("whole-project and staged outputs normalize to the canonical candidate contract", () => {
  const layoutIslands = { version: 1, islands: [] };
  const wholeProject = normalizeGenerationCandidate({
    schemaVersion: 1,
    project: manifest().project,
    files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }],
    designProfiles: [{ referenceId: "reference", mood: "calm" }],
    layoutIslands,
  });
  const stagedProject = normalizeGenerationCandidate({
    schemaVersion: 1,
    project: manifest().project,
    files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }],
    designProfiles: [{ referenceId: "reference", mood: "calm" }],
    layoutIslands,
  });

  assert.deepEqual(stagedProject, wholeProject);
  assert.deepEqual(Object.keys(wholeProject).sort(), ["designProfiles", "files", "layoutIslands", "project", "schemaVersion"]);
  assert.equal(wholeProject.files.length, 1);
  assert.deepEqual(wholeProject.layoutIslands, layoutIslands);
});

test("canonical candidate normalization preserves optional metadata safely", () => {
  const candidate = normalizeGenerationCandidate({
    schemaVersion: 1,
    project: manifest().project,
    files: files.map((file) => ({ ...file, content: "content" })),
  });

  assert.deepEqual(candidate.designProfiles, []);
  assert.equal(Object.prototype.hasOwnProperty.call(candidate, "layoutIslands"), false);
  assert.equal(candidate.files.length, files.length);
  assert.throws(() => normalizeGenerationCandidate(null), /invalid generation candidate/i);
  assert.throws(() => normalizeGenerationCandidate({ files: "invalid" }), /file collection/i);
});

test("optional visual specifications normalize safely without changing required manifest behavior", () => {
  const assetContext = contentAssetContext();
  const raw = validVisualSpecification({ assetId: "hero-photo", assetPurpose: "provider-authored-value" });
  const normalized = normalizeVisualSpecification(JSON.stringify(raw), assetContext);
  assert.ok(normalized);
  assert.equal(normalized.version, 1);
  assert.equal(normalized.pages[0].sections[0].id, "hero");
  assert.equal(normalized.media[0].assetId, "hero-photo");
  assert.equal(normalized.media[0].assetPurpose, "content-image", "saved trusted role replaces provider-authored role text");
  assert.equal(JSON.stringify(normalized).includes("res.cloudinary.com"), false, "visual planning metadata never carries asset URLs");
  assert.ok(Buffer.byteLength(JSON.stringify(normalized), "utf8") <= MAX_VISUAL_SPECIFICATION_BYTES);

  const value = manifest();
  value.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["hero-photo"];
  value.visualSpecification = JSON.stringify(raw);
  const normalizedManifest = normalizeStagedManifest(value, assetContext);
  assert.equal(validateGenerationManifest(normalizedManifest, assetContext, getStagedGenerationLimits()).valid, true);
  assert.deepEqual(normalizedManifest.visualSpecification, normalized);
  assert.deepEqual(normalizedManifest.files.map((file) => file.path), value.files.map((file) => file.path));
  assert.equal(normalizedManifest.sharedContracts, value.sharedContracts);
});

test("missing or invalid visual specifications are retained as blocking staged-plan findings", () => {
  const withoutSpecificationValue = manifest();
  delete withoutSpecificationValue.visualSpecification;
  const withoutSpecification = normalizeStagedManifest(withoutSpecificationValue, context());
  assert.equal(Object.prototype.hasOwnProperty.call(withoutSpecification, "visualSpecification"), false);
  assert.equal(validateGenerationManifest(withoutSpecification, context(), getStagedGenerationLimits()).valid, true);
  const missingPlanCheck = validateGenerationManifest(withoutSpecification, context(), getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(missingPlanCheck.valid, false);
  assert.ok(missingPlanCheck.issues.includes("MISSING_DESIGN_PLAN"));

  const invalidCases = [
    { version: 1 },
    "{not valid JSON",
    validVisualSpecification({ assetId: "invented-asset", assetPurpose: "content-image" }),
    { ...validVisualSpecification(), unexpectedUrl: "https://untrusted.example/image.jpg" },
  ];
  for (const visualSpecification of invalidCases) {
    const value = { ...manifest(), visualSpecification };
    const normalized = normalizeStagedManifest(value, context());
    assert.equal(Object.prototype.hasOwnProperty.call(normalized, "visualSpecification"), false);
    assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
    const invalidPlanCheck = validateGenerationManifest(normalized, context(), getStagedGenerationLimits(), { requireDesignPlan: true });
    assert.equal(invalidPlanCheck.valid, false);
    assert.ok(invalidPlanCheck.issues.some((code) => code.includes("DESIGN_PLAN")));
    assert.deepEqual(normalized.files.map((file) => file.path), manifest().files.map((file) => file.path));
  }
});

test("Stage A requires a compact design plan after the complete manifest contract", () => {
  const payload = makeStagedManifestPayload(
    buildProviderPayload({ ...context(), requirements: { pages: ["Home", "About", "Services", "Work", "Contact"] } }, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    getStagedGenerationLimits(),
    { ...context(), requirements: { pages: ["Home", "About", "Services", "Work", "Contact"] } },
  );
  const system = payload.messages.find((message) => message.role === "system").content;
  assert.match(system, /PLAN IN THIS STRICT PRIORITY ORDER/);
  assert.match(system, /declare every canonical required file/);
  assert.match(system, /make every dependency exactly name a declared prerequisite/);
  assert.match(system, /Select every optional runtime frontend package required by the planned implementation/);
  assert.match(system, /include every selected package with an approved safe version in packageConfiguration\.frontendDependencies/);
  assert.match(system, /Globally supported optional packages are choices available during Stage A planning; they are not automatically declared or available/);
  assert.match(system, /Do not plan source imports for an optional package omitted from frontendDependencies/);
  assert.match(system, /File-level files\[\]\.dependencies are local project-file prerequisites only/);
  assert.match(system, /external packages such as react-router-dom, clsx, and axios only in packageConfiguration\.frontendDependencies/);
  assert.match(
    system,
    /"path":"frontend\/src\/App\.jsx","language":"jsx","purpose":"\.\.\.","dependencies":\[\],"assetIds":\[\]/,
  );
  assert.match(
    system,
    /"path":"frontend\/src\/main\.jsx","language":"jsx","purpose":"\.\.\.","dependencies":\["frontend\/src\/App\.jsx"\],"assetIds":\[\]/,
  );
  assert.doesNotMatch(
    system,
    /"path":"frontend\/src\/App\.jsx"[^}]*"dependencies":\["frontend\/src\/main\.jsx"\]/,
  );
  assert.match(system, /main\.jsx imports and therefore depends on frontend\/src\/App\.jsx; App\.jsx does not depend on main\.jsx/);
  assert.match(system, /MANDATORY STAGED DESIGN PLAN/);
  assert.match(system, /visualSpecification is mandatory for this staged manifest/);
  assert.doesNotMatch(system, /omit visualSpecification entirely/i);
  assert.match(system, /CATEGORY-AWARE PLANNING/);
  assert.match(system, /For portfolios, agencies, restaurants, travel, e-commerce, and other media-led categories/);
  assert.match(system, /meaningful image\/media slots/);
  assert.match(system, /Avoid duplicate desktop\/mobile navigation trees/);

  const noOptionalManifest = multiPageManifest(5);
  delete noOptionalManifest.visualSpecification;
  const noOptionalMetadata = normalizeStagedManifest(noOptionalManifest, {
    ...context(),
    requirements: { pages: ["Home", "About", "Services", "Work", "Contact"] },
  });
  assert.equal(validateGenerationManifest(noOptionalMetadata, context(), getStagedGenerationLimits()).valid, true);
  assert.equal(Object.prototype.hasOwnProperty.call(noOptionalMetadata, "visualSpecification"), false);
  assert.equal(validateGenerationManifest(noOptionalMetadata, context(), getStagedGenerationLimits(), { requireDesignPlan: true }).valid, false);
});

test("Stage B restricts optional imports to the accepted project dependency configuration", () => {
  const providerPayload = buildProviderPayload(context(), "gpt-4.1-mini");
  const requested = [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "Application", dependencies: [], assetIds: [] }];
  const undeclaredManifest = manifest();
  const undeclaredPayload = makeStagedFilePayload(
    providerPayload,
    undeclaredManifest,
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
  );
  const undeclaredInstructions = JSON.stringify(undeclaredPayload.messages);
  assert.match(undeclaredInstructions, /exact project-specific allowlist for frontend runtime package imports/);
  assert.match(undeclaredInstructions, /\[\\"react\\",\\"react-dom\\"\]/);
  assert.match(undeclaredInstructions, /Globally supported optional packages are not automatically declared or available/);
  assert.match(undeclaredInstructions, /prop-types is not declared for this project: do not import prop-types or generate PropTypes declarations/);
  assert.match(undeclaredInstructions, /implement components without PropTypes instead/);
  assert.match(undeclaredInstructions, /Preserve the accepted package configuration exactly when generating frontend\/package\.json/);
  assert.match(undeclaredInstructions, /Every \.js, \.jsx, \.ts, and \.tsx file must contain syntactically valid source for its extension/);
  assert.match(undeclaredInstructions, /CSS rules, selectors, declarations, and blocks belong in \.css files, not directly in JavaScript or JSX source/);
  assert.match(undeclaredInstructions, /Never emit raw CSS tokens such as #1d4ed8, 24px, 1\.5rem, or 100vh outside strings or other valid JavaScript expressions/);
  assert.match(undeclaredInstructions, /For React inline styles, use valid object syntax such as \{ color: \\\"#1d4ed8\\\", padding: \\\"24px\\\" \}/);
  assert.match(undeclaredInstructions, /Properly declared CSS-in-JS and valid template literals remain allowed/);

  const declaredManifest = manifest();
  declaredManifest.packageConfiguration.frontendDependencies = {
    ...declaredManifest.packageConfiguration.frontendDependencies,
    "lucide-react": "^0.468.0",
    "prop-types": "15.8.1",
  };
  const declaredPayload = makeStagedFilePayload(
    providerPayload,
    declaredManifest,
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
  );
  const declaredInstructions = JSON.stringify(declaredPayload.messages);
  assert.match(declaredInstructions, /\[\\"lucide-react\\",\\"prop-types\\",\\"react\\",\\"react-dom\\"\]/);
  assert.match(declaredInstructions, /prop-types is declared for this project and may be imported/);
  assert.match(declaredInstructions, /Import runtime packages only when they are declared in that configuration/);
});

test("Stage B builds a strict batch-specific file response schema", () => {
  const requested = [
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application", dependencies: [], assetIds: [] },
    { path: "frontend/src/styles.css", language: "css", purpose: "Styles", dependencies: [], assetIds: [] },
  ];
  const payload = makeStagedFilePayload(
    buildProviderPayload(context(), "gpt-4.1-mini"),
    manifest(),
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
  );
  const responseFormat = payload.response_format;
  const schema = responseFormat.json_schema.schema;
  const entry = schema.properties.files.items;
  assert.equal(responseFormat.type, "json_schema");
  assert.equal(responseFormat.json_schema.name, "devpilot_staged_file_batch");
  assert.equal(responseFormat.json_schema.strict, true);
  assert.deepEqual(schema.required, ["files"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(entry.properties).sort(), ["content", "language", "path"]);
  assert.deepEqual([...entry.required].sort(), ["content", "language", "path"]);
  assert.equal(entry.additionalProperties, false);
  assert.deepEqual(entry.properties.path.enum, requested.map((file) => file.path));
  assert.deepEqual(entry.properties.language.enum, ["jsx", "css"]);
  assert.equal(entry.properties.content.type, "string");
});

test("Stage B Luna and Sol batches inherit the reasoning policy and configured output limit", () => {
  const requested = [
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application", dependencies: [], assetIds: [] },
  ];
  const payload = makeStagedFilePayload(
    buildProviderPayload(context(), "gpt-6-luna"),
    manifest(),
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
  );
  assert.equal(payload.reasoning_effort, "medium");
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "temperature"), false);
  assert.equal(payload.max_completion_tokens, 16000);
  const solPayload = makeStagedFilePayload(
    buildProviderPayload(context(), "gpt-6.1-sol"),
    manifest(),
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
  );
  assert.equal(solPayload.reasoning_effort, "medium");
  assert.equal(Object.prototype.hasOwnProperty.call(solPayload, "temperature"), false);
  assert.equal(solPayload.max_completion_tokens, 16000);
});

test("Stage B response schemas are isolated per batch and snapshot their expected identity", () => {
  const firstBatch = [{ path: "frontend/src/App.jsx", language: "jsx" }];
  const secondBatch = [{ path: "frontend/src/styles.css", language: "css" }];
  const first = createStagedFileResponseFormatSnapshot(firstBatch);
  const second = createStagedFileResponseFormatSnapshot(secondBatch);
  assert.deepEqual(first.responseFormat.json_schema.schema.properties.files.items.properties.path.enum, [firstBatch[0].path]);
  assert.deepEqual(second.responseFormat.json_schema.schema.properties.files.items.properties.path.enum, [secondBatch[0].path]);
  assert.notEqual(first.schemaFingerprint, second.schemaFingerprint);
  first.responseFormat.json_schema.schema.properties.files.items.properties.content.type = "number";
  assert.equal(first.schemaFingerprint, createStagedFileResponseFormatSnapshot(firstBatch).schemaFingerprint);
  assert.equal(first.responseFormat.json_schema.schema.properties.files.items.properties.content.type, "number");
  assert.equal(second.responseFormat.json_schema.schema.properties.files.items.properties.content.type, "string");
});

test("Stage B strict response contract is checked at the real fetch boundary", async () => {
  await withProvider(async () => {
    const stageManifest = manifest();
    const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const schema = body.response_format.json_schema.schema;
      assert.equal(body.response_format.type, "json_schema");
      assert.equal(body.response_format.json_schema.strict, true);
      assert.equal(body.response_format.json_schema.name, "devpilot_staged_file_batch");
      assert.deepEqual(schema.required, ["files"]);
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.properties.files.items.required.sort(), ["content", "language", "path"]);
      assert.equal(schema.properties.files.items.additionalProperties, false);
      assert.deepEqual(schema.properties.files.items.properties.path.enum, ["frontend/src/App.jsx"]);
      return successResponse({ files: requestedFiles.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "strict-stage-b-fetch-boundary",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("strict-stage-b-fetch-boundary", 24),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(context()),
      followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
    });
    assert.deepEqual(result.files.map((file) => file.path), ["frontend/src/App.jsx"]);
    assert.equal(calls, 1);
  });
});

test("Stage B contract drift fails before fetch without falling back to JSON mode", async () => {
  await withProvider(async () => {
    const requested = [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "Application", dependencies: [], assetIds: [] }];
    const payload = makeStagedFilePayload(
      buildProviderPayload(context(), "gpt-4.1-mini"),
      manifest(),
      requested,
      [],
      new Map(),
      getStagedGenerationLimits(),
    );
    payload.response_format.json_schema.schema.properties.files.items.properties.content.type = "number";
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return successResponse({ files: [] });
    };
    await assert.rejects(requestProviderProject(payload, "test-only", {
      generationId: "strict-stage-b-contract-drift",
      phase: "staged-file-generation",
      deadlineAt: Date.now() + 10000,
      requireStagedFileContract: true,
    }), (error) => error.code === "STAGED_FILE_REQUEST_CONTRACT_INVALID");
    assert.equal(calls, 0);
    assert.equal(stagedFileRequestMetadata(payload, "staged-file-generation").schemaIdentityMatchesExpected, false);
  });
});

test("Stage B sends compact batch context without repeating the full response contract", () => {
  const providerPayload = buildProviderPayload(context(), "gpt-4.1-mini");
  const value = manifest();
  value.files.push(
    { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/Services.jsx", language: "jsx", purpose: "Services page", dependencies: [], assetIds: [] },
  );
  const requested = [value.files.find((file) => file.path === "frontend/src/App.jsx")];
  requested[0].dependencies = ["frontend/src/pages/About.jsx"];
  const completed = [
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: "export default function About(){return null;}" },
    { path: "frontend/package.json", language: "json", content: '{"dependencies":{"react":"^19.0.0"}}' },
    { path: "backend/package.json", language: "json", content: '{"dependencies":{"express":"^5.0.0"}}' },
  ];
  const payload = makeStagedFilePayload(
    providerPayload,
    value,
    requested,
    completed,
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
  );
  const userTexts = payload.messages.find((message) => message.role === "user").content
    .filter((part) => part.type === "text")
    .map((part) => part.text);
  const contextValue = stagedProjectContextFromBody({ messages: payload.messages });
  assert.equal(userTexts.some((text) => text.includes("For this Stage B response only")), false);
  assert.equal(userTexts.some((text) => text.includes("Return exactly these requested paths")), false);
  assert.deepEqual(requestedFilesFromBody({ messages: payload.messages }), [{
    path: "frontend/src/App.jsx",
    language: "jsx",
  }]);
  assert.deepEqual(contextValue.manifestFileIndex.map((file) => file.path), value.files.map((file) => file.path));
  assert.deepEqual(contextValue.relevantManifestFiles.map((file) => file.path).sort(), [
    "frontend/src/App.jsx",
    "frontend/src/pages/About.jsx",
  ]);
  assert.deepEqual(contextValue.requestedFiles, [{
    path: "frontend/src/App.jsx",
    language: "jsx",
  }]);
  const requestedManifestEntry = contextValue.relevantManifestFiles.find((file) => file.path === "frontend/src/App.jsx");
  assert.deepEqual(requestedManifestEntry, {
    path: "frontend/src/App.jsx",
    language: "jsx",
    purpose: "Main page",
    dependencies: ["frontend/src/pages/About.jsx"],
    assetIds: [],
  });
  assert.equal(Object.prototype.hasOwnProperty.call(contextValue, "completeManifest"), false);
  assert.deepEqual(contextValue.completedDependencyFiles.map((file) => file.path), ["frontend/src/pages/About.jsx"]);
  assert.equal(contextValue.completedDependencyFiles.some((file) => file.path.endsWith("package.json")), false);
  assert.ok(contextValue.relevantManifestFiles.length < contextValue.manifestFileIndex.length);

  const explicitPackageDependency = [{
    ...requested[0],
    dependencies: ["frontend/src/pages/About.jsx", "frontend/package.json"],
  }];
  const explicitPackagePayload = makeStagedFilePayload(
    providerPayload,
    value,
    explicitPackageDependency,
    completed,
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
  );
  const explicitPackageContext = stagedProjectContextFromBody({ messages: explicitPackagePayload.messages });
  assert.deepEqual(explicitPackageContext.completedDependencyFiles.map((file) => file.path), [
    "frontend/src/pages/About.jsx",
    "frontend/package.json",
  ]);
});

test("Stage B receives the mandatory shared design handoff for the relevant batch", () => {
  const stageManifest = manifest();
  stageManifest.designProfiles = [validDesignProfile({ referenceId: "design-1", mood: "editorial" })];
  const designContext = {
    ...context(),
    requirements: {
      pages: ["Home", "About"],
      devices: ["Desktop", "Mobile"],
      designPreferences: ["Primary color: #1d4ed8", "Secondary color: #f59e0b"],
    },
  };
  const payload = makeStagedFilePayload(
    buildProviderPayload(designContext, "gpt-4.1-mini"),
    stageManifest,
    [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")],
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    designContext,
  );
  const stageContext = stagedProjectContextFromBody(payload);
  assert.equal(stageContext.designHandoff.source, "stage-a-visual-specification");
  assert.deepEqual(stageContext.designHandoff.sharedDesignSystem.shell, stageManifest.visualSpecification.sharedShell);
  assert.deepEqual(stageContext.designHandoff.sharedDesignSystem.responsive, stageManifest.visualSpecification.responsive);
  assert.deepEqual(stageContext.designHandoff.pages.map((page) => page.page), stageManifest.visualSpecification.pages.map((page) => page.page));
});

test("Stage B uses the normalized plan handoff instead of reconstructing design guidance", () => {
  const stageManifest = manifest();
  stageManifest.visualSpecification = validVisualSpecification();
  const payload = makeStagedFilePayload(
    buildProviderPayload(context(), "gpt-4.1-mini"),
    stageManifest,
    [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")],
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    context(),
  );
  const stageContext = stagedProjectContextFromBody(payload);
  assert.equal(Object.prototype.hasOwnProperty.call(stageContext, "visualSpecification"), false);
  assert.deepEqual(stageContext.designHandoff.sharedDesignSystem.shell, stageManifest.visualSpecification.sharedShell);
  assert.deepEqual(stageContext.designHandoff.sharedDesignSystem.designSystem, stageManifest.visualSpecification.designSystem);
});

test("Stage B reuses an accepted visual artifact without changing page-specific handoffs", () => {
  const stageManifest = manifest();
  stageManifest.visualSpecification = validVisualSpecification();
  const stageContext = {
    ...context(),
    requirements: { pages: ["Home", "About", "Services", "Portfolio", "Contact"], devices: ["Desktop", "Mobile"] },
  };
  const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
  const providerPayload = buildProviderPayload(stageContext, "gpt-4.1-mini");
  const validatedArtifact = normalizeDesignSystemArtifact({
    visualSpecification: stageManifest.visualSpecification,
    generationPlan: stageContext.generationPlan,
    requestedPages: stageContext.requirements.pages,
  }).artifact;
  assert.ok(validatedArtifact);
  const regularPayload = makeStagedFilePayload(
    providerPayload,
    stageManifest,
    requestedFiles,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    stageContext,
  );
  const reusedPayload = makeStagedFilePayload(
    providerPayload,
    stageManifest,
    requestedFiles,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    stageContext,
    { validatedDesignArtifact: validatedArtifact },
  );
  assert.deepEqual(
    stagedProjectContextFromBody(regularPayload).designHandoff,
    stagedProjectContextFromBody(reusedPayload).designHandoff,
  );
});

test("metadata-aware batch planning is deterministic, dependency-safe, bounded, and distributes large pages", () => {
  const planningFiles = [
    { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: [], assetIds: ["hero"] },
    { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page", dependencies: [], assetIds: [] },
    { path: "frontend/src/pages/Services.jsx", language: "jsx", purpose: "Services page", dependencies: [], assetIds: [] },
    { path: "frontend/package.json", language: "json", purpose: "Frontend dependencies", dependencies: [], assetIds: [] },
    { path: "backend/package.json", language: "json", purpose: "Backend dependencies", dependencies: [], assetIds: [] },
    { path: "README.md", language: "markdown", purpose: "Project guide", dependencies: [], assetIds: [] },
    { path: ".gitignore", language: "text", purpose: "Ignored files", dependencies: [], assetIds: [] },
    { path: ".env.example", language: "text", purpose: "Safe placeholders", dependencies: [], assetIds: [] },
    { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application routes", dependencies: ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx", "frontend/src/pages/Services.jsx"], assetIds: [] },
    { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: ["frontend/src/App.jsx"], assetIds: [] },
    { path: "backend/src/server.js", language: "javascript", purpose: "Backend entrypoint", dependencies: ["backend/src/app.js"], assetIds: [] },
  ];
  const first = planStagedFileBatches(planningFiles, 4);
  const second = planStagedFileBatches(planningFiles, 4);
  assert.deepEqual(second, first);
  assert.equal(first.length, 4);
  assert.ok(first.every((batch) => batch.length <= 4));
  const flattened = first.flat();
  assert.equal(flattened.length, planningFiles.length);
  assert.equal(new Set(flattened.map((file) => file.path)).size, planningFiles.length);
  const generatedIndex = new Map(flattened.map((file, index) => [file.path, index]));
  flattened.forEach((file) => file.dependencies.forEach((dependency) => {
    assert.ok(generatedIndex.get(dependency) < generatedIndex.get(file.path), `${dependency} precedes ${file.path}`);
  }));
});

test("a 21-file workload uses the minimum six batches without violating dependencies", () => {
  const planningFiles = Array.from({ length: 21 }, (_, index) => ({
    path: `frontend/src/generated/File${String(index + 1).padStart(2, "0")}.jsx`,
    language: "jsx",
    purpose: "Generated implementation file",
    dependencies: index === 0 ? ["frontend/src/generated/File20.jsx"] : [],
    assetIds: [],
  }));
  const batches = planStagedFileBatches(planningFiles, 4);
  assert.deepEqual(batches.map((batch) => batch.length), [4, 4, 4, 4, 4, 1]);
  const flattened = batches.flat();
  assert.equal(flattened.length, planningFiles.length);
  assert.equal(new Set(flattened.map((file) => file.path)).size, planningFiles.length);
  const batchIndex = new Map(flattened.map((file, index) => [file.path, index]));
  assert.ok(batchIndex.get("frontend/src/generated/File20.jsx") < batchIndex.get("frontend/src/generated/File01.jsx"));
});

test("deterministic README synthesis reduces provider files and representative batch counts", () => {
  const workload = (totalFiles) => [
    { path: "README.md", language: "markdown", purpose: "Project guide", dependencies: [], assetIds: [] },
    ...Array.from({ length: totalFiles - 1 }, (_, index) => ({
      path: `frontend/src/generated/File${String(index + 1).padStart(2, "0")}.jsx`,
      language: "jsx",
      purpose: "Generated implementation file",
      dependencies: [],
      assetIds: [],
    })),
  ];

  for (const [fileCount, beforeBatches, afterBatches] of [[21, 6, 5], [17, 5, 4]]) {
    const planned = workload(fileCount);
    const selected = selectStagedProviderFiles(planned);
    assert.equal(selected.synthesizeReadme, true);
    assert.equal(selected.files.length, fileCount - 1);
    assert.equal(planStagedFileBatches(planned, 4).length, beforeBatches);
    assert.equal(planStagedFileBatches(selected.files, 4).length, afterBatches);
  }

  const dependencyBound = workload(17);
  dependencyBound[1].dependencies = ["README.md"];
  const preserved = selectStagedProviderFiles(dependencyBound);
  assert.equal(preserved.synthesizeReadme, false);
  assert.equal(preserved.files.length, dependencyBound.length);
  assert.equal(selectStagedProviderFiles(workload(17), { allowDeterministicReadme: false }).files.length, 17);
});

test("potentially large entrypoints and global styles are not grouped together while small files stay batched", () => {
  const planningFiles = [
    { path: "frontend/src/main.jsx", language: "jsx", purpose: "Frontend entrypoint", dependencies: [], assetIds: [] },
    { path: "frontend/src/styles/global.css", language: "css", purpose: "Global stylesheet", dependencies: [], assetIds: [] },
    { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
    { path: "backend/src/server.js", language: "javascript", purpose: "Backend server", dependencies: ["backend/src/app.js"], assetIds: [] },
    { path: "frontend/src/utils/format.js", language: "javascript", purpose: "Formatting helper", dependencies: [], assetIds: [] },
    { path: "frontend/src/utils/constants.js", language: "javascript", purpose: "Shared constants", dependencies: [], assetIds: [] },
    { path: "README.md", language: "markdown", purpose: "Project guide", dependencies: [], assetIds: [] },
  ];
  const batches = planStagedFileBatches(planningFiles, 4);
  const largePaths = new Set(["frontend/src/styles/global.css", "backend/src/app.js", "backend/src/server.js"]);
  assert.ok(batches.every((batch) => batch.filter((file) => largePaths.has(file.path)).length <= 1));

  const smallFiles = Array.from({ length: 8 }, (_, index) => ({
    path: `frontend/src/utils/helper${index + 1}.js`,
    language: "javascript",
    purpose: "Small helper",
    dependencies: [],
    assetIds: [],
  }));
  const smallBatches = planStagedFileBatches(smallFiles, 4);
  assert.deepEqual(smallBatches.map((batch) => batch.length), [4, 4]);

  const mixedFiles = [
    ...Array.from({ length: 12 }, (_, index) => ({
      path: `frontend/src/utils/mixed-helper${index + 1}.js`,
      language: "javascript",
      purpose: "Small helper",
      dependencies: [],
      assetIds: [],
    })),
    { path: "frontend/src/styles/global.css", language: "css", purpose: "Global stylesheet", dependencies: [], assetIds: [] },
    { path: "backend/src/app.js", language: "javascript", purpose: "Express app", dependencies: [], assetIds: [] },
    { path: "backend/src/server.js", language: "javascript", purpose: "Backend server", dependencies: ["backend/src/app.js"], assetIds: [] },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: [], assetIds: ["hero"] },
    { path: "frontend/src/components/Hero.jsx", language: "jsx", purpose: "Hero component", dependencies: [], assetIds: ["hero"] },
  ];
  const mixedBatches = planStagedFileBatches(mixedFiles, 4);
  assert.deepEqual(mixedBatches.map((batch) => batch.length), [4, 4, 4, 4, 1]);
  assert.ok(mixedBatches.every((batch) => batch.filter((file) => largePaths.has(file.path) || file.assetIds?.length).length <= 1));
});

test("capacity benchmark fixtures preserve required files and expose bounded staged workload estimates", () => {
  const ordinaryFiles = (count) => Array.from({ length: count }, (_, index) => ({
    path: `frontend/src/utils/benchmark${index + 1}.js`,
    language: "javascript",
    purpose: "Small helper",
    dependencies: [],
    assetIds: [],
  }));
  const riskFile = (path, purpose, assetIds = []) => ({
    path,
    language: path.endsWith(".css") ? "css" : path.endsWith("app.js") || path.endsWith("server.js") ? "javascript" : "jsx",
    purpose,
    dependencies: [],
    assetIds,
  });
  const fixtures = {
    simpleThreePage: ordinaryFiles(12),
    realisticFivePagePortfolio: [
      ...ordinaryFiles(14),
      riskFile("frontend/src/styles/global.css", "Global stylesheet"),
      riskFile("frontend/src/pages/Portfolio.jsx", "Portfolio page", ["hero"]),
      riskFile("backend/src/app.js", "Express app"),
      riskFile("backend/src/server.js", "Backend server"),
      riskFile("frontend/src/pages/Contact.jsx", "Contact page"),
    ],
    fivePageCorporate: [
      ...ordinaryFiles(16),
      riskFile("frontend/src/styles/theme.css", "Theme stylesheet"),
      riskFile("backend/src/app.js", "Express app"),
      riskFile("backend/src/server.js", "Backend server"),
      riskFile("frontend/src/pages/Home.jsx", "Home page", ["hero"]),
    ],
    complexSevenPage: [
      ...ordinaryFiles(22),
      riskFile("frontend/src/styles/global.css", "Global stylesheet"),
      riskFile("backend/src/app.js", "Express app"),
      riskFile("backend/src/server.js", "Backend server"),
      riskFile("frontend/src/pages/Work.jsx", "Portfolio page", ["hero"]),
      riskFile("frontend/src/pages/Contact.jsx", "Contact page", ["contact"]),
    ],
  };
  const expectedBatchCounts = {
    simpleThreePage: [4, 4, 4],
    realisticFivePagePortfolio: [4, 4, 4, 4, 3],
    fivePageCorporate: [4, 4, 4, 4, 4],
    complexSevenPage: [4, 4, 4, 4, 4, 4, 3],
  };
  const reserve = createDownstreamReservePolicy({
    visualReferences: [{ role: "visual-inspiration", url: "data:image/png;base64,dGVzdA==" }],
  });

  for (const [name, filesForFixture] of Object.entries(fixtures)) {
    const batches = planStagedFileBatches(filesForFixture, 4);
    assert.deepEqual(batches.map((batch) => batch.length), expectedBatchCounts[name]);
    assert.equal(new Set(batches.flat().map((file) => file.path)).size, filesForFixture.length);
    assert.ok(batches.every((batch) => batch.length <= 4));
    const budget = createStagedRequestBudget(
      Date.now() + 270000,
      `capacity-${name}`,
      batches.map((batch) => ({ kind: "batch", phase: "staged-file-generation", fileCount: batch.length })),
      {},
      reserve,
    ).preview({ requestKind: "workflow", currentRequestMs: 0, requestedFileCount: 1 });
    assert.equal(budget.permitted, true);
    assert.equal(budget.estimatedFutureProviderWorkMs, batches.length * 10000);
    assert.equal(budget.remainingDownstreamReserveMs, 93000);
  }
});

const visualContext = () => ({
  ...context(),
  visualReferences: [{
    assetId: "reference-cafe",
    role: "visual-inspiration",
    purpose: "design-reference",
    placement: "hero",
    placementDetails: "Use for the landing page hero style",
    customPurpose: "",
    instructions: "Use the warm palette",
    label: "Cafe reference",
    mimeType: "image/png",
    url: "data:image/png;base64,dGVzdA==",
  }],
});

const contentAssetContext = () => ({
  ...context(),
  assetManifest: [{
    assetId: "hero-photo",
    purpose: "content-image",
    placement: "hero",
    placementDetails: "Lead visual",
    instructions: "Keep the subject visible",
    trustedReference: "https://res.cloudinary.com/example/image/upload/hero-photo.png",
    content: "image-input",
  }],
  visualReferences: [{
    assetId: "hero-photo",
    role: "content-asset",
    purpose: "content-image",
    placement: "hero",
    placementDetails: "Lead visual",
    instructions: "Keep the subject visible",
    label: "Hero photo",
    mimeType: "image/png",
    url: "data:image/png;base64,dGVzdA==",
  }],
});

function validVisualSpecification({ assetId = null, assetPurpose = null } = {}) {
  return {
    version: 1,
    siteIdentity: {
      category: "Creative business website",
      audience: "Prospective clients",
      visualDirection: "Editorial composition with strong project imagery",
      designCharacter: "Confident, polished, and contemporary",
    },
    designSystem: {
      colors: { primary: "Saved primary color", secondary: "Saved secondary color", background: "Warm neutral", surface: "White" },
      typography: "Expressive display headings with highly readable body text",
      spacing: "Generous section rhythm with compact related content",
      layout: "Fluid grids with asymmetric emphasis where appropriate",
      componentPatterns: ["Editorial project cards", "Strong CTA groups"],
      visualMotifs: ["Framed media", "Subtle accent lines"],
    },
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared responsive navigation rendered by the application shell",
      layoutConventions: "Pages provide ordered content sections inside the shared shell",
    },
    responsive: {
      navigation: "Collapse navigation into a keyboard-accessible menu on mobile",
      hero: "Stack hero content and media below tablet width",
      multiColumn: "Reduce multi-column sections to one column on narrow screens",
      imagery: "Preserve focal points with cover crops and bounded aspect ratios",
      mobileComposition: "Keep CTA hierarchy and section order while reducing spacing",
    },
    pages: [
      { page: "Home", sections: [
        { id: "hero", purpose: "Introduce the studio", layout: "Split editorial composition", content: "Headline, proof, and primary CTA", treatment: "High-contrast lead section" },
        { id: "services", purpose: "Explain core services", layout: "Responsive card grid", content: "Service summaries and outcomes", treatment: "Alternating surfaces" },
      ] },
      ...["About", "Services", "Portfolio", "Contact"].map((page) => ({ page, sections: [
        { id: "hero", purpose: `Introduce the ${page} page`, layout: "Typography-led hero", content: "Heading, supporting copy, and primary action", treatment: "Clear visual hierarchy" },
      ] })),
    ],
    hero: {
      page: "Home",
      layout: "Split editorial composition",
      hierarchy: "Display heading, short proof statement, then CTA group",
      cta: "Primary consultation action with secondary work link",
      visualTreatment: "Use a framed lead visual when a trusted asset is available",
      mediaType: assetId ? "photography" : "typography-led",
      worksWithoutPhotography: !assetId,
    },
    media: assetId ? [{
      page: "Home",
      sectionId: "hero",
      needed: true,
      purpose: "Establish the studio's visual credibility",
      subject: "The supplied studio project image",
      placement: "Hero visual column",
      aspectRatio: "4:3",
      assetId,
      assetPurpose,
      worksWithoutPhotography: false,
    }] : [],
    motion: {
      hover: "Subtle card lift and link emphasis",
      focus: "Visible high-contrast focus rings",
      transitions: "Short opacity and transform transitions",
      entrance: "Optional restrained section reveals",
      scroll: "No essential scroll-bound interaction",
      navigation: "Responsive menu with clear open and close states",
      interactions: "Buttons and cards provide immediate feedback",
      reducedMotion: "Disable transforms and reveals when reduced motion is requested",
    },
  };
}

function validDesignProfile(overrides = {}) {
  return {
    referenceId: "reference-cafe",
    purpose: "design-reference",
    placement: "hero",
    placementDetails: "Use for the landing page hero style",
    customPurpose: "",
    instructions: "Use the warm palette",
    palette: ["warm cream", "dark brown"],
    contrast: "High contrast between headings and background",
    typography: "Serif display headings with sans-serif body text",
    navigation: "Compact top navigation",
    composition: "Centered hero with image and text columns",
    spacing: "Generous section spacing",
    components: "Rounded cards and outlined buttons",
    imageTreatment: "Wide crop with rounded corners",
    mood: "Warm and welcoming",
    distinctiveFeatures: ["Large serif headline"],
    ...overrides,
  };
}

function successResponse(value) {
  return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] }) };
}

function limitedResponse() {
  return { ok: true, json: async () => ({ choices: [{ finish_reason: "length", message: { content: "{\"files\":[" } }] }) };
}

function requestedFilesFromBody(body) {
  const texts = body.messages.flatMap((message) => {
    if (typeof message.content === "string") return [message.content];
    return Array.isArray(message.content)
      ? message.content.filter((part) => part.type === "text").map((part) => part.text)
      : [];
  });
  const match = texts.map((text) => text.match(/these requested paths, in this order: (\[[\s\S]*?\])\. Do not include/)).find(Boolean);
  assert.ok(match, "stage request includes a JSON file allowlist");
  return JSON.parse(match[1]);
}

function stagedProjectContextFromBody(body) {
  const userMessage = body.messages.find((message) => message.role === "user");
  const text = userMessage.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .find((part) => part.includes("Staged project context: "));
  assert.ok(text, "stage request includes its project context");
  return JSON.parse(text.slice(text.indexOf("Staged project context: ") + "Staged project context: ".length));
}

function providerProjectContextFromBody(body) {
  const userMessage = body.messages.find((message) => message.role === "user");
  const text = userMessage.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .find((part) => part.includes("Project context follows:"));
  assert.ok(text, "provider request includes its project context");
  const start = text.indexOf("Project context follows:") + "Project context follows:".length;
  const end = text.indexOf("\n\nRESPONSIVE DEVICE CONTRACT", start);
  return JSON.parse(text.slice(start, end).trim());
}

async function withProvider(run) {
  const previous = {
    key: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_MODEL,
    fetch: global.fetch,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};
  try { return await run(); } finally {
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previous.model;
    global.fetch = previous.fetch;
    console.info = previous.info;
    console.warn = previous.warn;
    console.error = previous.error;
  }
}

function frontendOnlyGenerationContext() {
  return {
    ...context(),
    project: { prompt: "Build a static frontend with no backend." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
    generationPlan: buildGenerationPlan({
      project: { prompt: "Build a static frontend with no backend." },
      requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
    }),
  };
}

async function assertStagedManifestFailure(manifestValue, generationContext, expectedCode, expectedIssueCodes) {
  let stageBCalls = 0;
  global.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.response_format?.json_schema?.name === "devpilot_staged_file_batch") stageBCalls += 1;
    return successResponse(manifestValue);
  };
  await assert.rejects(generateProjectStaged({
    context: generationContext,
    providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
    apiKey: "test-only",
    generationId: `manifest-failure-priority-${expectedCode}`,
    deadlineAt: Date.now() + 300000,
    signal: new AbortController().signal,
    callBudget: createProviderCallBudget(`manifest-failure-priority-${expectedCode}`, 8),
    limits: getStagedGenerationLimits(),
    downstreamReserve: createDownstreamReservePolicy(generationContext),
  }), (error) => {
    assert.equal(error.code, expectedCode);
    for (const issueCode of expectedIssueCodes) assert.ok(error.issueCodes.includes(issueCode));
    return true;
  });
  assert.equal(stageBCalls, 0);
}

test("frontend-only staged manifest errors prioritize unexpected backend scope", async () => {
  await withProvider(async () => {
    const generationContext = frontendOnlyGenerationContext();
    const backendScope = frontendOnlyManifest();
    backendScope.files.push({
      path: "backend/src/app.js",
      language: "javascript",
      purpose: "Unexpected backend app",
      dependencies: [],
      assetIds: [],
    });
    await assertStagedManifestFailure(backendScope, generationContext, "UNEXPECTED_BACKEND_SCOPE", ["UNEXPECTED_BACKEND_SCOPE"]);

    const scopeAndOwnership = frontendOnlyManifest();
    delete scopeAndOwnership.pageOwnership;
    scopeAndOwnership.files.push({
      path: "backend/package.json",
      language: "json",
      purpose: "Unexpected backend package",
      dependencies: [],
      assetIds: [],
    });
    await assertStagedManifestFailure(scopeAndOwnership, generationContext, "UNEXPECTED_BACKEND_SCOPE", [
      "UNEXPECTED_BACKEND_SCOPE",
      "MISSING_DESIGN_PLAN_OWNERSHIP",
    ]);

    const scopeAndManifestError = frontendOnlyManifest();
    scopeAndManifestError.files.push({
      path: "backend/src/app.js",
      language: "javascript",
      purpose: "Unexpected backend app",
      dependencies: ["express"],
      assetIds: [],
    });
    await assertStagedManifestFailure(scopeAndManifestError, generationContext, "UNEXPECTED_BACKEND_SCOPE", [
      "UNEXPECTED_BACKEND_SCOPE",
      "UNKNOWN_FILE_DEPENDENCY",
    ]);

    const ownershipOnly = manifest();
    delete ownershipOnly.pageOwnership;
    await assertStagedManifestFailure(ownershipOnly, context(), "GENERATION_DESIGN_PLAN_INVALID", [
      "MISSING_DESIGN_PLAN_OWNERSHIP",
    ]);

    const manifestOnly = manifest();
    manifestOnly.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/Missing.jsx"];
    await assertStagedManifestFailure(manifestOnly, context(), "GENERATION_MANIFEST_INVALID", [
      "UNKNOWN_FILE_DEPENDENCY",
    ]);
  });
});

test("validated staged manifest preflight returns the manifest and its design artifact without file generation", async () => {
  await withProvider(async () => {
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const request = JSON.parse(options.body);
      assert.equal(request.messages.some((message) => message.content?.includes("these requested paths, in this order")), false);
      return successResponse(manifest());
    };
    const generationContext = context();
    const result = await planValidatedStagedManifest({
      context: generationContext,
      providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "manifest-preflight-valid",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("manifest-preflight-valid", 8),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(generationContext),
    });
    assert.equal(calls, 1);
    assert.equal(result.manifestCheck.valid, true);
    assert.deepEqual(result.designSystemArtifact, result.manifest.visualSpecification);
    assert.deepEqual(result.manifest.project, manifest().project);
  });
});

test("validated staged manifest preflight preserves one bounded correction before returning", async () => {
  await withProvider(async () => {
    const invalid = manifest();
    invalid.files = invalid.files.slice(0, -1);
    const responses = [invalid, manifest()];
    let calls = 0;
    global.fetch = async () => successResponse(responses[calls++]);
    const generationContext = context();
    const result = await planValidatedStagedManifest({
      context: generationContext,
      providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "manifest-preflight-correction",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("manifest-preflight-correction", 8),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(generationContext),
    });
    assert.equal(calls, 2);
    assert.equal(result.manifestCheck.valid, true);
    assert.equal(result.manifestPhase, "staged-manifest-repair");
    assert.ok(result.manifestCorrectionIssueCodes.includes("MANIFEST_FILE_COUNT_OUT_OF_RANGE"));
  });
});

test("frontend-only legacy Stage A rejects backend scope before Stage B", async () => {
  await withProvider(async () => {
    const generationContext = {
      ...context(),
      generationPlan: buildGenerationPlan({
        project: { prompt: "Build a static frontend." },
        requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
      }),
    };
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return successResponse(manifest());
    };
    await assert.rejects(
      planValidatedStagedManifest({
        context: generationContext,
        providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "frontend-only-backend-scope",
        deadlineAt: Date.now() + 300000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("frontend-only-backend-scope", 8),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(generationContext),
      }),
      (error) => {
        assert.equal(error.code, "UNEXPECTED_BACKEND_SCOPE");
        assert.ok(error.issueCodes.includes("UNEXPECTED_BACKEND_SCOPE"));
        return true;
      },
    );
    assert.equal(calls, 2);
  });
});

test("frontend-only legacy scope guard rejects backend paths, entrypoints, dependencies, and stack declarations", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a static frontend with no backend." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
  });
  const variants = [
    ["backend path", (value) => value.files.push({ path: "backend/package.json" })],
    ["backend entrypoint", (value) => { value.project.entrypoints.backend = "backend/src/server.js"; }],
    ["backend dependency", (value) => { value.packageConfiguration.backendDependencies = { express: "^5.0.0" }; }],
    ["backend stack", (value) => { value.project.stack.push("Express"); }],
  ];

  for (const [name, mutate] of variants) {
    const value = frontendOnlyManifest();
    mutate(value);
    assert.throws(
      () => assertInitialFrontendOnlyManifestScope(value, generationPlan, { generationId: `scope-${name}` }),
      (error) => {
        assert.equal(error.code, "GENERATION_MANIFEST_INVALID");
        assert.ok(error.issueCodes.includes("UNEXPECTED_BACKEND_SCOPE"));
        assert.match(error.message, /No Stage B provider request was started/);
        return true;
      },
    );
  }
});

test("frontend-only corrected manifest is rejected before legacy Stage B selection", async () => {
  await withProvider(async () => {
    const initial = frontendOnlyManifest();
    initial.files = initial.files.slice(0, -1);
    const corrected = manifest();
    let calls = 0;
    global.fetch = async () => successResponse(calls++ === 0 ? initial : corrected);
    const generationContext = {
      ...context(),
      generationPlan: buildGenerationPlan({
        project: { prompt: "Build a static frontend with no backend." },
        requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
      }),
    };

    await assert.rejects(
      planValidatedStagedManifest({
        context: generationContext,
        providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "frontend-only-corrected-backend-scope",
        deadlineAt: Date.now() + 300000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("frontend-only-corrected-backend-scope", 8),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(generationContext),
      }),
      (error) => error.code === "UNEXPECTED_BACKEND_SCOPE"
        && error.issueCodes.includes("UNEXPECTED_BACKEND_SCOPE"),
    );
    assert.equal(calls, 2);
  });
});

test("backend-required staged manifests retain backend scope", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a website with user authentication and persistent accounts." },
    requirements: {
      pages: ["Home", "About", "Services", "Portfolio", "Contact"],
      features: ["Authentication"],
      devices: ["Desktop"],
    },
  });
  assert.equal(generationPlanRequiresBackend(generationPlan), true);
  const result = validateGenerationManifest(
    manifest(),
    {
      ...context(),
      requirements: {
        pages: ["Home", "About", "Services", "Portfolio", "Contact"],
        features: ["Authentication"],
        devices: ["Desktop"],
      },
      generationPlan,
    },
    getStagedGenerationLimits(),
    { requireDesignPlan: true, rejectUnexpectedBackendScope: true },
  );
  assert.equal(result.valid, true, JSON.stringify(result.diagnostics));
});

test("validated staged manifest preflight rejects an invalid correction with existing manifest error semantics", async () => {
  await withProvider(async () => {
    const invalid = manifest();
    invalid.files = invalid.files.slice(0, -1);
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return successResponse(invalid);
    };
    const generationContext = context();
    await assert.rejects(
      planValidatedStagedManifest({
        context: generationContext,
        providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "manifest-preflight-invalid",
        deadlineAt: Date.now() + 300000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("manifest-preflight-invalid", 8),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(generationContext),
      }),
      (error) => error.code === "GENERATION_MANIFEST_INVALID",
    );
    assert.equal(calls, 2);
  });
});

test("validated staged manifest preflight preserves provider failures, cancellation, and budget admission", async () => {
  await withProvider(async () => {
    const generationContext = context();
    const baseInput = {
      context: generationContext,
      providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      deadlineAt: Date.now() + 300000,
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(generationContext),
    };
    global.fetch = async () => { throw new Error("offline provider"); };
    await assert.rejects(
      planValidatedStagedManifest({
        ...baseInput,
        generationId: "manifest-preflight-provider-failure",
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("manifest-preflight-provider-failure", 8),
      }),
      (error) => error.code === "PROVIDER_UNAVAILABLE",
    );

    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      planValidatedStagedManifest({
        ...baseInput,
        generationId: "manifest-preflight-cancelled",
        signal: cancelled.signal,
        callBudget: createProviderCallBudget("manifest-preflight-cancelled", 8),
      }),
      (error) => error.code === "GENERATION_CANCELLED",
    );

    await assert.rejects(
      planValidatedStagedManifest({
        ...baseInput,
        generationId: "manifest-preflight-budget",
        signal: new AbortController().signal,
        deadlineAt: Date.now() - 1,
        callBudget: createProviderCallBudget("manifest-preflight-budget", 8),
      }),
      (error) => error.code === "GENERATION_BUDGET_EXHAUSTED",
    );
  });
});

test("complexity routing is deterministic and uses each supported signal", () => {
  assert.equal(assessGenerationComplexity(context()).strategy, "whole-project");
  assert.equal(assessGenerationComplexity({ ...context(), requirements: { pages: ["Home", "About", "Contact"] } }).strategy, "staged");
  assert.equal(assessGenerationComplexity({ ...context(), requirements: { features: Array.from({ length: COMPLEXITY_THRESHOLDS.features }, (_, index) => `Feature ${index}`) } }).strategy, "staged");
  assert.equal(assessGenerationComplexity({ ...context(), project: { prompt: "x".repeat(COMPLEXITY_THRESHOLDS.promptCharacters) } }).strategy, "staged");
  assert.equal(assessGenerationComplexity({ ...context(), requirements: { devices: ["Desktop", "Mobile"] } }).strategy, "staged");
  assert.equal(assessGenerationComplexity({ ...context(), attachments: [{ filename: "a" }, { filename: "b" }, { filename: "c" }] }).strategy, "staged");
  assert.equal(assessGenerationComplexity({ ...context(), visualReferences: Array.from({ length: COMPLEXITY_THRESHOLDS.visualReferences }, (_, index) => ({ assetId: `reference-${index}` })) }).strategy, "staged");
  assert.equal(assessGenerationComplexity({ requirements: { pages: ["Home", "home", "", null], devices: ["Desktop", "desktop", "Unknown"] }, attachments: [{}, null, ""], visualReferences: [{}, { assetId: "reference" }] }).strategy, "whole-project");
});

test("conservative follow-up planning targets a global style file for a narrow background change", () => {
  const planned = planFollowUpScope(targetedFollowUpContext("Make the background color white while preserving the existing layout and content."), getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.reason, "global-style-change");
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css"]);
  assert.equal(planned.manifest.files.length, 11);
  assert.equal(planned.requiresStageAManifest, false);
});

test("visual-reference follow-ups retain Stage A profiles while selecting a bounded Stage B scope", () => {
  const value = targetedFollowUpContext("Make the background color white while preserving the existing layout and content.");
  value.visualReferences = visualContext().visualReferences;
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.requiresStageAManifest, true);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css"]);
});

test("isolated CTA styling remains targeted for persisted gallery inspirations", () => {
  const value = inspirationBackedFollowUpContext("Refine the styling of the primary CTA button on the homepage. Improve its hover effect and spacing.");
  value.existingGeneratedFiles.push({
    path: "frontend/src/components/Hero.jsx",
    language: "jsx",
    content: 'import "../style.css"; export default function Hero() { return <section><button className="primary-cta">View work</button></section>; }',
  });
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Hero.jsx"]);
  assert.equal(planned.requiresStageAManifest, false);
});

test("named-component styling with an uploaded visual reference keeps Stage A authority and a targeted Stage B scope", () => {
  const value = inspirationBackedFollowUpContext("Improve the Hero styling", {
    id: "uploaded-reference",
    source: "userAsset",
    title: "Uploaded visual reference",
    referenceImage: { url: "https://cloudinary.example/reference.png" },
  });
  value.visualReferences = visualContext().visualReferences;
  value.assetManifest = [{
    assetId: "reference-cafe",
    purpose: "design-reference",
    content: "image-input",
    trustedReference: "https://cloudinary.example/reference.png",
  }];
  value.existingGeneratedFiles.push({
    path: "frontend/src/components/Hero.jsx",
    language: "jsx",
    content: 'import "../style.css"; export default function Hero() { return <section>Hero</section>; }',
  });
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Hero.jsx"]);
  assert.equal(planned.requiresStageAManifest, true);
});

test("isolated content changes remain targeted when inspiration metadata is present", () => {
  const value = inspirationBackedFollowUpContext("Update the About content copy while preserving the existing structure.");
  value.existingGeneratedFiles.push({
    path: "frontend/src/components/About.jsx",
    language: "jsx",
    content: 'export default function About() { return <section><h2>About</h2><p>Existing copy.</p></section>; }',
  });
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/components/About.jsx"]);
});

test("homepage Contact section language targets the homepage ContactForm and shared stylesheet", () => {
  const planned = planFollowUpScope(homepageContactFollowUpContext("Improve the visual layout and spacing of the Contact section on the homepage only."), getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/ContactForm.jsx"]);
});

test("contact information and form language resolves the homepage component", () => {
  const planned = planFollowUpScope(homepageContactFollowUpContext("Make the contact information and form easier to read and visually organize."), getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/ContactForm.jsx"]);
});

test("homepage-only Contact requests exclude a separate Contact page", () => {
  const planned = planFollowUpScope(homepageContactFollowUpContext("Update the homepage Contact section only. Do not modify the separate Contact page."), getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/ContactForm.jsx"]);
  assert.equal(planned.requestedFiles.some((file) => file.path === "frontend/src/pages/Contact.jsx"), false);
});

test("ambiguous Contact ownership retains the safe full-project fallback", () => {
  const value = homepageContactFollowUpContext("Improve the Contact section on the homepage only.", { includeHomepageOwner: false });
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("shared Contact components used by the separate page are not changed by a homepage-only request", () => {
  const value = homepageContactFollowUpContext("Improve the Contact section on the homepage only.");
  const contactPage = value.existingGeneratedFiles.find((file) => file.path === "frontend/src/pages/Contact.jsx");
  contactPage.content = 'import ContactForm from "../components/ContactForm.jsx"; export default function Contact() { return <ContactForm />; }';
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("Contact targeting remains bounded with persisted design-reference inspiration", () => {
  const value = homepageContactFollowUpContext("Improve the Contact section layout on the homepage only.");
  value.visualReferences = visualContext().visualReferences;
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.requiresStageAManifest, true);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/ContactForm.jsx"]);
});

test("Contact targeting preserves the broad fallback for renderable content images", () => {
  const value = homepageContactFollowUpContext("Improve the Contact section layout on the homepage only.");
  value.assetManifest = contentAssetContext().assetManifest;
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("Contact targeting keeps unresolved local dependencies on the safe fallback", () => {
  const value = homepageContactFollowUpContext("Improve the Contact section layout on the homepage only.");
  const contactForm = value.existingGeneratedFiles.find((file) => file.path === "frontend/src/components/ContactForm.jsx");
  contactForm.content = 'import "./Missing.css"; export default function ContactForm() { return <form />; }';
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("reference-driven redesigns keep the broader visual workflow", () => {
  const value = inspirationBackedFollowUpContext("Redesign the entire visual direction to match the uploaded reference image.");
  value.visualReferences = visualContext().visualReferences;
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("structural and ambiguous inspiration-backed follow-ups remain full-project fallbacks", () => {
  assert.equal(planFollowUpScope(inspirationBackedFollowUpContext("Add a testimonials section"), getStagedGenerationLimits()), null);
  assert.equal(planFollowUpScope(inspirationBackedFollowUpContext("Make it feel more premium"), getStagedGenerationLimits()), null);
});

test("component-specific follow-ups include the named component and its local prerequisites", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import "../style.css"; export default function Hero() { return <section>Hero</section>; }' },
  );
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.reason, "named-component-style-change");
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Hero.jsx"]);
});

test("navigation follow-ups include the navigation component and relevant stylesheet", () => {
  const value = targetedFollowUpContext("Update the navbar links and mobile menu styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Navbar.jsx", language: "jsx", content: 'import "../style.css"; export default function Navbar() { return <nav><a href="/">Home</a></nav>; }' },
  );
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.reason, "navigation-change");
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Navbar.jsx"]);
});

test("natural-language CTA styling selects a unique action component and its stylesheet", () => {
  const value = targetedFollowUpContext("Refine the styling of the primary CTA button on the homepage. Improve its visual prominence, hover effect, and spacing.");
  value.existingGeneratedFiles.push({
    path: "frontend/src/components/Hero.jsx",
    language: "jsx",
    content: 'import "../style.css"; export default function Hero() { return <section><button className="primary-cta">View work</button></section>; }',
  });
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.reason, "cta-style-change");
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Hero.jsx"]);
});

test("named hero CTA requests remain targeted when the action heuristic cannot select a unique control", () => {
  const value = targetedFollowUpContext("Improve the visual design of the hero section. Make the primary CTA button more prominent while preserving the existing content.");
  value.visualReferences = visualContext().visualReferences;
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import "../style.css"; export default function Hero() { return <section><a className="hero-link" href="#work">View work</a></section>; }' },
  );
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.equal(planned.reason, "named-component-cta-style-change");
  assert.equal(planned.requiresStageAManifest, true);
  assert.deepEqual(planned.requestedFiles.map((file) => file.path), ["frontend/src/style.css", "frontend/src/components/Hero.jsx"]);
});

test("targeted dependency closure resolves @ aliases transitively", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import Button from "@/components/Button"; export default function Hero() { return <Button />; }' },
    { path: "frontend/src/components/Button.jsx", language: "jsx", content: 'import { formatLabel } from "@/utils/formatLabel"; export default function Button() { return <button>{formatLabel("View work")}</button>; }' },
    { path: "frontend/src/utils/formatLabel.js", language: "javascript", content: 'export function formatLabel(value) { return value; }' },
  );
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(new Set(planned.requestedFiles.map((file) => file.path)), new Set([
    "frontend/src/components/Hero.jsx",
    "frontend/src/components/Button.jsx",
    "frontend/src/utils/formatLabel.js",
  ]));
});

test("targeted dependency closure resolves /src aliases", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import Button from "/src/components/Button"; export default function Hero() { return <Button />; }' },
    { path: "frontend/src/components/Button.jsx", language: "jsx", content: 'export default function Button() { return <button>View work</button>; }' },
  );
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(new Set(planned.requestedFiles.map((file) => file.path)), new Set([
    "frontend/src/components/Hero.jsx",
    "frontend/src/components/Button.jsx",
  ]));
});

test("targeted dependency closure retains aliased CSS imports", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import "@/styles/Hero.css"; export default function Hero() { return <section>Hero</section>; }' },
    { path: "frontend/src/styles/Hero.css", language: "css", content: ".hero { color: #fff; }" },
  );
  const planned = planFollowUpScope(value, getStagedGenerationLimits());
  assert.ok(planned);
  assert.deepEqual(new Set(planned.requestedFiles.map((file) => file.path)), new Set([
    "frontend/src/components/Hero.jsx",
    "frontend/src/styles/Hero.css",
  ]));
});

test("cyclic aliased dependencies terminate and use the safe fallback", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import Button from "@/components/Button"; export default function Hero() { return <Button />; }' },
    { path: "frontend/src/components/Button.jsx", language: "jsx", content: 'import Hero from "@/components/Hero"; export default function Button() { return <Hero />; }' },
  );
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("unresolved aliases force a safe full-project fallback", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push({
    path: "frontend/src/components/Hero.jsx",
    language: "jsx",
    content: 'import Missing from "@/components/Missing"; export default function Hero() { return <Missing />; }',
  });
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("aliased dependency closure remains bounded by the targeted file cap", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  const dependencies = Array.from({ length: 12 }, (_, index) => `frontend/src/components/Dependency${String(index + 1).padStart(2, "0")}.jsx`);
  value.existingGeneratedFiles.push({
    path: "frontend/src/components/Hero.jsx",
    language: "jsx",
    content: 'import Dependency from "@/components/Dependency01"; export default function Hero() { return <Dependency />; }',
  });
  dependencies.forEach((path, index) => {
    const next = dependencies[index + 1];
    value.existingGeneratedFiles.push({
      path,
      language: "jsx",
      content: next ? `import Dependency from "@/components/${next.split("/").pop().replace(/\.jsx$/, "")}"; export default function Dependency() { return <Dependency />; }` : "export default function Dependency() { return null; }",
    });
  });
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("unresolved local imports force a safe full-project fallback", () => {
  const value = targetedFollowUpContext("Improve the Hero styling");
  value.existingGeneratedFiles.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: 'import "./Missing.css"; export default function Hero() { return <section>Hero</section>; }' },
  );
  assert.equal(planFollowUpScope(value, getStagedGenerationLimits()), null);
});

test("ambiguous or structural follow-ups fall back instead of guessing a partial scope", () => {
  assert.equal(planFollowUpScope(targetedFollowUpContext("Improve the layout and add a testimonials section"), getStagedGenerationLimits()), null);
  assert.equal(planFollowUpScope(targetedFollowUpContext("Make it feel more premium"), getStagedGenerationLimits()), null);
});

test("targeted follow-up generation uses only the planned files and preserves unrelated files", async () => {
  await withProvider(async () => {
    const original = targetedFollowUpContext("Make the background color white while preserving the existing layout and content.");
    const changedStyle = "* { box-sizing: border-box; } body { margin: 0; background: #fff; color: #111; }";
    let calls = 0;
    let requestedPaths = [];
    let providerText;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      providerText = body.messages.flatMap((message) => Array.isArray(message.content)
        ? message.content.filter((part) => part.type === "text").map((part) => part.text)
        : []).join("\n");
      requestedPaths = requestedFilesFromBody(body).map((file) => file.path);
      return successResponse({ files: requestedPaths.map((path) => ({
        path,
        language: path.endsWith(".css") ? "css" : "javascript",
        content: path === "frontend/src/style.css" ? changedStyle : original.existingGeneratedFiles.find((file) => file.path === path)?.content,
      })) });
    };
    const result = await generateProject(original, { generationId: "targeted-follow-up-test", isFollowUp: true });
    assert.equal(calls, 1, "targeted follow-up skips the full Stage A manifest request");
    assert.deepEqual(requestedPaths, ["frontend/src/style.css"]);
    assert.match(providerText, /Create a three-page cafe website/);
    assert.match(providerText, /Make the background color white/);
    assert.doesNotMatch(providerText, /Welcome\./, "targeted Stage B must not resend unrelated existing source content");
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/src/style.css").content, changedStyle);
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/src/App.jsx").content, sourceByPath["frontend/src/App.jsx"]);
    assert.equal(result.generatedFiles.length, original.existingGeneratedFiles.length);
  });
});

test("homepage Contact targeting produces only the selected Stage B batch", async () => {
  await withProvider(async () => {
    const original = homepageContactFollowUpContext("Improve the visual layout and spacing of the Contact section on the homepage only.");
    const limits = getStagedGenerationLimits();
    const scope = planFollowUpScope(original, limits);
    assert.ok(scope);
    const requestedPaths = [];
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const requested = requestedFilesFromBody(body);
      requestedPaths.push(...requested.map((file) => file.path));
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: original.existingGeneratedFiles.find((file) => file.path === path)?.content || "body { color: #111; }",
      })) });
    };
    const result = await generateProjectStaged({
      context: original,
      providerPayload: buildProviderPayload(original, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "homepage-contact-targeted-stage-b",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("homepage-contact-targeted-stage-b", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(original),
      followUpScope: scope,
    });
    assert.deepEqual(requestedPaths, ["frontend/src/style.css", "frontend/src/components/ContactForm.jsx"]);
    assert.deepEqual(result.files.map((file) => file.path), requestedPaths);
  });
});

test("visual-reference follow-up keeps Stage A authoritative, then generates only the selected files", async () => {
  await withProvider(async () => {
    const original = targetedFollowUpContext("Make the background color white while preserving the existing layout and content.");
    original.visualReferences = visualContext().visualReferences;
    const stagedManifest = {
      ...manifest(),
      designProfiles: [validDesignProfile()],
      files: [
        ...manifest().files,
        { path: "frontend/src/style.css", language: "css", purpose: "Global stylesheet", dependencies: [], assetIds: [] },
      ],
    };
    const requestedPaths = [];
    let manifestCalls = 0;
    let fileCalls = 0;
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const userText = body.messages.find((message) => message.role === "user").content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      if (!userText.includes("Staged project context:")) {
        manifestCalls += 1;
        return successResponse(stagedManifest);
      }
      fileCalls += 1;
      const requested = requestedFilesFromBody(body);
      requestedPaths.push(...requested.map((file) => file.path));
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: path === "frontend/src/style.css"
          ? "* { box-sizing: border-box; } body { margin: 0; background: #fff; color: #111; }"
          : sourceByPath[path],
      })) });
    };
    const limits = getStagedGenerationLimits();
    const result = await generateProjectStaged({
      context: original,
      providerPayload: buildProviderPayload(original, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "visual-reference-targeted-follow-up",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("visual-reference-targeted-follow-up", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(original),
      followUpScope: planFollowUpScope(original, limits),
    });
    assert.ok(manifestCalls >= 1 && manifestCalls <= 2, "Stage A permits its existing single correction attempt");
    assert.equal(fileCalls, 1);
    assert.deepEqual(requestedPaths, ["frontend/src/style.css"]);
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].path, "frontend/src/style.css");
  });
});

test("one-page responsive routing records the exact staged complexity reason", () => {
  const result = assessGenerationComplexity({
    ...context(),
    project: { prompt: "x".repeat(2433) },
    requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] },
    visualReferences: [{ assetId: "reference-cafe" }],
  });
  assert.equal(result.strategy, "staged");
  assert.equal(result.reason, "promptCharacters>=2400, devices>=2");
  assert.deepEqual(result.metrics, {
    pages: 1,
    features: 0,
    promptCharacters: 2433,
    devices: 3,
    attachments: 0,
    visualReferences: 1,
  });
});

test("showcase batching uses a bounded compact size while preserving explicit overrides", () => {
  const limits = getStagedGenerationLimits();
  assert.equal(getStagedBatchSize({ showcaseMode: true }, limits), 6);
  assert.equal(getStagedBatchSize({ showcaseMode: false }, limits), limits.batchSize);
  assert.equal(getStagedBatchSize({ showcaseMode: true }, { ...limits, batchSize: 3 }), 3);

  const representativeFiles = [
    ["frontend/package.json", "json", "configuration"],
    ["frontend/index.html", "html", "configuration"],
    ["frontend/src/main.jsx", "jsx", "entrypoint"],
    ["frontend/src/App.jsx", "jsx", "application shell"],
    ["backend/package.json", "json", "configuration"],
    ["backend/src/server.js", "javascript", "backend server"],
    ["backend/src/app.js", "javascript", "backend application"],
    ["README.md", "markdown", "documentation"],
    [".gitignore", "text", "configuration"],
    [".env.example", "text", "configuration"],
    ["frontend/src/styles/global.css", "css", "global stylesheet"],
    ["frontend/src/components/Header.jsx", "jsx", "header component"],
    ["frontend/src/components/Hero.jsx", "jsx", "hero component"],
    ["frontend/src/components/Work.jsx", "jsx", "gallery component"],
    ["frontend/src/components/Contact.jsx", "jsx", "contact component"],
    ["frontend/src/components/Footer.jsx", "jsx", "footer component"],
    ["frontend/src/data/content.js", "javascript", "content data"],
    ["frontend/src/utils/format.js", "javascript", "formatting utility"],
  ].map(([path, language, purpose]) => ({ path, language, purpose, dependencies: [], assetIds: [] }));
  const standardBatches = planStagedFileBatches(representativeFiles, limits.batchSize);
  const showcaseBatches = planStagedFileBatches(representativeFiles, getStagedBatchSize({ showcaseMode: true }, limits));
  assert.ok(showcaseBatches.length < standardBatches.length);
  assert.ok(showcaseBatches.every((batch) => batch.length <= 6));
});

test("simple one-page desktop routing remains whole-project", () => {
  const result = assessGenerationComplexity({
    ...context(),
    project: { prompt: "x".repeat(2399) },
    requirements: { pages: ["Home"], devices: ["Desktop"] },
  });
  assert.equal(result.strategy, "whole-project");
  assert.equal(result.reason, "below-complexity-thresholds");
  assert.deepEqual(result.metrics, {
    pages: 1,
    features: 0,
    promptCharacters: 2399,
    devices: 1,
    attachments: 0,
    visualReferences: 0,
  });
});

test("staged budget calculations expose the seven-batch 27-file reservation", () => {
  assert.equal(calculateStagedBatchCount(27, 4), 7);
  assert.equal(calculateStagedNominalReservationMs(7 * 2), 145000);
  assert.deepEqual(evaluateStagedBudget(232467, 7 * 2), {
    permitted: true,
    remainingMs: 232467,
    requiredNominalReservationMs: 145000,
    remainingDownstreamReserveMs: 0,
    existingLocalReserveMs: 5000,
    totalRequiredBudgetMs: 145000,
    reason: "nominal-reservation-available",
  });
});

test("staged budget refuses requests when the nominal execution window is unsafe", () => {
  assert.equal(evaluateStagedBudget(144999, 14).permitted, false);
  assert.equal(evaluateStagedBudget(10000, 1).permitted, false);
  assert.equal(evaluateStagedBudget(15000, 1).permitted, true);
  assert.equal(evaluateStagedBudget(15000, 1).requiredNominalReservationMs, 15000);
});

test("whole-workflow preflight admits an exact-fit reservation", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const budget = createStagedRequestBudget(88000, "exact-fit-workflow", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 2 },
    ], {}, createDownstreamReservePolicy(context()));
    const forecast = budget.forecast({ retryAllowanceCount: 1 });
    assert.equal(forecast.totalRequiredBudgetMs, 88000);
    assert.equal(forecast.remainingMs, 88000);
    assert.equal(forecast.permitted, true);
  } finally {
    Date.now = previousNow;
  }
});

test("planning admission charges measured Stage A and correction time without changing the baseline", () => {
  const baselineStageA = stagedPlanningAdmission(10000, 3, 93000);
  const slowStageA = stagedPlanningAdmission(30000, 3, 93000);
  assert.equal(baselineStageA.totalRequiredBudgetMs, 138000);
  assert.equal(slowStageA.totalRequiredBudgetMs, 158000);
  assert.equal(evaluateStagedRequestBudget(140000, baselineStageA.currentRequestMs, baselineStageA.futureRequestMs, 5000, 93000).permitted, true);
  assert.equal(evaluateStagedRequestBudget(140000, slowStageA.currentRequestMs, slowStageA.futureRequestMs, 5000, 93000).permitted, false);

  const baselineCorrection = stagedPlanningAdmission(10000, 3, 93000);
  const slowCorrection = stagedPlanningAdmission(30000, 3, 93000);
  assert.equal(baselineCorrection.totalRequiredBudgetMs, 138000);
  assert.equal(slowCorrection.totalRequiredBudgetMs, 158000);
  assert.equal(stagedPlanningTimeoutMs(270000, slowCorrection.futureRequestMs, 93000), 142000);
});

test("initial staged admission does not reserve an unneeded manifest correction", () => {
  const minimumFileBatches = calculateStagedBatchCount(10, 4);
  const initial = stagedPlanningAdmission(10000, minimumFileBatches, 93000);
  const correction = stagedPlanningAdmission(10000, minimumFileBatches, 93000);

  assert.equal(minimumFileBatches, 3);
  assert.equal(initial.totalRequiredBudgetMs, 138000);
  assert.equal(correction.totalRequiredBudgetMs, 138000);
  assert.equal(initial.futureRequestMs, minimumFileBatches * 10000);
});

test("requirements admission allows uncertain forecasts but refuses an infeasible deadline", () => {
  const downstreamReserve = createDownstreamReservePolicy(context());
  const uncertain = assessRequirementsBudget(context(), {
    deadlineAt: Date.now() + 100000,
    downstreamReserve,
  });
  assert.equal(uncertain.permitted, true);
  assert.equal(uncertain.decision, "allow-uncertain");
  assert.equal(uncertain.latencyEstimateSource, "cold-start-baseline");
  assert.ok(uncertain.estimatedRequiredBudgetMs > uncertain.remainingBudgetMs);

  const refused = assessRequirementsBudget(context(), {
    deadlineAt: Date.now() + 100,
    downstreamReserve: createDownstreamReservePolicy(context()),
  });
  assert.equal(refused.permitted, false);
  assert.equal(refused.reason, "requirements-minimum-reserve-insufficient");
});

test("requirements admission rejects a known provider-call lower-bound without calling the provider", async () => {
  await withProvider(async () => {
    const previousFetch = global.fetch;
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls += 1;
      throw new Error("provider should not be called");
    };
    try {
      await assert.rejects(generateProject(context(), {
        generationId: "requirements-admission-no-provider",
        deadlineAt: Date.now() + 100,
        signal: new AbortController().signal,
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && error.phase === "requirements-admission");
      assert.equal(fetchCalls, 0);
    } finally {
      global.fetch = previousFetch;
    }
  });
});

test("legacy staged preflight refuses an infeasible accepted workload before Stage B", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    let now = 0;
    let manifestCalls = 0;
    let fileGenerationCalls = 0;
    const diagnostics = [];
    Date.now = () => now;
    try {
      global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) {
          manifestCalls += 1;
          now = 30000;
          return successResponse(manifest());
        }
        fileGenerationCalls += 1;
        return successResponse({ files: [] });
      };

      await assert.rejects(generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "legacy-staged-preflight-refusal",
        deadlineAt: 100000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("legacy-staged-preflight-refusal", 24, {
          record: (event) => diagnostics.push(event),
        }),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && error.admissionReason === "predicted-whole-workflow-infeasible");

      const workflow = diagnostics.find((event) => event.scope === "staged-file-workflow");
      assert.ok(workflow);
      assert.equal(workflow.decision, "refused");
      assert.equal(workflow.reason, "predicted-whole-workflow-infeasible");
      assert.equal(workflow.retryAllowanceCount, 1);
      assert.equal(manifestCalls, 1);
      assert.equal(fileGenerationCalls, 0);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("legacy staged preflight preserves cancellation precedence", async () => {
  const controller = new AbortController();
  controller.abort();
  const stageManifest = manifest();
  const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
  await assert.rejects(generateProjectStaged({
    context: context(),
    providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
    apiKey: "test-only",
    generationId: "legacy-staged-preflight-cancelled",
    deadlineAt: 0,
    signal: controller.signal,
    callBudget: createProviderCallBudget("legacy-staged-preflight-cancelled", 24),
    limits: getStagedGenerationLimits(),
    downstreamReserve: createDownstreamReservePolicy(context()),
    followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
    isFollowUp: true,
  }), (error) => error.code === "GENERATION_CANCELLED");
});

test("legacy staged preflight admits a feasible accepted workload with one bounded retry allowance", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    let manifestCalls = 0;
    let fileGenerationCalls = 0;
    const diagnostics = [];
    Date.now = () => 0;
    try {
      global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) {
          manifestCalls += 1;
          return successResponse(manifest());
        }
        fileGenerationCalls += 1;
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({
          path,
          language,
          content: sourceByPath[path],
        })) });
      };

      const result = await generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "legacy-staged-preflight-admission",
        deadlineAt: 100000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("legacy-staged-preflight-admission", 24, {
          record: (event) => diagnostics.push(event),
        }),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      });

      const workflow = diagnostics.find((event) => event.scope === "staged-file-workflow");
      assert.ok(workflow);
      assert.equal(workflow.decision, "permitted");
      assert.equal(workflow.reason, "predicted-whole-workflow-feasible");
      assert.equal(workflow.retryAllowanceCount, 1);
      assert.equal(manifestCalls, 1);
      assert.equal(fileGenerationCalls, workflow.plannedRequestCount);
      assert.equal(result.files.length, 10);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("workflow forecast excludes completed batches and reserves a retry only for remaining work", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const budget = createStagedRequestBudget(100000, "workflow-forecast-ledger", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 2 },
    ], {}, createDownstreamReservePolicy(context()));
    const first = budget.consume("staged-file-generation", { requestKind: "batch", requestedFileCount: 4 });
    budget.complete(first);

    const forecast = budget.forecast({ retryAllowanceCount: 1 });
    assert.equal(forecast.plannedRequestCount, 2);
    assert.equal(forecast.plannedProviderWorkMs, 20000);
    assert.equal(forecast.retryAllowanceMs, 10000);
    assert.equal(forecast.retryAllowanceCount, 1);
    assert.equal(forecast.totalRequiredBudgetMs, 78000);
  } finally {
    Date.now = previousNow;
  }
});

test("initial staged preflight permits a valid manifest when only the actual correction path must fit", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    let calls = 0;
    Date.now = () => 0;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) return successResponse(manifest());
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      const result = await generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "initial-preflight-no-speculative-correction",
        deadlineAt: 90000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("initial-preflight-no-speculative-correction", 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      });
      assert.equal(calls, 4);
      assert.equal(result.files.length, 10);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("slow manifest and correction responses can still reach Stage B when the protected deadline fits", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    const incomplete = { ...manifest(), files: manifest().files.slice(0, 2) };
    const deadlineAt = 170000;
    let now = 0;
    let calls = 0;
    Date.now = () => now;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        const userContent = body.messages.filter((message) => message.role === "user").at(-1).content;
        const userText = Array.isArray(userContent)
          ? userContent.filter((part) => part.type === "text").map((part) => part.text).join("\n")
          : String(userContent || "");
        if (system.includes("Stage A manifest response only") && calls === 1) {
          now += 30000;
          return successResponse(incomplete);
        }
        if (userText.includes("Correct this Stage A manifest")) {
          now += 30000;
          return successResponse(manifest());
        }
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      const generationId = "slow-manifest-correction-within-deadline";
      const result = await generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      });
      assert.equal(calls, 5, "initial manifest, correction, and three Stage B batches");
      assert.equal(result.files.length, 10);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("accepted or partially observed manifest size is included in early workload planning", () => {
  const limits = { maxFiles: 32, batchSize: 4 };
  assert.equal(getStagedManifestWorkloadBatchCount({ files: Array.from({ length: 29 }, () => ({})) }, limits, 3), 8);
  assert.equal(getStagedManifestWorkloadBatchCount({ files: [{}, {}] }, limits, 3), 3);
  assert.equal(getStagedManifestWorkloadBatchCount({}, limits, 3), 3);
});

test("correction admission uses the dependency-aware Stage B batch count", () => {
  const limits = getStagedGenerationLimits();
  const plannedFiles = multiPageManifest(5).files;
  const actualBatchCount = planStagedFileBatches(plannedFiles, limits.batchSize).length;
  assert.equal(getStagedManifestWorkloadBatchCount({ files: plannedFiles }, limits, 1), actualBatchCount);
});

test("first Stage B admission uses the measured request estimate and preserves downstream reserves", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const estimator = createStagedLatencyEstimator();
    estimator.record({ durationMs: 50000, requestedFileCount: 4, outcome: "success", responseReceived: true });
    estimator.record({ durationMs: 50000, requestedFileCount: 4, outcome: "success", responseReceived: true });
    const reserve = createDownstreamReservePolicy(visualContext());
    const insufficient = createStagedRequestBudget(200000, "early-stage-b-refusal", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
    ], { latencyEstimator: estimator }, reserve);
    const refused = insufficient.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(refused.estimatedCurrentRequestMs, 62500);
    assert.equal(refused.estimatedFutureProviderWorkMs, 62500);
    assert.equal(refused.remainingDownstreamReserveMs, 93000);
    assert.equal(refused.totalRequiredBudgetMs, 223000);
    assert.equal(refused.permitted, false);

    const sufficient = createStagedRequestBudget(223000, "early-stage-b-admission", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
    ], { latencyEstimator: estimator }, createDownstreamReservePolicy(visualContext()));
    assert.equal(sufficient.preview({ requestKind: "batch", requestedFileCount: 4 }).permitted, true);
  } finally {
    Date.now = previousNow;
  }
});

test("Nexora-style staged refusal preserves current, retry, future, and protected reservations", () => {
  const decision = evaluateStagedRequestBudget(
    162325,
    60000,
    176826,
    5000,
    33000,
    60000,
  );
  assert.equal(decision.requiredNominalReservationMs, 301826);
  assert.equal(decision.totalRequiredBudgetMs, 334826);
  assert.equal(decision.permitted, false);
  assert.equal(decision.reason, "nominal-or-downstream-reserve-insufficient");
});

test("Stage B gives the active batch a usable timeout without double-counting its reservation", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    const previousTimeout = AbortSignal.timeout;
    const timeoutValues = [];
    Date.now = () => 0;
    AbortSignal.timeout = (milliseconds) => {
      timeoutValues.push(milliseconds);
      return new AbortController().signal;
    };
    try {
      global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) return successResponse(manifest());
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      const generationId = "active-batch-timeout-window";
      await generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt: 100000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      });
      assert.equal(timeoutValues[0], 22000, "Stage A retains its planned downstream and future-batch reserves");
      assert.equal(timeoutValues[1], 22000, "the first Stage B timeout preserves one bounded retry plus future reserves");
    } finally {
      Date.now = previousNow;
      AbortSignal.timeout = previousTimeout;
    }
  });
});

test("a first Stage B timeout admits its bounded retry when the remaining workflow reserve fits", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    const previousTimeout = AbortSignal.timeout;
    let now = 0;
    let calls = 0;
    let stageBAttempts = 0;
    Date.now = () => now;
    AbortSignal.timeout = () => new AbortController().signal;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) return successResponse(manifest());
        stageBAttempts += 1;
        if (stageBAttempts === 1) {
          now = 30000;
          throw Object.assign(new Error("mock timeout"), { name: "TimeoutError" });
        }
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      const generationId = "staged-first-batch-timeout-retry";
      const result = await generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt: 200000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      });
      assert.equal(result.files.length, 10);
      assert.equal(calls, 5, "Stage A plus one bounded retry and the remaining two batches");
      assert.equal(stageBAttempts, 4);
    } finally {
      Date.now = previousNow;
      AbortSignal.timeout = previousTimeout;
    }
  });
});

test("a realistic 19-file five-batch workload does not multiply planning latency into Stage B admission", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const planningLatency = createStagedLatencyEstimator();
    planningLatency.record({ durationMs: 17848, requestedFileCount: 1, outcome: "success", responseReceived: true });
    planningLatency.record({ durationMs: 16449, requestedFileCount: 1, outcome: "success", responseReceived: true });
    const fileLatency = createStagedLatencyEstimator();
    const profiles = [4, 4, 4, 4, 3].map((fileCount) => ({ kind: "batch", fileCount }));
    const reserve = createDownstreamReservePolicy(visualContext());

    const cleanAdmission = createStagedRequestBudget(235000, "nineteen-file-five-batch", profiles, { latencyEstimator: fileLatency }, reserve)
      .preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(cleanAdmission.estimatedCurrentRequestMs, 10000);
    assert.equal(cleanAdmission.estimatedFutureProviderWorkMs, 40000);
    assert.equal(cleanAdmission.remainingDownstreamReserveMs, 93000);
    assert.equal(cleanAdmission.totalRequiredBudgetMs, 148000);
    assert.equal(cleanAdmission.permitted, true);

    const contaminatedAdmission = createStagedRequestBudget(235000, "planning-sample-regression", profiles, { latencyEstimator: planningLatency }, createDownstreamReservePolicy(visualContext()))
      .preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(contaminatedAdmission.estimatedCurrentRequestMs, 85743);
    assert.equal(contaminatedAdmission.estimatedFutureProviderWorkMs, 321536);
    assert.equal(contaminatedAdmission.totalRequiredBudgetMs, 505279);
    assert.equal(contaminatedAdmission.permitted, false);
  } finally {
    Date.now = previousNow;
  }
});

test("slow Stage A consumes the shared deadline and refuses before the first Stage B request", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    const deadlineAt = 150000;
    let now = 0;
    let calls = 0;
    Date.now = () => now;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        assert.equal(system.includes("Stage A manifest response only"), true);
        now = deadlineAt - 60000;
        return successResponse(manifest());
      };
      await assert.rejects(generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "slow-stage-a-admission",
        deadlineAt,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("slow-stage-a-admission", 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.phase === "staged-file-generation");
      assert.equal(calls, 1);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("one successful latency sample influences current and retry estimates consistently", () => {
  const estimator = createStagedLatencyEstimator();
  assert.equal(estimator.estimate(4), 10000);
  assert.equal(estimator.record({ durationMs: 20000, requestedFileCount: 4, outcome: "success", responseReceived: true }), true);
  assert.equal(estimator.sampleCount, 1);
  assert.equal(estimator.estimate(4), 25000);
  assert.equal(estimator.estimateRetry(4), 25000);
  assert.equal(estimator.record({ durationMs: 70000, requestedFileCount: 4, outcome: "success", responseReceived: true }), true);
  assert.equal(estimator.sampleCount, 2);
  assert.equal(estimator.estimate(4), 56250);
  assert.equal(estimator.record({ durationMs: 1000, requestedFileCount: 1, outcome: "failure", normalizedErrorCategory: "network_error" }), false);
  assert.equal(estimator.record({ durationMs: 1000, requestedFileCount: 1, outcome: "cancelled", normalizedErrorCategory: "cancelled" }), false);
  assert.equal(estimator.record({ durationMs: 30000, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "timeout", responseReceived: false }), true);
  assert.equal(estimator.sampleCount, 3);
  assert.equal(estimator.estimate(4), 56250, "a shorter timeout lower bound cannot reduce completed-latency evidence");
});

test("truncated and incomplete responses never enter completed latency evidence", () => {
  const estimator = createIntegratedStagedLatencyEstimator();
  const profile = createStagedWorkloadProfile([
    { path: "frontend/src/components/Header.jsx" },
    { path: "frontend/src/components/Footer.jsx" },
    { path: "frontend/src/components/Button.jsx" },
    { path: "frontend/src/components/Card.jsx" },
  ], { stage: "frontend-stage" });
  assert.equal(estimator.record({
    durationMs: 40000,
    workloadProfile: profile,
    outcome: "success",
    responseReceived: true,
  }), true);
  const successfulEstimate = estimator.estimate(profile);
  assert.equal(successfulEstimate, 50000);

  assert.equal(estimator.record({
    durationMs: 10000,
    workloadProfile: profile,
    outcome: "failure",
    responseReceived: true,
    normalizedErrorCategory: "token_limit",
  }), false);
  assert.equal(estimator.record({
    durationMs: 12000,
    workloadProfile: profile,
    outcome: "failure",
    responseReceived: true,
    normalizedErrorCategory: "incomplete_response",
  }), false);
  assert.equal(estimator.sampleCount, 1);
  assert.deepEqual(estimator.samples.map((sample) => sample.observation), ["completed"]);
  assert.equal(estimator.estimate(profile), successfulEstimate);
  assert.equal(estimator.estimateRetry(profile), successfulEstimate);
});

test("timeout lower bounds above the completed-estimate ceiling remain admission authoritative", () => {
  const estimator = createIntegratedStagedLatencyEstimator();
  const profile = createStagedWorkloadProfile([
    { path: "frontend/src/components/Header.jsx" },
    { path: "frontend/src/components/Footer.jsx" },
    { path: "frontend/src/components/Button.jsx" },
    { path: "frontend/src/components/Card.jsx" },
  ], { stage: "frontend-stage" });
  estimator.record({ durationMs: 40000, workloadProfile: profile, outcome: "success", responseReceived: true });
  const successfulEstimate = estimator.estimate(profile);
  assert.equal(successfulEstimate, 50000);
  assert.equal(estimator.record({
    durationMs: 90000,
    workloadProfile: profile,
    outcome: "failure",
    normalizedErrorCategory: "timeout",
  }), true);
  const timeoutSample = estimator.samples.find((sample) => sample.observation === "lower-bound");
  assert.equal(timeoutSample.durationMs, 90000);
  assert.ok(estimator.estimate(profile) >= 90000);
  assert.equal(estimator.estimateRetry(profile), estimator.estimate(profile));
  assert.ok(estimator.estimate(profile) > 60000);

  const reserve = createDownstreamReservePolicy(context(), { mode: "integrated" });
  const budget = createStagedRequestBudget(120000, "long-timeout-admission", [{
    kind: "retry",
    phase: "frontend-stage",
    reservationScope: "frontend-stage",
    fileCount: 4,
    workloadProfile: profile,
  }], { requirePlannedReservation: true, latencyEstimator: estimator }, reserve);
  const admission = budget.preview({
    requestKind: "retry",
    reservationScope: "frontend-stage",
    requestedFileCount: 4,
    workloadProfile: profile,
  });
  assert.equal(admission.permitted, false);
  assert.ok(admission.estimatedCurrentRequestMs >= 90000);
  const wholeWorkflow = budget.forecast({ retryAllowanceCount: 0 });
  assert.equal(wholeWorkflow.permitted, false);
  assert.ok(wholeWorkflow.plannedProviderWorkMs >= 90000);

  const reverseOrder = createIntegratedStagedLatencyEstimator();
  reverseOrder.record({ durationMs: 90000, workloadProfile: profile, outcome: "failure", normalizedErrorCategory: "timeout" });
  const timeoutOnlyEstimate = reverseOrder.estimate(profile);
  reverseOrder.record({ durationMs: 10000, workloadProfile: profile, outcome: "success", responseReceived: true });
  assert.ok(reverseOrder.estimate(profile) >= timeoutOnlyEstimate);
});

test("timeout lower bounds survive completed-sample rollover in either ordering", () => {
  const profile = createStagedWorkloadProfile([
    { path: "frontend/src/components/Header.jsx" },
    { path: "frontend/src/components/Footer.jsx" },
    { path: "frontend/src/components/Button.jsx" },
    { path: "frontend/src/components/Card.jsx" },
  ], { stage: "frontend-stage" });
  const backendProfile = { ...profile, stage: "backend-stage" };
  const timeoutFirst = createIntegratedStagedLatencyEstimator();
  timeoutFirst.record({ durationMs: 90000, workloadProfile: profile, outcome: "failure", normalizedErrorCategory: "timeout" });
  assert.equal(timeoutFirst.estimate(profile), 112500);
  for (let index = 0; index < 4; index += 1) {
    timeoutFirst.record({ durationMs: 10000, workloadProfile: profile, outcome: "success", responseReceived: true });
  }
  assert.equal(timeoutFirst.samples.filter((sample) => sample.observation === "completed").length, 4);
  assert.equal(timeoutFirst.samples.filter((sample) => sample.observation === "lower-bound").length, 1);
  assert.equal(timeoutFirst.estimate(profile), 112500);
  assert.equal(timeoutFirst.estimateRetry(profile), 112500);
  assert.equal(timeoutFirst.estimate(backendProfile), 34500, "timeout evidence must remain stage-scoped");

  const successFirst = createIntegratedStagedLatencyEstimator();
  for (let index = 0; index < 4; index += 1) {
    successFirst.record({ durationMs: 10000, workloadProfile: profile, outcome: "success", responseReceived: true });
  }
  successFirst.record({ durationMs: 90000, workloadProfile: profile, outcome: "failure", normalizedErrorCategory: "timeout" });
  for (let index = 0; index < 4; index += 1) {
    successFirst.record({ durationMs: 10000, workloadProfile: profile, outcome: "success", responseReceived: true });
  }
  assert.equal(successFirst.estimate(profile), 112500);
  assert.equal(successFirst.estimateRetry(profile), 112500);

  const boundedTimeouts = createIntegratedStagedLatencyEstimator();
  for (const durationMs of [90000, 20000, 30000, 40000, 50000]) {
    boundedTimeouts.record({ durationMs, workloadProfile: profile, outcome: "failure", normalizedErrorCategory: "timeout" });
  }
  const retainedTimeouts = boundedTimeouts.samples.filter((sample) => sample.observation === "lower-bound");
  assert.equal(retainedTimeouts.length, 4);
  assert.deepEqual(retainedTimeouts.map((sample) => sample.durationMs), [90000, 50000, 40000, 30000]);
  assert.equal(boundedTimeouts.estimate(profile), 112500);
});

test("timeout lower bounds retain independently by stage and unscoped bucket", () => {
  const frontendProfile = createStagedWorkloadProfile([
    { path: "frontend/src/components/Header.jsx" },
    { path: "frontend/src/components/Footer.jsx" },
    { path: "frontend/src/components/Button.jsx" },
    { path: "frontend/src/components/Card.jsx" },
  ], { stage: "frontend-stage" });
  const backendProfile = { ...frontendProfile, stage: "backend-stage" };
  const estimator = createIntegratedStagedLatencyEstimator();
  estimator.record({ durationMs: 90000, workloadProfile: frontendProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
  for (const durationMs of [100000, 110000, 120000, 130000]) {
    estimator.record({ durationMs, workloadProfile: backendProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
  }
  const stageTimeouts = estimator.samples.filter((sample) => sample.observation === "lower-bound");
  assert.equal(estimator.estimate(frontendProfile), 112500);
  assert.deepEqual(
    stageTimeouts.filter((sample) => sample.stage === "frontend-stage").map((sample) => sample.durationMs),
    [90000],
  );
  assert.deepEqual(
    stageTimeouts.filter((sample) => sample.stage === "backend-stage").map((sample) => sample.durationMs),
    [130000, 120000, 110000, 100000],
  );

  const unscopedProfile = { ...frontendProfile, stage: null };
  const mixed = createIntegratedStagedLatencyEstimator();
  mixed.record({ durationMs: 90000, workloadProfile: frontendProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
  for (const durationMs of [100000, 110000, 120000, 130000]) {
    mixed.record({ durationMs, workloadProfile: unscopedProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
  }
  const mixedTimeouts = mixed.samples.filter((sample) => sample.observation === "lower-bound");
  assert.equal(mixed.estimate(frontendProfile), 162500, "legacy unscoped evidence remains comparable without evicting frontend evidence");
  assert.deepEqual(
    mixedTimeouts.filter((sample) => sample.stage === "frontend-stage").map((sample) => sample.durationMs),
    [90000],
  );
  assert.deepEqual(
    mixedTimeouts.filter((sample) => sample.stage === null).map((sample) => sample.durationMs),
    [130000, 120000, 110000, 100000],
  );

  const reverseMixed = createIntegratedStagedLatencyEstimator();
  reverseMixed.record({ durationMs: 90000, workloadProfile: unscopedProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
  for (const durationMs of [100000, 110000, 120000, 130000]) {
    reverseMixed.record({ durationMs, workloadProfile: frontendProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
  }
  const reverseMixedTimeouts = reverseMixed.samples.filter((sample) => sample.observation === "lower-bound");
  assert.deepEqual(
    reverseMixedTimeouts.filter((sample) => sample.stage === null).map((sample) => sample.durationMs),
    [90000],
  );
  assert.deepEqual(
    reverseMixedTimeouts.filter((sample) => sample.stage === "frontend-stage").map((sample) => sample.durationMs),
    [130000, 120000, 110000, 100000],
  );
});

test("staged latency estimator evidence is isolated per generation", () => {
  const profile = createStagedWorkloadProfile([
    { path: "frontend/src/components/Header.jsx" },
    { path: "frontend/src/components/Footer.jsx" },
    { path: "frontend/src/components/Button.jsx" },
    { path: "frontend/src/components/Card.jsx" },
  ], { stage: "frontend-stage" });
  const firstGeneration = createIntegratedStagedLatencyEstimator();
  firstGeneration.record({ durationMs: 90000, workloadProfile: profile, outcome: "failure", normalizedErrorCategory: "timeout" });
  const secondGeneration = createIntegratedStagedLatencyEstimator();
  assert.equal(firstGeneration.estimate(profile), 112500);
  assert.equal(secondGeneration.estimate(profile), 34500);
  assert.equal(secondGeneration.sampleCount, 0);
});

test("successful and timeout observations retain their distinct estimator boundaries", () => {
  const successfulAtCeiling = createIntegratedStagedLatencyEstimator();
  successfulAtCeiling.record({ durationMs: 60000, requestedFileCount: 4, outcome: "success", responseReceived: true });
  assert.equal(successfulAtCeiling.estimate(4), 75000);

  const successfulAboveCeiling = createIntegratedStagedLatencyEstimator();
  successfulAboveCeiling.record({ durationMs: 60001, requestedFileCount: 4, outcome: "success", responseReceived: true });
  assert.equal(successfulAboveCeiling.samples[0].durationMs, 60001);
  assert.equal(successfulAboveCeiling.estimate(4), 75001);

  const timeoutAtCompletedCeiling = createIntegratedStagedLatencyEstimator();
  timeoutAtCompletedCeiling.record({ durationMs: 60000, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "timeout" });
  assert.equal(timeoutAtCompletedCeiling.estimate(4), 75000);

  const timeoutAboveCompletedCeiling = createIntegratedStagedLatencyEstimator();
  timeoutAboveCompletedCeiling.record({ durationMs: 60001, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "timeout" });
  assert.equal(timeoutAboveCompletedCeiling.samples[0].durationMs, 60001);
  assert.equal(timeoutAboveCompletedCeiling.estimate(4), 75001);

  const timeoutAtGenerationCeiling = createIntegratedStagedLatencyEstimator();
  timeoutAtGenerationCeiling.record({ durationMs: 270000, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "timeout" });
  assert.equal(timeoutAtGenerationCeiling.samples[0].durationMs, 270000);
  assert.equal(timeoutAtGenerationCeiling.estimate(4), 270000);

  const timeoutBeyondGenerationCeiling = createIntegratedStagedLatencyEstimator();
  timeoutBeyondGenerationCeiling.record({ durationMs: 300000, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "timeout" });
  assert.equal(timeoutBeyondGenerationCeiling.samples[0].durationMs, 270000);
  assert.equal(timeoutBeyondGenerationCeiling.estimate(4), 270000);
});

test("a 144594ms six-file Stage B success is preserved and reprices the next admission", () => {
  const estimator = createStagedLatencyEstimator();
  const firstBatch = createStagedWorkloadProfile(
    Array.from({ length: 6 }, (_, index) => ({
      path: `frontend/src/components/Generated${index + 1}.jsx`,
      language: "jsx",
      purpose: "Generated component",
    })),
    { stage: "frontend-stage", outputTokenLimit: 16000 },
  );

  assert.equal(estimator.record({
    durationMs: 144594,
    workloadProfile: firstBatch,
    outcome: "success",
    responseReceived: true,
  }), true);
  assert.equal(estimator.samples[0].durationMs, 144594);
  assert.ok(estimator.estimate(firstBatch) > 60000);

  const nextBatch = createStagedWorkloadProfile([
    { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell" },
  ], { stage: "frontend-stage", outputTokenLimit: 16000 });
  const nextEstimate = estimator.estimate(nextBatch);
  assert.equal(nextEstimate, 31433);
  assert.ok(nextEstimate > 10000, "the next workload must use the observed long-latency sample instead of the cold-start baseline");
  assert.equal(estimator.estimateRetry(nextBatch), nextEstimate);
});

test("corrected long-latency evidence still preserves retry and downstream reserves", () => {
  const previousNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const estimator = createStagedLatencyEstimator();
    const firstBatch = createStagedWorkloadProfile(
      Array.from({ length: 6 }, (_, index) => ({
        path: `frontend/src/components/Generated${index + 1}.jsx`,
        language: "jsx",
        purpose: "Generated component",
      })),
      { stage: "frontend-stage", outputTokenLimit: 16000 },
    );
    estimator.record({
      durationMs: 144594,
      workloadProfile: firstBatch,
      outcome: "success",
      responseReceived: true,
    });

    const reserve = createDownstreamReservePolicy(visualContext());
    const nextBatch = createStagedWorkloadProfile([
      { path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell" },
    ], { stage: "frontend-stage", outputTokenLimit: 16000 });
    const budget = createStagedRequestBudget(420000, "long-stage-b-observation", [
      { kind: "batch", phase: "frontend-stage", fileCount: 6, workloadProfile: firstBatch },
      { kind: "batch", phase: "frontend-stage", fileCount: 1, workloadProfile: nextBatch },
      { kind: "batch", phase: "frontend-stage", fileCount: 1, workloadProfile: nextBatch },
    ], { latencyEstimator: estimator }, reserve);
    const firstReservation = budget.consume("staged-file-generation", {
      requestKind: "batch",
      requestedFileCount: 6,
      workloadProfile: firstBatch,
    });
    budget.complete(firstReservation);
    now = 300000;
    const admission = budget.preview({
      requestKind: "batch",
      requestedFileCount: 1,
      workloadProfile: nextBatch,
      reserveRetry: true,
    });

    assert.equal(admission.estimatedCurrentRequestMs, 31433);
    assert.equal(admission.estimatedFutureProviderWorkMs, 31433);
    assert.equal(admission.retryReservationMs, 31433);
    assert.equal(admission.remainingDownstreamReserveMs, reserve.remainingMs);
    assert.equal(admission.permitted, false);
    assert.equal(
      admission.totalRequiredBudgetMs,
      admission.estimatedCurrentRequestMs
        + admission.estimatedFutureProviderWorkMs
        + admission.retryReservationMs
        + admission.existingLocalReserveMs
        + admission.remainingDownstreamReserveMs,
    );
  } finally {
    Date.now = previousNow;
  }
});

test("retained timeout evidence prices retry reservations and whole-workflow admission", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const profile = createStagedWorkloadProfile([
      { path: "frontend/src/components/Header.jsx" },
      { path: "frontend/src/components/Footer.jsx" },
      { path: "frontend/src/components/Button.jsx" },
      { path: "frontend/src/components/Card.jsx" },
    ], { stage: "frontend-stage" });
    const estimator = createIntegratedStagedLatencyEstimator();
    estimator.record({ durationMs: 90000, workloadProfile: profile, outcome: "failure", normalizedErrorCategory: "timeout" });
    for (let index = 0; index < 4; index += 1) {
      estimator.record({ durationMs: 10000, workloadProfile: profile, outcome: "success", responseReceived: true });
    }
    const reserve = createDownstreamReservePolicy(context(), { mode: "integrated" });
    const budget = createStagedRequestBudget(300000, "retained-timeout-admission", [{
      kind: "batch",
      phase: "frontend-stage",
      reservationScope: "frontend-stage",
      fileCount: 4,
      workloadProfile: profile,
    }], { requirePlannedReservation: true, latencyEstimator: estimator }, reserve);
    const requestAdmission = budget.preview({
      requestKind: "batch",
      reservationScope: "frontend-stage",
      requestedFileCount: 4,
      workloadProfile: profile,
      reserveRetry: true,
    });
    assert.equal(requestAdmission.estimatedCurrentRequestMs, 112500);
    assert.equal(requestAdmission.retryReservationMs, 112500);
    const workflowAdmission = budget.forecast({ retryAllowanceCount: 1 });
    assert.equal(workflowAdmission.plannedProviderWorkMs, 112500);
    assert.equal(workflowAdmission.retryAllowanceMs, 112500);
    assert.equal(workflowAdmission.totalRequiredBudgetMs, 250000);
    assert.equal(workflowAdmission.permitted, true);
  } finally {
    Date.now = previousNow;
  }
});

test("minimum useful timeout equality remains admissible", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const requestedFiles = [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "Application shell" }];
    const profile = createStagedWorkloadProfile(requestedFiles, { stage: "frontend-stage" });
    const reserve = createDownstreamReservePolicy(context(), { mode: "integrated" });
    const budget = createStagedRequestBudget(85000, "minimum-useful-window-equality", [{
      kind: "batch",
      phase: "frontend-stage",
      reservationScope: "frontend-stage",
      fileCount: 1,
      workloadProfile: profile,
    }], { requirePlannedReservation: true, latencyEstimator: createIntegratedStagedLatencyEstimator() }, reserve);
    const admission = budget.preview({
      requestKind: "batch",
      reservationScope: "frontend-stage",
      requestedFileCount: 1,
      workloadProfile: profile,
      reserveRetry: true,
    });
    assert.equal(admission.permitted, true);
    assert.equal(calculateSafeStagedRequestWindowMs(admission), admission.estimatedCurrentRequestMs);
  } finally {
    Date.now = previousNow;
  }
});

test("one Stage B sample reprices the complete remaining workload", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const estimator = createStagedLatencyEstimator();
    const reserve = createDownstreamReservePolicy(visualContext());
    const budget = createStagedRequestBudget(228869, "single-sample-22-file-workload", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 3 },
      { kind: "batch", fileCount: 3 },
    ], { latencyEstimator: estimator }, reserve);

    const completed = budget.consume("staged-file-generation", { requestKind: "batch", requestedFileCount: 4 });
    budget.complete(completed);
    assert.equal(budget.recordAttempt({
      durationMs: 26992,
      requestedFileCount: 4,
      outcome: "success",
      responseReceived: true,
    }), true);

    const decision = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(decision.latencySampleCount, 1);
    assert.equal(decision.remainingReservedStagedAttempts, 5);
    assert.equal(decision.estimatedCurrentRequestMs, 33740);
    assert.equal(decision.estimatedFutureProviderWorkMs, 118090);
    assert.equal(decision.requiredNominalReservationMs, 156830);
    assert.equal(decision.remainingDownstreamReserveMs, 93000);
    assert.equal(decision.totalRequiredBudgetMs, 249830);
    assert.equal(decision.permitted, false);
  } finally {
    Date.now = previousNow;
  }
});

test("timeout observations are lower bounds and unrelated failures do not corrupt the estimate", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const estimator = createStagedLatencyEstimator();
    estimator.record({ durationMs: 26992, requestedFileCount: 4, outcome: "success", responseReceived: true });
    assert.equal(estimator.estimate(4), 33740);
    assert.equal(estimator.record({ durationMs: 40000, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "timeout" }), true);
    assert.equal(estimator.describe(4).source, "completed-and-timeout-evidence");
    assert.equal(estimator.estimate(4), 50000);
    assert.equal(estimator.record({ durationMs: 59000, requestedFileCount: 4, outcome: "failure", normalizedErrorCategory: "validation_error" }), false);
    assert.equal(estimator.estimate(4), 50000);

    const reserve = createDownstreamReservePolicy(visualContext());
    const budget = createStagedRequestBudget(228869, "measured-22-file-workload", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 3 },
      { kind: "batch", fileCount: 3 },
    ], { latencyEstimator: estimator }, reserve);
    assert.equal(estimator.sampleCount, 2);
    assert.equal(estimator.estimate(4), 50000);
    assert.equal(estimator.estimate(3), 37500);
    const decision = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(decision.estimatedCurrentRequestMs, 50000);
    assert.equal(decision.estimatedFutureProviderWorkMs, 225000);
    assert.equal(decision.totalRequiredBudgetMs, 373000);
    assert.equal(decision.permitted, false);
  } finally {
    Date.now = previousNow;
  }
});

test("integrated cold-start estimates are conservative and workload-sensitive within bounds", () => {
  const estimator = createIntegratedStagedLatencyEstimator();
  const configuration = createStagedWorkloadProfile([
    { path: "frontend/package.json", language: "json", purpose: "Frontend dependencies" },
    { path: "frontend/index.html", language: "html", purpose: "Frontend document" },
  ], { stage: "frontend-stage", outputTokenLimit: 16000 });
  const componentBatch = createStagedWorkloadProfile([
    { path: "frontend/src/components/Header.jsx", language: "jsx", purpose: "Shared navigation" },
    { path: "frontend/src/components/Footer.jsx", language: "jsx", purpose: "Shared footer" },
    { path: "frontend/src/components/Button.jsx", language: "jsx", purpose: "Shared button" },
    { path: "frontend/src/components/Card.jsx", language: "jsx", purpose: "Shared card" },
  ], {
    stage: "frontend-stage",
    outputTokenLimit: 16000,
    stageContextSerializedBytes: 64 * 1024,
    attachedImagePartCount: 1,
  });
  assert.equal(estimator.estimate(configuration), 30000);
  assert.ok(estimator.estimate(componentBatch) > estimator.estimate(configuration));
  assert.ok(estimator.estimate(componentBatch) <= 60000);
  assert.equal(estimator.estimateRetry(componentBatch), estimator.estimate(componentBatch));
});

test("integrated latency evidence remains scoped to the comparable execution stage", () => {
  const estimator = createIntegratedStagedLatencyEstimator();
  const files = [
    { path: "frontend/src/components/Header.jsx", language: "jsx", purpose: "Shared navigation" },
    { path: "frontend/src/components/Footer.jsx", language: "jsx", purpose: "Shared footer" },
    { path: "frontend/src/components/Button.jsx", language: "jsx", purpose: "Shared button" },
    { path: "frontend/src/components/Card.jsx", language: "jsx", purpose: "Shared card" },
  ];
  const frontendProfile = createStagedWorkloadProfile(files, { stage: "frontend-stage" });
  const backendProfile = { ...frontendProfile, stage: "backend-stage" };
  assert.equal(estimator.record({
    durationMs: 40000,
    workloadProfile: frontendProfile,
    outcome: "success",
    responseReceived: true,
  }), true);
  assert.equal(estimator.estimate(frontendProfile), 50000);
  assert.equal(estimator.describe(frontendProfile).source, "completed-observation");
  assert.equal(estimator.estimate(backendProfile), 34500);
  assert.equal(estimator.describe(backendProfile).source, "cold-start-baseline");
});

test("provider execution is skipped when clock movement leaves less than the predicted useful window", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    let now = 0;
    let providerCalls = 0;
    const diagnostics = [];
    Date.now = () => now;
    global.fetch = async () => {
      providerCalls += 1;
      throw new Error("provider must not be called");
    };
    try {
      const value = manifest();
      const requestedFiles = [value.files.find((file) => file.path === "frontend/src/App.jsx")];
      const reserve = createDownstreamReservePolicy(context(), { mode: "integrated" });
      const underlyingBudget = createStagedRequestBudget(100000, "minimum-useful-window", [{
        kind: "batch",
        phase: "frontend-stage",
        reservationScope: "frontend-stage",
        fileCount: 1,
        workloadProfile: createStagedWorkloadProfile(requestedFiles, { stage: "frontend-stage" }),
      }], {
        requirePlannedReservation: true,
        latencyEstimator: createIntegratedStagedLatencyEstimator(),
        diagnosticSink: { record: (event) => diagnostics.push(event) },
      }, reserve);
      const sharedBudget = new Proxy(underlyingBudget, {
        get(target, property, receiver) {
          if (property === "consume") {
            return (...args) => {
              const recordId = target.consume(...args);
              now += 40000;
              return recordId;
            };
          }
          const valueAtProperty = Reflect.get(target, property, receiver);
          return typeof valueAtProperty === "function" ? valueAtProperty.bind(target) : valueAtProperty;
        },
      });
      await assert.rejects(generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "minimum-useful-window",
        deadlineAt: 100000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("minimum-useful-window", 24, { record: (event) => diagnostics.push(event) }),
        limits: getStagedGenerationLimits(),
        downstreamReserve: reserve,
        sharedRequestBudget: sharedBudget,
        reservationScope: "frontend-stage",
        followUpScope: { manifest: value, requestedFiles, requiresStageAManifest: false },
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && ["predicted-useful-window-insufficient", "nominal-or-downstream-reserve-insufficient"].includes(error.admissionReason));
      assert.equal(providerCalls, 0);
      const refusal = diagnostics.find((event) => event.reason === "predicted-useful-window-insufficient");
      assert.ok(refusal);
      assert.ok(refusal.manifestSerializedBytes > 0);
      assert.ok(refusal.stageContextSerializedBytes > 0);
      assert.ok(refusal.completedDependencyContextBytes >= 0);
      assert.equal(refusal.outputTokenLimit, 16000);
      assert.equal(refusal.acceptedManifestFileCount, value.files.length);
      assert.ok(refusal.plannedBatchCount >= 1);
      assert.equal(refusal.currentBatchIndex, 1);
      assert.deepEqual(refusal.files, ["frontend/src/App.jsx"]);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("retained timeout evidence prevents an unsafe provider timeout after successful samples", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    let now = 0;
    let providerCalls = 0;
    const diagnostics = [];
    Date.now = () => now;
    global.fetch = async () => {
      providerCalls += 1;
      throw new Error("provider must not be called");
    };
    try {
      const value = manifest();
      const requestedFiles = [value.files.find((file) => file.path === "frontend/src/App.jsx")];
      const workloadProfile = createStagedWorkloadProfile(requestedFiles, { stage: "frontend-stage" });
      const estimator = createIntegratedStagedLatencyEstimator();
      estimator.record({ durationMs: 90000, workloadProfile, outcome: "failure", normalizedErrorCategory: "timeout" });
      for (let index = 0; index < 4; index += 1) {
        estimator.record({ durationMs: 10000, workloadProfile, outcome: "success", responseReceived: true });
      }
      assert.equal(estimator.estimate(workloadProfile), 112500);
      const reserve = createDownstreamReservePolicy(context(), { mode: "integrated" });
      const underlyingBudget = createStagedRequestBudget(250000, "retained-timeout-useful-window", [{
        kind: "batch",
        phase: "frontend-stage",
        reservationScope: "frontend-stage",
        fileCount: 1,
        workloadProfile,
      }], {
        requirePlannedReservation: true,
        latencyEstimator: estimator,
        diagnosticSink: { record: (event) => diagnostics.push(event) },
      }, reserve);
      const sharedBudget = new Proxy(underlyingBudget, {
        get(target, property, receiver) {
          if (property === "consume") {
            return (...args) => {
              const recordId = target.consume(...args);
              now += 20000;
              return recordId;
            };
          }
          const valueAtProperty = Reflect.get(target, property, receiver);
          return typeof valueAtProperty === "function" ? valueAtProperty.bind(target) : valueAtProperty;
        },
      });
      await assert.rejects(generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "retained-timeout-useful-window",
        deadlineAt: 270000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("retained-timeout-useful-window", 24, { record: (event) => diagnostics.push(event) }),
        limits: getStagedGenerationLimits(),
        downstreamReserve: reserve,
        sharedRequestBudget: sharedBudget,
        reservationScope: "frontend-stage",
        followUpScope: { manifest: value, requestedFiles, requiresStageAManifest: false },
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && ["predicted-useful-window-insufficient", "nominal-or-downstream-reserve-insufficient"].includes(error.admissionReason));
      assert.equal(providerCalls, 0);
      const refusal = diagnostics.find((event) => ["predicted-useful-window-insufficient", "nominal-or-downstream-reserve-insufficient"].includes(event.reason));
      assert.ok(refusal);
      if (refusal.reason === "predicted-useful-window-insufficient") {
        assert.ok(refusal.estimatedCurrentRequestMs >= 112500);
        assert.ok(refusal.effectiveRequestTimeoutMs < refusal.estimatedCurrentRequestMs);
      }
    assert.ok(refusal.manifestSerializedBytes > 0);
    assert.ok(refusal.stageContextSerializedBytes > 0);
    assert.ok(refusal.completedDependencyContextBytes >= 0);
    assert.equal(refusal.outputTokenLimit, 16000);
    assert.equal(refusal.acceptedManifestFileCount, value.files.length);
    assert.ok(refusal.plannedBatchCount >= 1);
    assert.equal(refusal.currentBatchIndex, 1);
    assert.deepEqual(refusal.files, ["frontend/src/App.jsx"]);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("staged retry admission excludes completed batches and distinguishes admitted versus refused retries", () => {
  const previousNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const buildScenario = (remainingBeforeRetry) => {
      now = 0;
      const estimator = createStagedLatencyEstimator();
      const diagnostics = [];
      const reserve = createDownstreamReservePolicy(visualContext());
      const deadlineAt = 400000;
      const budget = createStagedRequestBudget(deadlineAt, `retry-admission-${remainingBeforeRetry}`, [
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 2 },
        { kind: "batch", fileCount: 1 },
        { kind: "batch", fileCount: 1 },
      ], {
        latencyEstimator: estimator,
        diagnosticSink: { record: (event) => diagnostics.push(event) },
      }, reserve);
      const samples = [12200, 29600, 34300];
      let active;
      for (let index = 0; index < 3; index += 1) {
        active = budget.consume("staged-file-generation", { requestKind: "batch", requestedFileCount: 4 });
        budget.complete(active);
        budget.recordAttempt({ durationMs: samples[index], requestedFileCount: 4, outcome: "success", responseReceived: true });
      }
      active = budget.consume("staged-file-generation", { requestKind: "batch", requestedFileCount: 4 });
      budget.fail(active);
      now = deadlineAt - remainingBeforeRetry;
      const beforeRetry = budget.preview({ requestKind: "workflow", requestedFileCount: 1, currentRequestMs: 0 });
      return { budget, diagnostics, beforeRetry };
    };

    const refused = buildScenario(126790);
    assert.equal(refused.beforeRetry.remainingReservedStagedAttempts, 3);
    assert.equal(refused.beforeRetry.estimatedFutureProviderWorkMs, 38500);
    assert.equal(refused.beforeRetry.remainingDownstreamReserveMs, 93000);
    assert.throws(() => refused.budget.addPotential(1, "staged-file-generation", {
      kind: "retry",
      fileCount: 4,
      diagnosticContext: { currentBatchIndex: 4, files: ["frontend/src/App.jsx"] },
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
    assert.equal(refused.budget.remainingRequests, 3, "refused retry does not consume a staged reservation");
    assert.equal(refused.diagnostics.some((event) => event.event === "budget-refused" && event.decision === "refused"), true);
    assert.equal(refused.diagnostics.some((event) => event.event === "retry-admission"), false);

    const admitted = buildScenario(174000);
    const retryId = admitted.budget.addPotential(1, "staged-file-generation", { kind: "retry", fileCount: 4 })[0];
    assert.ok(retryId);
    assert.equal(admitted.budget.remainingRequests, 4);
  } finally {
    Date.now = previousNow;
  }
});

test("latency-aware admission protects future batches and the downstream reserve", () => {
  const previousNow = Date.now;
  Date.now = () => 100000;
  try {
    const reserve = createDownstreamReservePolicy(context());
    const estimator = createStagedLatencyEstimator();
    estimator.record({ durationMs: 50000, requestedFileCount: 4, outcome: "success", responseReceived: true });
    estimator.record({ durationMs: 50000, requestedFileCount: 4, outcome: "success", responseReceived: true });
    const budget = createStagedRequestBudget(100000 + 125000, "latency-admission", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
    ], { latencyEstimator: estimator }, reserve);
    const decision = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(decision.estimatedCurrentRequestMs, 62500);
    assert.equal(decision.estimatedFutureProviderWorkMs, 62500);
    assert.equal(decision.totalRequiredBudgetMs, 173000);
    assert.equal(decision.permitted, false);
    assert.equal(evaluateStagedRequestBudget(130000, 62500, 62500, 5000, reserve.remainingMs).permitted, false);
  } finally {
    Date.now = previousNow;
  }
});

test("successful Stage B batches keep measured latency in later admission", () => {
  const previousNow = Date.now;
  Date.now = () => 0;
  try {
    const buildDecision = () => {
      const estimator = createStagedLatencyEstimator();
      const reserve = createDownstreamReservePolicy(visualContext());
      reserve.defer("advisoryReview");
      reserve.defer("postRepairReview");
      const budget = createStagedRequestBudget(250000, "third-batch-measured", [
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 4 },
        { kind: "batch", fileCount: 1 },
        { kind: "batch", fileCount: 1 },
        { kind: "batch", fileCount: 1 },
        { kind: "batch", fileCount: 1 },
      ], { latencyEstimator: estimator }, reserve);
      for (const durationMs of [30967, 17780]) {
        const active = budget.consume("staged-file-generation", {
          requestKind: "batch",
          requestedFileCount: 4,
        });
        budget.complete(active);
        budget.recordAttempt({ durationMs, requestedFileCount: 4, outcome: "success", responseReceived: true });
      }
      return budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    };

    const safe = buildDecision();
    assert.equal(safe.remainingReservedStagedAttempts, 6);
    assert.equal(safe.estimatedCurrentRequestMs, 30467);
    // One-file batches retain the 10-second minimum reserve even after the
    // measured multi-file estimate is available.
    assert.equal(safe.estimatedFutureProviderWorkMs, 70467);
    assert.equal(safe.remainingDownstreamReserveMs, 43000);
    assert.equal(safe.totalRequiredBudgetMs, 148934);
    assert.equal(safe.permitted, true);

  } finally {
    Date.now = previousNow;
  }
});

test("third-batch admission refuses when current work, one retry, future batches, and reserves do not fit", () => {
  const decision = evaluateStagedRequestBudget(
    175212,
    44889,
    67333,
    5000,
    33000,
    44889,
  );
  assert.equal(decision.requiredNominalReservationMs, 162111);
  assert.equal(decision.totalRequiredBudgetMs, 195111);
  assert.equal(decision.retryReservationMs, 44889);
  assert.equal(decision.permitted, false);
  assert.equal(decision.reason, "nominal-or-downstream-reserve-insufficient");
});

test("a timed-out Stage B batch reprices the whole workflow before retry admission", () => {
  const previousNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const estimator = createStagedLatencyEstimator();
    const reserve = createDownstreamReservePolicy(visualContext());
    reserve.defer("postRepairReview");
    reserve.defer("advisoryReview");
    const deadlineAt = 224000;
    const budget = createStagedRequestBudget(deadlineAt, "slow-first-batch-retry", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
    ], { latencyEstimator: estimator }, reserve);

    const first = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(first.remainingDownstreamReserveMs, 43000);
    assert.equal(first.estimatedCurrentRequestMs, 10000);
    assert.equal(first.estimatedFutureProviderWorkMs, 60000);
    assert.equal(first.permitted, true);
    assert.equal(calculateSafeStagedRequestWindowMs(first), 116000);

    const active = budget.consume("staged-file-generation", {
      requestKind: "batch",
      requestedFileCount: 4,
    });
    budget.complete(active);
    now = 38395;
    assert.equal(budget.recordAttempt({
      durationMs: 38395,
      requestedFileCount: 4,
      outcome: "failure",
      normalizedErrorCategory: "timeout",
      responseReceived: false,
    }), true);

    const retryBeforeAdmission = budget.preview({ requestKind: "retry", requestedFileCount: 4 });
    assert.equal(retryBeforeAdmission.latencyEstimateSource, "timeout-lower-bound");
    assert.equal(retryBeforeAdmission.estimatedCurrentRequestMs, 47994);
    assert.equal(retryBeforeAdmission.estimatedFutureProviderWorkMs, 239970);
    assert.equal(retryBeforeAdmission.remainingDownstreamReserveMs, 43000);
    assert.equal(retryBeforeAdmission.totalRequiredBudgetMs, 335964);
    assert.equal(retryBeforeAdmission.permitted, false);
    assert.throws(
      () => budget.addPotential(1, "staged-file-generation", { kind: "retry", fileCount: 4 }),
      (error) => error.code === "GENERATION_BUDGET_EXHAUSTED",
    );
  } finally {
    Date.now = previousNow;
  }
});

test("a successful no-image batch cannot let the next image-bearing batch consume its retry reserve", () => {
  const previousNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const estimator = createStagedLatencyEstimator();
    const reserve = createDownstreamReservePolicy(context());
    const budget = createStagedRequestBudget(205000, "image-bearing-second-batch", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
    ], { latencyEstimator: estimator }, reserve);

    const first = budget.consume("staged-file-generation", { requestKind: "batch", requestedFileCount: 4 });
    budget.complete(first);
    now = 33463;
    assert.equal(budget.recordAttempt({
      durationMs: 33463,
      requestedFileCount: 4,
      outcome: "success",
      responseReceived: true,
    }), true);

    const second = budget.preview({ requestKind: "batch", requestedFileCount: 4, reserveRetry: true });
    assert.equal(second.latencySampleCount, 1);
    assert.equal(second.estimatedCurrentRequestMs, 41829, "one comparable success reprices the next current attempt");
    assert.equal(second.retryReservationMs, 41829, "the first attempt reserves one observed bounded retry");
    assert.equal(second.estimatedFutureProviderWorkMs, 209145);
    assert.equal(second.totalRequiredBudgetMs, 340803);
    assert.equal(second.permitted, false);
    assert.equal(calculateSafeStagedRequestWindowMs(second), 0);

    const unsafeWithoutRetryReservation = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(calculateSafeStagedRequestWindowMs(unsafeWithoutRetryReservation), 0);
    assert.ok(second.retryReservationMs > 0);

    now += 41708;
    assert.equal(budget.recordAttempt({
      durationMs: 41708,
      requestedFileCount: 4,
      outcome: "failure",
      normalizedErrorCategory: "timeout",
      responseReceived: false,
    }), true);
    const retry = budget.preview({ requestKind: "retry", requestedFileCount: 4 });
    assert.ok(retry.estimatedCurrentRequestMs > 40000);
    assert.equal(retry.permitted, false, "the controller refuses the retry when the remaining five batches and reserves no longer fit");
    assert.throws(() => budget.addPotential(1, "staged-file-generation", {
      kind: "retry",
      fileCount: 4,
      diagnosticContext: { currentBatchIndex: 2, files: ["frontend/src/pages/Home.jsx"], attachedImagePartCount: 3 },
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
  } finally {
    Date.now = previousNow;
  }
});

test("a slow first Stage B batch refuses a retry when remaining work and protected reserves no longer fit", () => {
  const previousNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const estimator = createStagedLatencyEstimator();
    const reserve = createDownstreamReservePolicy(visualContext());
    reserve.defer("postRepairReview");
    reserve.defer("advisoryReview");
    const deadlineAt = 158395;
    const diagnostics = [];
    const budget = createStagedRequestBudget(deadlineAt, "slow-first-batch-refusal", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 4 },
    ], {
      latencyEstimator: estimator,
      diagnosticSink: { record: (event) => diagnostics.push(event) },
    }, reserve);
    const active = budget.consume("staged-file-generation", {
      requestKind: "batch",
      requestedFileCount: 4,
    });
    budget.complete(active);
    now = 38395;
    assert.equal(budget.recordAttempt({
      durationMs: 38395,
      requestedFileCount: 4,
      outcome: "failure",
      normalizedErrorCategory: "timeout",
      responseReceived: false,
    }), true);
    const retry = budget.preview({ requestKind: "retry", requestedFileCount: 4 });
    assert.equal(deadlineAt - now, 120000);
    assert.equal(retry.estimatedCurrentRequestMs, 47994);
    assert.equal(retry.totalRequiredBudgetMs, 335964);
    assert.equal(retry.permitted, false);
    assert.throws(() => budget.addPotential(1, "staged-file-generation", {
      kind: "retry",
      fileCount: 4,
      diagnosticContext: { currentBatchIndex: 1, files: ["frontend/src/App.jsx"] },
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
    const refusal = diagnostics.find((event) => event.event === "budget-refused");
    assert.equal(refusal.retryEstimateMs, 47994);
    assert.equal(refusal.latencyEstimateSource, "timeout-lower-bound");
    assert.equal(refusal.remainingBudgetMs, 120000);
  } finally {
    Date.now = previousNow;
  }
});

test("latency-aware admission permits work when the measured estimate fits without resetting the absolute deadline", () => {
  const previousNow = Date.now;
  let now = 100000;
  Date.now = () => now;
  try {
    const estimator = createStagedLatencyEstimator();
    estimator.record({ durationMs: 16000, requestedFileCount: 4, outcome: "success", responseReceived: true });
    const budget = createStagedRequestBudget(200000, "latency-absolute-deadline", [
      { kind: "batch", fileCount: 4 },
      { kind: "batch", fileCount: 1 },
    ], { latencyEstimator: estimator });
    const before = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(before.permitted, true);
    now = 180000;
    const after = budget.preview({ requestKind: "batch", requestedFileCount: 4 });
    assert.equal(after.permitted, false);
    assert.equal(after.remainingMs, 20000);
  } finally {
    Date.now = previousNow;
  }
});

test("29-file and 31-file workflows admit their first optimized file request", async () => {
  await withProvider(async () => {
    const previousInfo = console.info;
    const previousNow = Date.now;
    Date.now = () => 0;
    try {
      for (const [fileCount, extraFileCount] of [[29, 19], [31, 21]]) {
        const expectedBatchCount = Math.ceil((fileCount - 1) / 4);
        const diagnostics = [];
        const requestPhases = [];
        let fetchCalls = 0;
        console.info = (label, value) => {
          if (label === "Generation diagnostic:") diagnostics.push(JSON.parse(value));
        };
        global.fetch = async (_url, options) => {
          fetchCalls += 1;
          const body = JSON.parse(options.body);
          const system = body.messages.find((message) => message.role === "system").content;
          const phase = system.includes("Stage A manifest response only") ? "manifest" : "file-generation";
          requestPhases.push(phase);
          if (phase === "manifest") return successResponse(largeManifest(extraFileCount));
          const requested = requestedFilesFromBody(body);
          return successResponse({ files: requested.map(({ path, language }) => ({
            path,
            language,
            content: sourceByPath[path] || "export default function Section() { return null; }",
          })) });
        };
        const runId = `staged-${fileCount}-file-admission`;
        const limits = { maxFiles: 32, maxCalls: 24, batchSize: 4, maxFileBytes: 64 * 1024, maxTotalBytes: 1024 * 1024 };
        const reserve = createDownstreamReservePolicy(visualContext());
        const result = await generateProjectStaged({
          context: visualContext(),
          providerPayload: buildProviderPayload(visualContext(), "gpt-4.1-mini"),
          apiKey: "test-only",
          generationId: runId,
          deadlineAt: 231826,
          signal: new AbortController().signal,
          callBudget: createProviderCallBudget(runId, limits.maxCalls),
          limits,
          downstreamReserve: reserve,
        });
        const workflow = diagnostics.find((entry) => entry.scope === "staged-file-workflow" && entry.event === "budget-check");
        assert.ok(workflow);
        assert.equal(workflow.acceptedManifestFileCount, fileCount);
        assert.equal(workflow.plannedBatchCount, expectedBatchCount);
        assert.equal(workflow.remainingReservedStagedAttempts, expectedBatchCount);
        assert.ok(workflow.requiredNominalReservationMs >= (expectedBatchCount * 10000) + 5000);
        assert.equal(workflow.requiredNominalReservationMs,
          workflow.estimatedFutureProviderWorkMs + workflow.retryReservationMs + 5000);
        assert.equal(workflow.remainingDownstreamReserveMs, 43000);
        assert.equal(workflow.totalRequiredBudgetMs, workflow.requiredNominalReservationMs + 43000);
        assert.equal(workflow.remainingBudgetMs, 231826);
        assert.equal(workflow.decision, "permitted");
        assert.equal(workflow.reason, "predicted-whole-workflow-feasible");
        assert.equal(workflow.retryAllowanceCount, 1);
        assert.ok(workflow.remainingBudgetMs > workflow.totalRequiredBudgetMs);
        assert.equal(requestPhases[1], "file-generation");
        assert.equal(fetchCalls, expectedBatchCount + 1);
        assert.equal(result.files.length, fileCount);
      }
    } finally {
      console.info = previousInfo;
      Date.now = previousNow;
    }
  });
});

test("valid five-page and seven-page manifests proceed without correction and generate every file once", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    Date.now = () => 0;
    try {
      for (const pageCount of [5, 7]) {
        const requestedPages = Array.from({ length: pageCount }, (_, index) => `Page ${index + 1}`);
        const stagedContext = { ...context(), requirements: { pages: requestedPages } };
        const stagedManifest = multiPageManifest(pageCount);
        const generatedPaths = [];
        let manifestRequests = 0;
        global.fetch = async (_url, options) => {
          const body = JSON.parse(options.body);
          const system = body.messages.find((message) => message.role === "system").content;
          if (system.includes("Stage A manifest response only")) {
            manifestRequests += 1;
            return successResponse(stagedManifest);
          }
          const requested = requestedFilesFromBody(body);
          assert.ok(requested.length <= 4);
          generatedPaths.push(...requested.map((file) => file.path));
          return successResponse({ files: requested.map(({ path, language }) => ({
            path,
            language,
            content: sourceByPath[path] || `export default function Page${generatedPaths.length}() { return <main>Generated page</main>; }`,
          })) });
        };
        const limits = getStagedGenerationLimits();
        const result = await generateProjectStaged({
          context: stagedContext,
          providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
          apiKey: "test-only",
          generationId: `valid-${pageCount}-page-manifest`,
          deadlineAt: 270000,
          signal: new AbortController().signal,
          callBudget: createProviderCallBudget(`valid-${pageCount}-page-manifest`, limits.maxCalls),
          limits,
          downstreamReserve: createDownstreamReservePolicy(stagedContext),
        });
        assert.equal(manifestRequests, 1, "a valid manifest does not trigger correction");
        const providerPaths = stagedManifest.files.map((file) => file.path).filter((path) => path !== "README.md");
        assert.equal(generatedPaths.length, providerPaths.length);
        assert.equal(new Set(generatedPaths).size, providerPaths.length);
        assert.deepEqual(new Set(generatedPaths), new Set(providerPaths));
        assert.equal(result.files.length, stagedManifest.files.length);
        assert.ok(result.files.some((file) => file.path === "README.md"));
        assert.equal(validateGeneratedProject(result).valid, true);
      }
    } finally {
      Date.now = previousNow;
    }
  });
});

test("accepted multi-page manifests have no unattributed files when ownership and dependency evidence is complete", () => {
  const stagedContext = {
    ...context(),
    requirements: { pages: ["Page 1", "Page 2"] },
  };
  const value = multiPageManifest(2);
  const normalized = normalizeStagedManifest(value, stagedContext);
  const checked = validateGenerationManifest(normalized, stagedContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(checked.valid, true);
  const attribution = assessStagedManifestAttribution(normalized, stagedContext);
  assert.equal(attribution.unattributedFileCount, 0);
  assert.equal(attribution.attributableFileCount, normalized.files.length);
});

test("accepted Stage A manifests report bounded attribution-inconclusive files without changing acceptance", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const value = manifest();
    for (let index = 0; index < 12; index += 1) {
      value.files.push({
        path: `frontend/src/orphans/Orphan${index + 1}.jsx`,
        language: "jsx",
        purpose: "Unattributed fixture file",
        dependencies: [],
        assetIds: [],
      });
    }
    const collector = createGenerationRunCollector({ strategy: "staged" });
    global.fetch = async () => successResponse(value);
    const result = await planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "manifest-attribution-inconclusive",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("manifest-attribution-inconclusive", 8, collector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    });
    assert.equal(result.manifestCheck.valid, true);
    const event = collector.snapshot().events.find((entry) => entry.event === "manifest-attribution");
    assert.ok(event);
    assert.deepEqual(event.issueCodes, ["MANIFEST_FILE_ATTRIBUTION_INCONCLUSIVE"]);
    assert.equal(event.unattributedFileCount, 12);
    assert.equal(event.acceptedManifestFileCount, value.files.length);
    assert.equal(event.files.length, 8);
    assert.equal(event.files[0], "frontend/src/orphans/Orphan1.jsx");
  });
});

test("accepted Stage A attribution diagnostics survive terminal GenerationRun persistence snapshot", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const value = manifest();
    for (let index = 0; index < 12; index += 1) {
      value.files.push({
        path: `frontend/src/orphans/Orphan${index + 1}.jsx`,
        language: "jsx",
        purpose: "Unattributed fixture file",
        dependencies: [],
        assetIds: [],
      });
    }
    const collector = createGenerationRunCollector({ strategy: "staged" });
    global.fetch = async () => successResponse(value);
    const result = await planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "manifest-attribution-terminal-persistence",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("manifest-attribution-terminal-persistence", 8, collector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    });
    assert.equal(result.manifestCheck.valid, true);

    const previousUpdateOne = GenerationRun.updateOne;
    let terminalUpdate;
    GenerationRun.updateOne = async (_filter, update) => {
      terminalUpdate = update.$set;
      return { acknowledged: true };
    };
    const projectId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    try {
      assert.equal(await persistGenerationRunTerminal({
        collector,
        generationId: "manifest-attribution-terminal-persistence",
        projectId,
        userId,
        kind: "initial",
        model: "gpt-4.1-mini",
        status: "failed",
        endedAt: new Date(2000),
        finalOutcome: {
          errorCode: "GENERATION_BUDGET_EXHAUSTED",
          phase: "staged-file-generation",
        },
      }), true);
    } finally {
      GenerationRun.updateOne = previousUpdateOne;
    }

    assert.ok(terminalUpdate);
    const run = new GenerationRun({
      generationId: "manifest-attribution-terminal-persistence",
      projectId,
      userId,
      kind: "initial",
      model: "gpt-4.1-mini",
      startedAt: new Date(1000),
      ...terminalUpdate,
    });
    assert.equal(run.validateSync(), undefined);
    const persistedEvent = run.toObject().diagnostics.events.find((entry) => entry.event === "manifest-attribution");
    assert.ok(persistedEvent);
    assert.equal(persistedEvent.event, "manifest-attribution");
    assert.deepEqual(persistedEvent.issueCodes, ["MANIFEST_FILE_ATTRIBUTION_INCONCLUSIVE"]);
    assert.equal(persistedEvent.unattributedFileCount, 12);
    assert.equal(persistedEvent.files.length, 8);
    assert.deepEqual(persistedEvent.files, Array.from({ length: 8 }, (_, index) => `frontend/src/orphans/Orphan${index + 1}.jsx`));
    assert.equal(persistedEvent.files.every((path) => path.length <= 160 && !path.includes("..") && path.startsWith("frontend/src/orphans/")), true);
  });
});

test("initial Stage A correction diagnostics distinguish accepted, corrected, and failed revalidation", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const validManifest = manifest();
    const invalidManifest = manifest();
    invalidManifest.files = invalidManifest.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, dependencies: ["frontend/src/Missing.jsx"] }
      : file.path === "frontend/src/main.jsx"
        ? { ...file, dependencies: ["frontend/src/MissingMain.jsx"] }
        : file);

    async function runManifestCase(generationId, responses) {
      const collector = createGenerationRunCollector({ strategy: "staged" });
      let callIndex = 0;
      global.fetch = async () => successResponse(responses[Math.min(callIndex++, responses.length - 1)]);
      const result = await planValidatedStagedManifest({
        context: stagedContext,
        providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt: Date.now() + 300000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 8, collector),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(stagedContext),
      });
      return { collector, result };
    }

    const accepted = await runManifestCase("stage-a-correction-diagnostic-accepted", [validManifest]);
    const acceptedEvent = accepted.collector.snapshot().events.find((event) => event.event === "staged-manifest-correction");
    assert.ok(acceptedEvent);
    assert.equal(acceptedEvent.correctionRequired, false);
    assert.equal(acceptedEvent.correctionAttemptCount, 0);
    assert.equal(acceptedEvent.correctionRevalidated, null);
    assert.equal(acceptedEvent.manifestDisposition, "accepted");
    assert.deepEqual(acceptedEvent.issueCodes, []);
    assert.equal(accepted.result.manifestCheck.valid, true);

    const corrected = await runManifestCase("stage-a-correction-diagnostic-corrected", [invalidManifest, validManifest]);
    const correctedEvent = corrected.collector.snapshot().events.find((event) => event.event === "staged-manifest-correction");
    assert.ok(correctedEvent);
    assert.equal(correctedEvent.correctionRequired, true);
    assert.equal(correctedEvent.correctionAttemptCount, 1);
    assert.equal(correctedEvent.correctionRevalidated, true);
    assert.deepEqual(correctedEvent.revalidatedIssueCodes, []);
    assert.equal(correctedEvent.manifestDisposition, "corrected-accepted");
    assert.deepEqual(correctedEvent.issueCodes, ["UNKNOWN_FILE_DEPENDENCY"]);
    assert.equal(correctedEvent.correctionIssueSummary, "UNKNOWN_FILE_DEPENDENCY");
    assert.deepEqual(correctedEvent.unknownFileDependencyDiagnostics, [
      { path: "frontend/src/main.jsx", dependency: "frontend/src/MissingMain.jsx" },
      { path: "frontend/src/App.jsx", dependency: "frontend/src/Missing.jsx" },
    ]);
    assert.equal(corrected.result.manifestCheck.valid, true);

    let terminalUpdate;
    const previousUpdateOne = GenerationRun.updateOne;
    GenerationRun.updateOne = async (_filter, update) => {
      terminalUpdate = update.$set;
      return { acknowledged: true };
    };
    const projectId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    try {
      assert.equal(await persistGenerationRunTerminal({
        collector: corrected.collector,
        generationId: "stage-a-correction-diagnostic-corrected",
        projectId,
        userId,
        kind: "initial",
        model: "gpt-4.1-mini",
        status: "completed",
        endedAt: new Date(2000),
      }), true);
    } finally {
      GenerationRun.updateOne = previousUpdateOne;
    }
    const persistedRun = new GenerationRun({
      generationId: "stage-a-correction-diagnostic-corrected",
      projectId,
      userId,
      kind: "initial",
      model: "gpt-4.1-mini",
      startedAt: new Date(1000),
      ...terminalUpdate,
    });
    assert.equal(persistedRun.validateSync(), undefined);
    const persistedEvent = persistedRun.toObject().diagnostics.events.find((event) => event.event === "staged-manifest-correction");
    assert.ok(persistedEvent);
    assert.equal(persistedEvent.manifestDisposition, "corrected-accepted");
    assert.equal(persistedEvent.correctionRevalidated, true);
    assert.deepEqual(persistedEvent.unknownFileDependencyDiagnostics, [
      { path: "frontend/src/main.jsx", dependency: "frontend/src/MissingMain.jsx" },
      { path: "frontend/src/App.jsx", dependency: "frontend/src/Missing.jsx" },
    ]);
  });

  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const invalidManifest = manifest();
    invalidManifest.files = invalidManifest.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, dependencies: ["frontend/src/Missing.jsx"] }
      : file.path === "frontend/src/main.jsx"
        ? { ...file, dependencies: ["frontend/src/MissingMain.jsx"] }
        : file);
    const collector = createGenerationRunCollector({ strategy: "staged" });
    global.fetch = async () => successResponse(invalidManifest);
    await assert.rejects(planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "stage-a-correction-diagnostic-invalid",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("stage-a-correction-diagnostic-invalid", 8, collector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    }), (error) => error.code === "GENERATION_MANIFEST_INVALID");
    const invalidEvent = collector.snapshot({ status: "failed" }).events.find((event) => event.event === "staged-manifest-correction");
    assert.ok(invalidEvent);
    assert.equal(invalidEvent.correctionRequired, true);
    assert.equal(invalidEvent.correctionAttemptCount, 1);
    assert.equal(invalidEvent.correctionRevalidated, false);
    assert.deepEqual(invalidEvent.revalidatedIssueCodes, ["UNKNOWN_FILE_DEPENDENCY"]);
    assert.equal(invalidEvent.manifestDisposition, "corrected-invalid");
    assert.deepEqual(invalidEvent.issueCodes, ["UNKNOWN_FILE_DEPENDENCY"]);
    assert.equal(invalidEvent.correctionIssueSummary, "UNKNOWN_FILE_DEPENDENCY");
    assert.deepEqual(invalidEvent.unknownFileDependencyDiagnostics, [
      { path: "frontend/src/main.jsx", dependency: "frontend/src/MissingMain.jsx" },
      { path: "frontend/src/App.jsx", dependency: "frontend/src/Missing.jsx" },
    ]);
  });
});

test("Stage A correction diagnostics keep original and revalidated issue sets distinct", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const runCase = async (generationId, initialManifest, correctedManifest) => {
      const collector = createGenerationRunCollector({ strategy: "staged" });
      let calls = 0;
      global.fetch = async () => successResponse(calls++ === 0 ? initialManifest : correctedManifest);
      await assert.rejects(planValidatedStagedManifest({
        context: stagedContext,
        providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt: Date.now() + 300000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 8, collector),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(stagedContext),
      }), (error) => error.code === "GENERATION_MANIFEST_INVALID");
      return collector.snapshot({ status: "failed" }).events.find((event) => event.event === "staged-manifest-correction");
    };

    const initialWithTwoIssues = manifest();
    initialWithTwoIssues.files = initialWithTwoIssues.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, language: "javascript", dependencies: ["frontend/src/Missing.jsx"] }
      : file);
    const correctedWithOneOriginalIssue = manifest();
    correctedWithOneOriginalIssue.files = correctedWithOneOriginalIssue.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, language: "javascript" }
      : file);
    const partiallyFixed = await runCase(
      "stage-a-revalidated-partial-fix",
      initialWithTwoIssues,
      correctedWithOneOriginalIssue,
    );
    assert.deepEqual(partiallyFixed.issueCodes, ["UNSUPPORTED_MANIFEST_FILE_TYPE", "UNKNOWN_FILE_DEPENDENCY"]);
    assert.deepEqual(partiallyFixed.revalidatedIssueCodes, ["UNSUPPORTED_MANIFEST_FILE_TYPE"]);

    const initialWithDependencyIssue = manifest();
    initialWithDependencyIssue.files = initialWithDependencyIssue.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, dependencies: ["frontend/src/Missing.jsx"] }
      : file);
    const correctedWithNewIssue = manifest();
    correctedWithNewIssue.files.push({ ...correctedWithNewIssue.files.find((file) => file.path === "frontend/src/App.jsx"), path: "frontend/src/app.jsx" });
    const introduced = await runCase(
      "stage-a-revalidated-new-issue",
      initialWithDependencyIssue,
      correctedWithNewIssue,
    );
    assert.deepEqual(introduced.issueCodes, ["UNKNOWN_FILE_DEPENDENCY"]);
    assert.deepEqual(introduced.revalidatedIssueCodes, ["DUPLICATE_MANIFEST_PATH"]);
  });
});

test("Stage A provider diagnostics keep ownership coverage only on post-normalization events", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home", "About"] } };
    const value = manifest();
    value.visualSpecification.pages = value.visualSpecification.pages.filter(({ page }) => ["Home", "About"].includes(page));
    value.visualSpecification.hero.page = "Home";
    value.files.push(
      { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: [], assetIds: [] },
      { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page", dependencies: [], assetIds: [] },
    );
    value.pageOwnership = [
      { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
      { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
    ];
    value.files[0].purpose = "provider-secret-sentinel";

    const collector = createGenerationRunCollector({ strategy: "staged" });
    global.fetch = async () => successResponse(value);
    const result = await planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "stage-a-ownership-response-shape-flow",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("stage-a-ownership-response-shape-flow", 8, collector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    });

    assert.equal(result.manifestCheck.valid, true);
    const responseShapes = collector.snapshot().events.filter((event) => event.event === "staged-manifest-response-shape");
    assert.equal(responseShapes.length, 2);
    // The persisted event shape retains the phase and event contract; the
    // response-shape order is the pre/post sequence emitted by the provider
    // parser and normalization boundary.
    const [preNormalization, postNormalization] = responseShapes;
    assert.ok(preNormalization);
    assert.ok(postNormalization);
    assert.equal(Object.prototype.hasOwnProperty.call(preNormalization, "manifestOwnershipSummary"), false);
    assert.equal(JSON.stringify(preNormalization).includes("provider-secret-sentinel"), false);
    assert.deepEqual(postNormalization.manifestOwnershipSummary.requestedPageCoverage, [
      { page: "Home", pageOwnerCount: 1 },
      { page: "About", pageOwnerCount: 1 },
    ]);

    const invalid = JSON.parse(JSON.stringify(value));
    invalid.files = invalid.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, dependencies: ["frontend/src/Missing.jsx"] }
      : file);
    const correctionCollector = createGenerationRunCollector({ strategy: "staged" });
    let correctionCalls = 0;
    global.fetch = async () => successResponse(correctionCalls++ === 0 ? invalid : value);
    const corrected = await planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "stage-a-ownership-correction-response-shape-flow",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("stage-a-ownership-correction-response-shape-flow", 8, correctionCollector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    });
    assert.equal(corrected.manifestCheck.valid, true);
    const correctionShapes = correctionCollector.snapshot().events.filter((event) => event.event === "staged-manifest-response-shape");
    assert.equal(correctionShapes.length, 4);
    assert.equal(Object.prototype.hasOwnProperty.call(correctionShapes[0], "manifestOwnershipSummary"), false);
    assert.deepEqual(correctionShapes[1].manifestOwnershipSummary.requestedPageCoverage, [
      { page: "Home", pageOwnerCount: 1 },
      { page: "About", pageOwnerCount: 1 },
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(correctionShapes[2], "manifestOwnershipSummary"), false);
    assert.deepEqual(correctionShapes[3].manifestOwnershipSummary.requestedPageCoverage, [
      { page: "Home", pageOwnerCount: 1 },
      { page: "About", pageOwnerCount: 1 },
    ]);
  });
});

test("Stage A correction failure preserves the initial ownership summary without a fabricated correction summary", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const invalidManifest = manifest();
    invalidManifest.files = invalidManifest.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, dependencies: ["frontend/src/Missing.jsx"] }
      : file);
    const collector = createGenerationRunCollector({ strategy: "staged" });
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      if (calls === 1) return successResponse(invalidManifest);
      throw new Error("correction transport failure");
    };

    await assert.rejects(planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "stage-a-ownership-correction-failure",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("stage-a-ownership-correction-failure", 8, collector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    }));

    const events = collector.snapshot({ status: "failed" }).events;
    const responseShapes = events.filter((event) => event.event === "staged-manifest-response-shape");
    const initialPostNormalization = responseShapes[1];
    assert.ok(initialPostNormalization);
    assert.deepEqual(initialPostNormalization.manifestOwnershipSummary.requestedPageCoverage, [
      { page: "Home", pageOwnerCount: 1 },
    ]);
    assert.equal(responseShapes.some((event) => event.phase === "staged-manifest-repair"), false);
    const correctionEvent = events.find((event) => event.event === "staged-manifest-correction");
    assert.ok(correctionEvent);
    assert.equal(correctionEvent.revalidatedIssueCodes, null);
    assert.equal(Object.prototype.hasOwnProperty.call(correctionEvent, "manifestOwnershipSummary"), false);
  });
});

test("Stage A correction diagnostics keep revalidation codes null before correction revalidation", async () => {
  await withProvider(async () => {
    const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
    const invalidManifest = manifest();
    invalidManifest.files = invalidManifest.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, dependencies: ["frontend/src/Missing.jsx"] }
      : file);

    const parseCollector = createGenerationRunCollector({ strategy: "staged" });
    let parseCalls = 0;
    global.fetch = async () => {
      parseCalls += 1;
      if (parseCalls === 1) return successResponse(invalidManifest);
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "not-json" } }] }) };
    };
    await assert.rejects(planValidatedStagedManifest({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "stage-a-revalidated-parse-failure",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("stage-a-revalidated-parse-failure", 8, parseCollector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    }), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
    assert.equal(parseCollector.snapshot({ status: "failed" }).events.find((event) => event.event === "staged-manifest-correction").revalidatedIssueCodes, null);

    const originalNow = Date.now;
    const start = originalNow();
    const deadlineAt = start + 270000;
    let now = start;
    const budgetCollector = createGenerationRunCollector({ strategy: "staged" });
    Date.now = () => now;
    try {
      global.fetch = async () => {
        now = deadlineAt - 60000;
        return successResponse({ ...invalidManifest, files: invalidManifest.files.slice(0, 2) });
      };
      await assert.rejects(planValidatedStagedManifest({
        context: stagedContext,
        providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "stage-a-revalidated-budget-refusal",
        deadlineAt,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("stage-a-revalidated-budget-refusal", 8, budgetCollector),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(stagedContext),
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
      assert.equal(budgetCollector.snapshot({ status: "failed" }).events.find((event) => event.event === "staged-manifest-correction").revalidatedIssueCodes, null);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("Stage A correction diagnostics use request classification instead of manifest requirements", async () => {
  await withProvider(async () => {
    const followUpContext = targetedFollowUpContext("Make the background color white while preserving the existing layout and content.");
    followUpContext.requirements = { pages: ["Home"], devices: ["Desktop"] };
    followUpContext.visualReferences = visualContext().visualReferences;
    const followUpScope = planFollowUpScope(followUpContext, getStagedGenerationLimits());
    assert.ok(followUpScope);
    assert.equal(followUpScope.requiresStageAManifest, true);

    const visualManifest = manifest();
    visualManifest.designProfiles = [validDesignProfile()];
    const followUpCollector = createGenerationRunCollector({ strategy: "staged" });
    let followUpCalls = 0;
    global.fetch = async () => {
      followUpCalls += 1;
      return successResponse(visualManifest);
    };

    const followUpResult = await planValidatedStagedManifest({
      context: followUpContext,
      providerPayload: buildProviderPayload(followUpContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "visual-follow-up-correction-diagnostic-isolation",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("visual-follow-up-correction-diagnostic-isolation", 8, followUpCollector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(followUpContext),
      followUpScope,
      isFollowUp: true,
    });
    assert.equal(followUpCalls, 1);
    assert.equal(followUpResult.manifestCheck.valid, true);
    assert.equal(followUpCollector.snapshot().events.some((event) => event.event === "staged-manifest-correction"), false);

    const initialContext = context();
    const initialCollector = createGenerationRunCollector({ strategy: "staged" });
    let initialCalls = 0;
    global.fetch = async () => {
      initialCalls += 1;
      return successResponse(manifest());
    };
    const initialResult = await planValidatedStagedManifest({
      context: initialContext,
      providerPayload: buildProviderPayload(initialContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "initial-correction-diagnostic-regression",
      deadlineAt: Date.now() + 300000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("initial-correction-diagnostic-regression", 8, initialCollector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(initialContext),
      isFollowUp: false,
    });
    assert.equal(initialCalls, 1);
    assert.equal(initialResult.manifestCheck.valid, true);
    const initialEvent = initialCollector.snapshot().events.find((event) => event.event === "staged-manifest-correction");
    assert.ok(initialEvent);
    assert.equal(initialEvent.manifestDisposition, "accepted");
    assert.equal(initialEvent.correctionRequired, false);
  });
});

test("declared shared prerequisites remain attributable without filename or purpose inference", () => {
  const stagedContext = { ...context(), requirements: { pages: ["Home"] } };
  const value = manifest();
  value.files.push({
    path: "frontend/src/shared/Shared.jsx",
    language: "jsx",
    purpose: "Unattributed fixture prerequisite",
    dependencies: [],
    assetIds: [],
  });
  value.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/shared/Shared.jsx"];
  const normalized = normalizeStagedManifest(value, stagedContext);
  const checked = validateGenerationManifest(normalized, stagedContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(checked.valid, true);
  const attribution = assessStagedManifestAttribution(normalized, stagedContext);
  assert.equal(attribution.unattributedFileCount, 0);
});

test("downstream reserve refuses a request whose provider reserve fits but downstream work does not", () => {
  const decision = evaluateStagedBudget(50000, 1, 5000, 40000);
  assert.equal(decision.requiredNominalReservationMs, 15000);
  assert.equal(decision.totalRequiredBudgetMs, 55000);
  assert.equal(decision.remainingDownstreamReserveMs, 40000);
  assert.equal(decision.permitted, false);
  assert.equal(decision.reason, "nominal-or-downstream-reserve-insufficient");
});

test("staged retry reservations are admitted dynamically and remain downstream-protected", () => {
  const previousNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const reserve = createDownstreamReservePolicy(context());
    const sufficient = createStagedRequestBudget(70000, "dynamic-retry-admission", 1, {}, reserve);
    sufficient.consume("staged-file-generation");
    now = 10000;
    sufficient.addPotential(1, "staged-file-generation");
    sufficient.consume("staged-file-generation");
    assert.equal(sufficient.remainingRequests, 0);

    const refused = createStagedRequestBudget(60000, "dynamic-retry-refusal", 1, {}, reserve);
    now = 0;
    refused.consume("staged-file-generation");
    now = 13000;
    assert.throws(
      () => refused.addPotential(1, "staged-file-generation"),
      (error) => error.code === "GENERATION_BUDGET_EXHAUSTED",
    );
    assert.equal(refused.remainingRequests, 0);
  } finally {
    Date.now = previousNow;
  }
});

test("retry admission refusal emits one pre-attempt diagnostic without starting a provider request", () => {
  const previousNow = Date.now;
  const previousInfo = console.info;
  const events = [];
  let now = 0;
  Date.now = () => now;
  console.info = (label, value) => {
    if (label === "Generation diagnostic:") events.push(JSON.parse(value));
  };
  try {
    const budget = createStagedRequestBudget(60000, "retry-refusal-diagnostic", 1, {}, createDownstreamReservePolicy(context()));
    budget.consume("staged-file-generation", { providerCallCount: 1 });
    now = 13000;
    let refusalError;
    assert.throws(() => budget.addPotential(1, "staged-file-generation", {
      kind: "retry",
      fileCount: 4,
      diagnosticContext: {
        acceptedManifestFileCount: 10,
        plannedBatchCount: 3,
        manifestSerializedBytes: 12000,
        stageContextSerializedBytes: 2400,
        completedDependencyContextBytes: 800,
        outputTokenLimit: 16000,
        currentBatchIndex: 2,
        files: ["frontend/src/App.jsx"],
        recoveryDepth: 0,
        providerCallCount: 1,
      },
    }), (error) => {
      refusalError = error;
      return error.code === "GENERATION_BUDGET_EXHAUSTED"
        && error.budgetFailureType === "protected-reserve-admission-refused"
        && error.remainingBudgetMs === 47000
        && error.requiredBudgetMs === 58000
        && error.budgetShortfallMs === 11000
        && error.admissionReason === "nominal-or-downstream-reserve-insufficient";
    });
    assert.ok(refusalError);
    const refusal = events.filter((event) => event.event === "budget-refused");
    assert.equal(refusal.length, 1);
    assert.equal(refusal[0].generationId, "retry-refusal-diagnostic");
    assert.equal(refusal[0].requestKind, "retry");
    assert.equal(refusal[0].reason, "nominal-or-downstream-reserve-insufficient");
    assert.equal(refusal[0].decision, "refused");
    assert.equal(refusal[0].outcome, "budget-exhausted");
    assert.deepEqual(refusal[0].files, ["frontend/src/App.jsx"]);
    assert.equal(refusal[0].currentBatchIndex, 2);
    assert.equal(refusal[0].acceptedManifestFileCount, 10);
    assert.equal(refusal[0].plannedBatchCount, 3);
    assert.equal(refusal[0].manifestSerializedBytes, 12000);
    assert.equal(refusal[0].stageContextSerializedBytes, 2400);
    assert.equal(refusal[0].completedDependencyContextBytes, 800);
    assert.equal(refusal[0].outputTokenLimit, 16000);
    assert.equal(refusal[0].providerCallCount, 1);
    assert.equal(events.some((event) => event.scope === "provider-attempt" && event.event === "start"), false);
  } finally {
    Date.now = previousNow;
    console.info = previousInfo;
  }
});

test("planned reservation refusals retain available Stage B diagnostic context", () => {
  const collector = createGenerationRunCollector({ strategy: "staged" });
  const budget = createStagedRequestBudget(Date.now() + 100000, "planned-reservation-diagnostic", [{
    kind: "batch",
    phase: "staged-file-generation",
    reservationScope: "frontend-stage",
    fileCount: 1,
  }], {
    requirePlannedReservation: true,
    diagnosticSink: collector,
  });

  assert.throws(() => budget.consume("staged-file-generation", {
    requestKind: "recovery",
    reservationScope: "frontend-stage",
    requestedFileCount: 1,
    acceptedManifestFileCount: 10,
    plannedBatchCount: 3,
    manifestSerializedBytes: 12000,
    stageContextSerializedBytes: 2400,
    completedDependencyContextBytes: 800,
    outputTokenLimit: 20000,
    currentBatchIndex: 2,
    files: ["frontend/src/App.jsx"],
  }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");

  const refusal = collector.snapshot().events.find((event) => event.refusalReason === "planned-reservation-missing");
  assert.ok(refusal);
  assert.equal(refusal.acceptedManifestFileCount, 10);
  assert.equal(refusal.plannedBatchCount, 3);
  assert.equal(refusal.manifestSerializedBytes, 12000);
  assert.equal(refusal.stageContextSerializedBytes, 2400);
  assert.equal(refusal.completedDependencyContextBytes, 800);
  assert.equal(refusal.outputTokenLimit, 20000);
  assert.equal(refusal.batchIndex, 2);
  assert.deepEqual(refusal.files, ["frontend/src/App.jsx"]);
});

test("positive-time budget refusal is distinct from actual absolute deadline expiration", async () => {
  const previousNow = Date.now;
  const previousError = console.error;
  const budgetLogs = [];
  let now = 0;
  Date.now = () => now;
  console.error = (label, value) => budgetLogs.push(`${label} ${value || ""}`);
  try {
    const budget = createStagedRequestBudget(60000, "positive-time-budget-refusal", 1, {}, createDownstreamReservePolicy(context()));
    budget.consume("staged-file-generation");
    now = 13000;
    assert.throws(() => budget.addPotential(1, "staged-file-generation"), (error) => {
      assert.equal(error.code, "GENERATION_BUDGET_EXHAUSTED");
      assert.equal(error.budgetFailureType, "protected-reserve-admission-refused");
      assert.ok(error.remainingBudgetMs > 0);
      return true;
    });
  } finally {
    Date.now = previousNow;
    console.error = previousError;
  }
  assert.doesNotMatch(budgetLogs.join("\n"), /Generation deadline exhausted/);
  assert.match(budgetLogs.join("\n"), /Staged generation budget admission refused/);

  await withProvider(async () => {
    let calls = 0;
    const budgetLogs = [];
    const collector = createGenerationRunCollector({ startedAt: new Date(), strategy: "whole-project" });
    const previousError = console.error;
    console.error = (label, value) => budgetLogs.push(`${label} ${value || ""}`);
    global.fetch = async () => { calls += 1; throw new Error("request must not start"); };
    try {
      await assert.rejects(requestProviderProject({}, "test-only", {
        generationId: "absolute-deadline-budget-failure",
        phase: "staged-file-generation",
        deadlineAt: Date.now() - 1,
        callBudget: createProviderCallBudget("absolute-deadline-budget-failure", 2, collector),
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && error.budgetFailureType === "absolute-deadline-expired");
      assert.equal(calls, 0);
      const refusal = collector.snapshot().events.find((event) => event.event === "budget-refused");
      assert.ok(refusal);
      assert.equal(refusal.errorCode, "GENERATION_BUDGET_EXHAUSTED");
      assert.equal(refusal.phase, "staged-file-generation");
      assert.equal(refusal.budgetFailureType, "absolute-deadline-expired");
      assert.equal(refusal.remainingBudgetMs, 0);
    } finally {
      console.error = previousError;
    }
    assert.match(budgetLogs.join("\n"), /Generation deadline exhausted/);
  });
});

test("provider timeout caused by the deadline has a distinct internal classification", async () => {
  await withProvider(async () => {
    const previousTimeout = AbortSignal.timeout;
    const timeoutController = new AbortController();
    timeoutController.abort();
    AbortSignal.timeout = () => timeoutController.signal;
    try {
      global.fetch = async () => {
        const error = new Error("timed out");
        error.name = "TimeoutError";
        throw error;
      };
      await assert.rejects(requestProviderProject({}, "test-only", {
        generationId: "deadline-provider-timeout",
        phase: "staged-file-generation",
        deadlineAt: Date.now() + 10000,
        timeoutMs: 20000,
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED"
        && error.budgetFailureType === "provider-timeout-deadline");
    } finally {
      AbortSignal.timeout = previousTimeout;
    }
  });
});

test("staged downstream reserves include buildability exactly once and retain persistence separately", () => {
  const legacy = createDownstreamReservePolicy({});
  const integrated = createDownstreamReservePolicy({}, { mode: "integrated" });
  assert.equal(legacy.stages.frontendBuildability, STAGED_FRONTEND_BUILDABILITY_RESERVE_MS);
  assert.equal(legacy.stages.persistence, STAGED_PERSISTENCE_RESERVE_MS);
  assert.equal(integrated.stages.frontendBuildability, STAGED_FRONTEND_BUILDABILITY_RESERVE_MS);
  assert.equal(integrated.stages.persistence, STAGED_PERSISTENCE_RESERVE_MS);
  assert.equal(legacy.getRemainingMs(["frontendBuildability"]), legacy.remainingMs - STAGED_FRONTEND_BUILDABILITY_RESERVE_MS);
  assert.equal(integrated.getRemainingMs(["frontendBuildability"]), integrated.remainingMs - STAGED_FRONTEND_BUILDABILITY_RESERVE_MS);
});

test("downstream reserve policy releases only completed stages and skips inapplicable reviews", () => {
  const withoutReview = createDownstreamReservePolicy(context());
  assert.equal(withoutReview.stages.advisoryReview, 0);
  assert.equal(withoutReview.stages.postRepairReview, 0);
  const initial = withoutReview.remainingMs;
  withoutReview.release("stagedAssembly");
  assert.equal(withoutReview.remainingMs, initial - 1000);
  assert.equal(withoutReview.stages.qualityRepair > 0, true);

  const withReview = createDownstreamReservePolicy(visualContext());
  assert.equal(withReview.stages.advisoryReview > 0, true);
  assert.equal(withReview.stages.postRepairReview > 0, true);
  const beforeRelease = withReview.remainingMs;
  const advisoryReserve = withReview.stages.advisoryReview;
  withReview.release("advisoryReview");
  assert.equal(withReview.remainingMs, beforeRelease - advisoryReserve);

  const integrated = createDownstreamReservePolicy(visualContext(), { mode: "integrated" });
  assert.equal(integrated.mode, "integrated");
  assert.equal(Object.prototype.hasOwnProperty.call(integrated.stages, "qualityRepair"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(integrated.stages, "advisoryReview"), false);
  assert.equal(integrated.stages.stagedAssembly, 1000);
  assert.equal(integrated.stages.qualityValidation, 1000);
  assert.equal(integrated.stages.finalIntegration, 1000);
  assert.equal(integrated.stages.completionAuthorization, 1000);
  assert.equal(integrated.stages.finalization, 1000);
  assert.equal(integrated.stages.frontendBuildability, 10000);
  assert.equal(integrated.stages.persistence, 5000);
  assert.equal(integrated.remainingMs, 20000);
  assert.equal(withReview.mode, "legacy");
  assert.equal(withReview.stages.qualityRepair > 0, true);
});

test("generation plans select distinct integrated and legacy downstream reserve policies", () => {
  const legacy = createGenerationPlan(context(), "gpt-4.1-mini", "legacy-reserve-plan");
  const integrated = createGenerationPlan(context(), "gpt-4.1-mini", "integrated-reserve-plan", null, { integratedStaged: true });
  assert.equal(legacy.downstreamReserve.mode, "legacy");
  assert.equal(legacy.downstreamReserve.stages.qualityRepair > 0, true);
  assert.equal(integrated.downstreamReserve.mode, "integrated");
  assert.equal(Object.prototype.hasOwnProperty.call(integrated.downstreamReserve.stages, "qualityRepair"), false);
  assert.equal(integrated.downstreamReserve.remainingMs, 20000);
});

test("downstream reserve admission remains protected while a stage is pending", () => {
  const reserve = createDownstreamReservePolicy(visualContext());
  const originalNow = Date.now;
  Date.now = () => 100000;
  try {
    assert.equal(hasDownstreamReserve(100000 + reserve.remainingMs, reserve), true);
    assert.equal(hasDownstreamReserve(100000 + reserve.remainingMs - 1, reserve), false);
    const nominalOnly = evaluateStagedBudget(60000, 1 + 3, 5000);
    assert.equal(nominalOnly.permitted, true);
    assert.equal(evaluateStagedBudget(60000, 1 + 3, 5000, reserve.remainingMs).permitted, false);
  } finally {
    Date.now = originalNow;
  }
});

test("review admission race is refused at the provider boundary after the clock advances", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    let now = 100000;
    const reserve = createDownstreamReservePolicy(visualContext());
    const deadlineAt = now + reserve.remainingMs;
    Date.now = () => now;
    try {
      assert.equal(hasDownstreamReserve(deadlineAt, reserve), true);
      now += 1;
      await assert.rejects(requestProviderProject({ model: "gpt-4.1-mini", messages: [] }, "test-only", {
        generationId: "review-admission-race",
        phase: "advisory-review",
        deadlineAt,
        minimumRemainingMs: reserve.remainingMs,
      }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
    } finally {
      Date.now = originalNow;
    }
  });
});

test("provider finish_reason length is classified as token-limit truncation", async () => {
  await withProvider(async () => {
    global.fetch = async () => limitedResponse();
    await assert.rejects(requestProviderProject({}, "test-only", {
      generationId: "staged-token-truncation",
      phase: "staged-file-generation",
      deadlineAt: Date.now() + 10000,
    }), (error) => error.code === "INCOMPLETE_PROVIDER_RESPONSE"
      && error.providerErrorCategory === "token_limit");
  });
});

test("malformed JSON without token-limit finish reason remains a malformed response", async () => {
  await withProvider(async () => {
    global.fetch = async () => ({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: "stop", message: { content: '{"files":[' } }] }),
    });
    await assert.rejects(requestProviderProject({}, "test-only", {
      generationId: "staged-malformed-json",
      phase: "staged-file-generation",
      deadlineAt: Date.now() + 10000,
    }), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE"
      && error.providerErrorCategory === "invalid_json");
  });
});

test("staged provider diagnostics record bounded response metadata without content", async () => {
  await withProvider(async () => {
    const events = [];
    const previousInfo = console.info;
    const responseBody = JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ files: [{ path: "frontend/src/App.jsx", content: "private generated source" }] }) } }] });
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") events.push(JSON.parse(value));
    };
    global.fetch = async () => ({
      ok: true,
      clone: () => ({ text: async () => responseBody }),
      json: async () => JSON.parse(responseBody),
    });
    try {
      await requestProviderProject({}, "test-only", {
        generationId: "staged-response-metadata",
        phase: "staged-file-recovery",
        deadlineAt: Date.now() + 10000,
        providerDiagnosticContext: {
          stage: "staged-file-recovery",
          batchIndex: 2,
          files: ["frontend/src/App.jsx"],
          requestedFileCount: 1,
          recoveryDepth: 1,
        },
      });
    } finally {
      console.info = previousInfo;
    }
    const start = events.find((event) => event.event === "start");
    const end = events.find((event) => event.event === "end");
    assert.equal(start.stage, "staged-file-recovery");
    assert.equal(start.batchIndex, 2);
    assert.equal(start.recoveryDepth, 1);
    assert.equal(end.rawResponseCharacterCount, responseBody.length);
    assert.equal(end.providerFinishReason, "stop");
    assert.equal(end.responseTruncated, false);
    assert.equal(end.normalizedErrorCategory, null);
    assert.equal(end.requestedFileCount, 1);
    assert.equal(JSON.stringify(events).includes("private generated source"), false);
    assert.equal(JSON.stringify(events).includes("test-only"), false);
  });
});

test("staged token-limit diagnostics identify truncation and preserve bounded response size", async () => {
  await withProvider(async () => {
    const events = [];
    const previousInfo = console.info;
    const responseBody = JSON.stringify({ choices: [{ finish_reason: "length", message: { content: '{"files":[' } }] });
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") events.push(JSON.parse(value));
    };
    global.fetch = async () => ({
      ok: true,
      clone: () => ({ text: async () => responseBody }),
      json: async () => JSON.parse(responseBody),
    });
    try {
      await assert.rejects(requestProviderProject({}, "test-only", {
        generationId: "staged-token-diagnostic",
        phase: "staged-file-generation",
        deadlineAt: Date.now() + 10000,
      }), (error) => error.code === "INCOMPLETE_PROVIDER_RESPONSE"
        && error.providerErrorCategory === "token_limit");
    } finally {
      console.info = previousInfo;
    }
    const end = events.find((event) => event.event === "end");
    assert.equal(end.providerFinishReason, "length");
    assert.equal(end.responseTruncated, true);
    assert.equal(end.normalizedErrorCategory, "token_limit");
    assert.equal(end.rawResponseCharacterCount, responseBody.length);
  });
});

test("staged provider failure diagnostics retain category and bounded response size", async () => {
  await withProvider(async () => {
    const events = [];
    const previousInfo = console.info;
    const responseBody = JSON.stringify({ error: { type: "server_error", message: "private provider detail" } });
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") events.push(JSON.parse(value));
    };
    global.fetch = async () => ({
      ok: false,
      status: 503,
      headers: { get: () => null },
      clone: () => ({ text: async () => responseBody }),
      json: async () => JSON.parse(responseBody),
    });
    try {
      await assert.rejects(requestProviderProject({}, "test-only", {
        generationId: "staged-provider-failure",
        phase: "staged-file-generation",
        deadlineAt: Date.now() + 10000,
      }), (error) => error.code === "PROVIDER_ERROR");
    } finally {
      console.info = previousInfo;
    }
    const end = events.find((event) => event.event === "end");
    assert.equal(end.normalizedErrorCategory, "server_error");
    assert.equal(end.rawResponseCharacterCount, responseBody.length);
    assert.equal(JSON.stringify(events).includes("private provider detail"), false);
  });
});

test("pre-connect retries emit a normalized network category", async () => {
  await withProvider(async () => {
    const events = [];
    const previousInfo = console.info;
    let calls = 0;
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") events.push(JSON.parse(value));
    };
    global.fetch = async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("transport detail"), { cause: { code: "ECONNREFUSED" } });
      return successResponse({ ok: true });
    };
    try {
      await requestProviderProject({}, "test-only", {
        generationId: "staged-preconnect-retry",
        phase: "staged-file-generation",
        deadlineAt: Date.now() + 10000,
      });
    } finally {
      console.info = previousInfo;
    }
    const ends = events.filter((event) => event.event === "end");
    assert.equal(ends[0].normalizedErrorCategory, "network_error");
    assert.equal(ends[1].outcome, "success");
    assert.equal(JSON.stringify(events).includes("transport detail"), false);
  });
});

test("diagnostic paths preserve valid project paths and replace unsafe values", async () => {
  await withProvider(async () => {
    const events = [];
    const previousInfo = console.info;
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") events.push(JSON.parse(value));
    };
    global.fetch = async () => successResponse({ ok: true });
    try {
      await requestProviderProject({}, "test-only", {
        generationId: "staged-path-diagnostics",
        phase: "staged-file-recovery",
        deadlineAt: Date.now() + 10000,
        providerDiagnosticContext: {
          files: ["../secret.txt", "frontend/src/\u0000prompt.jsx", "frontend/src/App.jsx"],
          batchIndex: 1,
          recoveryDepth: 1,
        },
      });
    } finally {
      console.info = previousInfo;
    }
    const start = events.find((event) => event.event === "start");
    assert.deepEqual(start.files, ["[invalid-path]", "[invalid-path]", "frontend/src/App.jsx"]);
    assert.equal(JSON.stringify(events).includes("secret.txt"), false);
    assert.equal(JSON.stringify(events).includes("prompt.jsx"), false);
  });
});

test("batch reservation-before values remain stable across provider retries", async () => {
  await withProvider(async () => {
    const events = [];
    const previousInfo = console.info;
    let calls = 0;
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") events.push(JSON.parse(value));
    };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (system.includes("Stage A manifest response only")) return successResponse(manifest());
      if (calls === 2) return {
        ok: false,
        status: 429,
        headers: { get: (name) => name === "retry-after-ms" ? "0" : null },
        json: async () => ({ error: { type: "rate_limit_error" } }),
      };
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    try {
      await generateProject({ ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] } }, { generationId: "staged-batch-retry-reservation" });
    } finally {
      console.info = previousInfo;
    }
    const requestEnd = events.find((event) => event.scope === "staged-file-request" && event.event === "end" && event.batchIndex === 1);
    assert.equal(requestEnd.remainingReservedStagedAttemptsBefore, 3);
    assert.equal(requestEnd.nominalReservationBeforeMs, 45000);
    assert.equal(requestEnd.remainingReservedStagedAttemptsAfter, 2);
    assert.equal(requestEnd.nominalReservationAfterMs, 25000);
    const attemptEnds = events.filter((event) => event.scope === "provider-attempt" && event.event === "end" && event.batchIndex === 1);
    assert.deepEqual(attemptEnds.slice(0, 2).map((event) => [event.attempt, event.attemptReservedAttemptsBefore, event.attemptReservedAttemptsAfter]), [
      [1, 3, 2],
      [2, 3, 2],
    ]);
    const retryAdmission = events.find((event) => event.scope === "staged-file-request" && event.event === "retry-admission");
    assert.equal(retryAdmission?.decision, "started");
    assert.equal(retryAdmission?.outcome, "admitted");
  });
});

test("a staged provider attempt may exceed nominal reservation while its timeout stays deadline bounded", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    let now = 100000;
    const deadlineAt = 150000;
    Date.now = () => now;
    try {
      global.fetch = async () => {
        now += 20000;
        return successResponse(manifest());
      };
      await requestProviderProject({}, "test-only", {
        generationId: "staged-latency-window",
        phase: "staged-file-generation",
        deadlineAt,
        timeoutMs: 240000,
      });
      assert.equal(now - 100000 > 10000, true);
      assert.equal(evaluateStagedBudget(30000, 1, 5000, 33000).permitted, false);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("staged request diagnostics expose bounded workload metadata and effective timeout preserves future and downstream reserves", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    const previousTimeout = AbortSignal.timeout;
    const previousInfo = console.info;
    const timeoutValues = [];
    const diagnostics = [];
    Date.now = () => 0;
    AbortSignal.timeout = (milliseconds) => {
      timeoutValues.push(milliseconds);
      return new AbortController().signal;
    };
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") diagnostics.push(JSON.parse(value));
    };
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (system.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    try {
      const stagedContext = context();
      const limits = getStagedGenerationLimits();
      await generateProjectStaged({
        context: stagedContext,
        providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "staged-safe-window-diagnostics",
        deadlineAt: 100000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("staged-safe-window-diagnostics", limits.maxCalls),
        limits,
        downstreamReserve: createDownstreamReservePolicy(stagedContext),
      });
    } finally {
      Date.now = previousNow;
      AbortSignal.timeout = previousTimeout;
      console.info = previousInfo;
    }
    const workflow = diagnostics.find((event) => event.scope === "staged-file-workflow");
    assert.ok(workflow.manifestSerializedBytes > 0);
    assert.ok(workflow.visualSpecificationBytes > 0);
    assert.deepEqual(workflow.manifestCorrectionIssueCodes, []);
    const firstRequest = diagnostics.find((event) => event.scope === "staged-file-request" && event.event === "budget-check" && event.currentBatchIndex === 1);
    assert.ok(firstRequest.stageContextSerializedBytes > 0);
    assert.ok(firstRequest.completedDependencyContextBytes >= 0);
    assert.equal(firstRequest.attachedImagePartCount, 0);
    assert.equal(firstRequest.filePurposeClassifications.length, firstRequest.requestedFileCount);
    assert.ok(firstRequest.filePurposeClassifications.every((entry) => /^[a-z-]+$/.test(entry.category)));
    assert.equal(firstRequest.effectiveRequestTimeoutMs, 22000);
    assert.equal(firstRequest.latencyEstimateSource, "cold-start-baseline");
    assert.equal(firstRequest.timeoutAllocationReason, "remaining-deadline-after-future-batches-retry-and-downstream-reserves");
    assert.equal(timeoutValues[1], 22000, "the first staged file request uses the protected safe execution window");
    assert.equal(firstRequest.effectiveRequestTimeoutMs
      + firstRequest.estimatedFutureProviderWorkMs
      + firstRequest.retryReservationMs
      + firstRequest.remainingDownstreamReserveMs
      + firstRequest.existingLocalReserveMs, 100000);
    assert.equal(calculateSafeStagedRequestWindowMs({
      remainingMs: firstRequest.remainingBudgetMs,
      estimatedFutureProviderWorkMs: firstRequest.estimatedFutureProviderWorkMs,
      retryReservationMs: firstRequest.retryReservationMs,
      remainingDownstreamReserveMs: firstRequest.remainingDownstreamReserveMs,
      existingLocalReserveMs: firstRequest.existingLocalReserveMs,
    }), 22000);
    assert.equal(JSON.stringify(diagnostics).includes("Generated page"), false);
  });
});

test("recursive sibling recovery reservations retain protection and release only completed child allowance", () => {
  const reserve = createDownstreamReservePolicy(context());
  const originalNow = Date.now;
  Date.now = () => 100000;
  try {
    const budget = createStagedRequestBudget(100000 + 200000, "recursive-siblings", 6, {
      acceptedManifestFileCount: 12,
      plannedBatchCount: 3,
    }, reserve);
    budget.consume("staged-file-generation");
    const beforeSplit = budget.remainingRequests;
    budget.addPotential(8, "staged-file-recovery");
    assert.equal(budget.remainingRequests, beforeSplit + 8);
    const beforeChildCompletion = budget.remainingRequests;
    budget.consume("staged-file-recovery");
    budget.releaseUnused(2);
    assert.equal(budget.remainingRequests, beforeChildCompletion - 3);
    assert.equal(budget.remainingRequests > 0, true);
    assert.equal(evaluateStagedBudget(200000, budget.remainingRequests, 5000, reserve.remainingMs).permitted, true);
  } finally {
    Date.now = originalNow;
  }
});

test("complex projects enter staged generation before any whole-project provider call", async () => {
  await withProvider(async () => {
    let calls = 0;
    const stages = [];
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      stages.push(system.includes("Stage A manifest response only") ? "manifest" : "files");
      if (stages.at(-1) === "manifest") return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject({ ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] } }, { generationId: "complex-before-initial" });
    assert.equal(stages[0], "manifest");
    assert.equal(calls, 4);
    assert.equal(result.projectName, "Cafe");
  });
});

test("a later staged batch importing an undeclared supported package is rejected before finalization", async () => {
  await withProvider(async () => {
    const stagedManifest = manifest();
    stagedManifest.files.push({
      path: "frontend/src/components/OptionalCard.jsx",
      language: "jsx",
      purpose: "Optional card component",
      dependencies: [],
      assetIds: [],
    });
    const batchByPath = new Map();
    let fileBatchIndex = 0;
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (system.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      fileBatchIndex += 1;
      const requested = requestedFilesFromBody(body);
      requested.forEach(({ path }) => batchByPath.set(path, fileBatchIndex));
      return successResponse({
        files: requested.map(({ path, language }) => ({
          path,
          language,
          content: path === "frontend/src/components/OptionalCard.jsx"
            ? 'import PropTypes from "prop-types"; export default function OptionalCard(){ return <article />; } OptionalCard.propTypes = { title: PropTypes.string };'
            : sourceByPath[path],
        })),
      });
    };

    await assert.rejects(
      generateProject(
        { ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] } },
        { generationId: "staged-later-undeclared-package" },
      ),
      (error) => error.code === "INVALID_GENERATED_PROJECT"
        && error.issueCodes.includes("UNDECLARED_FRONTEND_DEPENDENCY"),
    );
    assert.ok(batchByPath.get("frontend/package.json") < batchByPath.get("frontend/src/components/OptionalCard.jsx"));
  });
});

test("structurally successful staged batches with malformed App.jsx are rejected before finalization", async () => {
  await withProvider(async () => {
    const stagedManifest = manifest();
    stagedManifest.layoutIslands = { version: 1, islands: [] };
    const malformedApp = [
      "import React from \"react\";",
      "export default function App() {",
      "  return (",
      "    <main>",
      "      <h1>Portfolio</h1>",
      "      <p>About</p>",
      "      <section>",
      "        <h2>Projects</h2>",
      "        <p>One</p>",
      "      </section>",
      "    </main>",
      "  );",
      "}",
      "",
      "const footer = true;",
      "}",
    ].join("\n");
    const batchByPath = new Map();
    let fileBatchIndex = 0;
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (system.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      fileBatchIndex += 1;
      const requested = requestedFilesFromBody(body);
      requested.forEach(({ path }) => batchByPath.set(path, fileBatchIndex));
      return successResponse({
        files: requested.map(({ path, language }) => ({
          path,
          language,
            content: path === "frontend/src/App.jsx" ? malformedApp : sourceByPath[path],
        })),
      });
    };

    await assert.rejects(
      generateProject(
        { ...context(), requirements: { pages: ["Home", "About", "Contact"] } },
        { generationId: "staged-malformed-jsx" },
      ),
      (error) => error.code === "LAYOUT_IDENTITY_INVALID"
        && error.issueCodes.includes("FRONTEND_IMPORT_PARSE_FAILED")
        && error.issueCodes.includes("LAYOUT_SOURCE_PARSE_FAILED")
        && error.validationDiagnostics.some((issue) => issue.code === "FRONTEND_IMPORT_PARSE_FAILED" && issue.file === "frontend/src/App.jsx" && issue.line === 16 && issue.column === 0)
        && error.validationDiagnostics.some((issue) => issue.code === "LAYOUT_SOURCE_PARSE_FAILED" && issue.file === "frontend/src/App.jsx" && issue.line === 16 && issue.column === 0),
    );
    assert.equal(batchByPath.has("frontend/src/App.jsx"), true);
    assert.deepEqual(
      [...batchByPath.keys()].sort(),
      stagedManifest.files.filter((file) => file.path !== "README.md").map((file) => file.path).sort(),
    );
  });
});

test("staged file budget diagnostics identify the bounded request without source content", async () => {
  await withProvider(async () => {
    const diagnostics = [];
    const previousInfo = console.info;
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") diagnostics.push(JSON.parse(value));
    };
    try {
      global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) return successResponse(manifest());
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      await generateProject({ ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] } }, { generationId: "staged-budget-diagnostics" });
    } finally {
      console.info = previousInfo;
    }
    const event = diagnostics.find((entry) => entry.scope === "staged-file-request" && entry.event === "budget-check");
    const workflow = diagnostics.find((entry) => entry.scope === "staged-file-workflow" && entry.event === "budget-check");
    assert.ok(event);
    assert.ok(workflow);
    assert.equal(event.generationId, "staged-budget-diagnostics");
    assert.equal(event.acceptedManifestFileCount, 10);
    assert.equal(event.plannedBatchCount, 3);
    assert.equal(event.currentBatchIndex, 1);
    assert.deepEqual(event.files, ["frontend/package.json", "backend/package.json", "frontend/index.html", "frontend/src/App.jsx"]);
    assert.equal(event.remainingReservedStagedAttempts, 3);
    assert.equal(event.requiredNominalReservationMs, 45000);
    assert.equal(event.remainingDownstreamReserveMs, 43000);
    assert.equal(event.existingLocalReserveMs, 5000);
    assert.equal(event.totalRequiredBudgetMs, 88000);
    assert.equal(event.configuredProviderTimeoutMs, 240000);
    const expectedEffectiveTimeout = event.remainingBudgetMs
      - event.estimatedFutureProviderWorkMs
      - event.retryReservationMs
      - event.remainingDownstreamReserveMs
      - event.existingLocalReserveMs;
    assert.ok(Math.abs(event.effectiveRequestTimeoutMs - expectedEffectiveTimeout) <= 1);
    assert.ok(event.effectiveRequestTimeoutMs < event.configuredProviderTimeoutMs);
    assert.equal(event.outputTokenLimit, 16000);
    assert.equal(workflow.plannedOutputTokenLimit, 16000);
    assert.equal(Object.prototype.hasOwnProperty.call(workflow, "outputTokenLimit"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "prompt"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(event, "source"), false);
  });
});

test("staged enforcement logs a structured refusal when time falls after the initial check", () => {
  const previousNow = Date.now;
  const previousInfo = console.info;
  const previousError = console.error;
  const events = [];
  let now = 100000;
  Date.now = () => now;
  console.info = (label, value) => {
    if (label === "Generation diagnostic:") events.push(JSON.parse(value));
  };
  console.error = () => {};
  try {
    const deadlineAt = 115000;
    assert.equal(evaluateStagedBudget(deadlineAt - now, 1).permitted, true);
    now = 100001;
    const budget = createStagedRequestBudget(deadlineAt, "staged-race", 1);
    assert.throws(() => budget.consume("staged-file-generation", {
      acceptedManifestFileCount: 27,
      plannedBatchCount: 7,
      manifestSerializedBytes: 12000,
      stageContextSerializedBytes: 2400,
      completedDependencyContextBytes: 800,
      outputTokenLimit: 16000,
      currentBatchIndex: 4,
      files: ["frontend/src/App.jsx"],
      providerCallCount: 3,
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
    const refusal = events.find((entry) => entry.event === "budget-refused");
    assert.ok(refusal);
    assert.equal(refusal.generationId, "staged-race");
    assert.equal(refusal.phase, "staged-file-generation");
    assert.equal(refusal.remainingBudgetMs, 14999);
    assert.equal(refusal.remainingReservedStagedAttempts, 1);
    assert.equal(refusal.requiredNominalReservationMs, 15000);
    assert.equal(refusal.acceptedManifestFileCount, 27);
    assert.equal(refusal.plannedBatchCount, 7);
    assert.equal(refusal.manifestSerializedBytes, 12000);
    assert.equal(refusal.stageContextSerializedBytes, 2400);
    assert.equal(refusal.completedDependencyContextBytes, 800);
    assert.equal(refusal.outputTokenLimit, 16000);
    assert.equal(refusal.currentBatchIndex, 4);
    assert.deepEqual(refusal.files, ["frontend/src/App.jsx"]);
    assert.equal(refusal.reason, "enforcement-reservation-insufficient");
    assert.equal(refusal.decision, "refused");
    assert.equal(refusal.outcome, "budget-exhausted");
  } finally {
    Date.now = previousNow;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("minimal responsive one-page manifests satisfy the canonical staged contract", () => {
  const responsive = { ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] } };
  const checked = validateGenerationManifest(manifest(), responsive, getStagedGenerationLimits());
  assert.equal(checked.valid, true);
  assert.equal(checked.orderedFiles.length, 10);
});

test("an incomplete two-file manifest receives one bounded correction before file generation", async () => {
  await withProvider(async () => {
    const responsive = { ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] } };
    const incomplete = { ...manifest(), files: manifest().files.slice(0, 2) };
    let calls = 0;
    let correctionPrompt = "";
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      const userContent = body.messages.filter((message) => message.role === "user").at(-1).content;
      const userText = Array.isArray(userContent) ? userContent.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(userContent || "");
      if (system.includes("Stage A manifest response only") && calls === 1) return successResponse(incomplete);
      if (userText.includes("Correct this Stage A manifest")) {
        correctionPrompt = userText;
        return successResponse(manifest());
      }
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(responsive, { generationId: "minimal-manifest-correction" });
    assert.equal(result.generatedFiles.length, 10);
    assert.match(correctionPrompt, /MANIFEST_FILE_COUNT_OUT_OF_RANGE/);
    assert.match(correctionPrompt, /frontend\/src\/main\.jsx/);
    assert.equal(calls, 5); // manifest + correction + three file batches
  });
});

test("manifest correction stops before its request when the shared budget is insufficient", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    const start = originalNow();
    const deadlineAt = start + 270000;
    let now = start;
    let calls = 0;
    Date.now = () => now;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) {
          now = deadlineAt - 60000;
          return successResponse({ ...manifest(), files: manifest().files.slice(0, 2) });
        }
        throw new Error("unexpected provider request");
      };
      await assert.rejects(generateProject({ ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] } }, { generationId: "manifest-correction-budget", deadlineAt }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
      assert.equal(calls, 1);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("requirements admission preserves the downstream reserve before Stage A", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    const start = originalNow();
    const deadlineAt = start + 75000;
    let calls = 0;
    Date.now = () => start;
    try {
      global.fetch = async () => {
        calls += 1;
        return successResponse(manifest());
      };
      await assert.rejects(generateProject({ ...visualContext(), requirements: { pages: ["Home"], devices: ["Desktop", "Tablet", "Mobile"] } }, { generationId: "manifest-downstream-reserve", deadlineAt }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.phase === "requirements-admission");
      assert.equal(calls, 0);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("a corrected manifest proceeds with sufficient remaining budget without pre-reserving recursive recovery", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    const start = originalNow();
    const deadlineAt = start + 270000;
    let now = start;
    let calls = 0;
    Date.now = () => now;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system")?.content || "";
        if (calls === 1) return limitedResponse();
        if (system.includes("Stage A manifest response only")) {
          if (calls === 2) return successResponse({ ...manifest(), files: manifest().files.slice(0, 2) });
          now = deadlineAt - 232000;
          return successResponse(manifest());
        }
        const requested = requestedFilesFromBody(body);
        const response = successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
        if (calls === 4) now = deadlineAt - 200000;
        return response;
      };
      const result = await generateProject(context(), { generationId: "post-correction-budget", deadlineAt });
      assert.equal(result.generatedFiles.length, 10);
      assert.equal(calls, 6);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("small valid projects make exactly one whole-project provider request", async () => {
  await withProvider(async () => {
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return successResponse({ ...manifest(), files: Object.entries(sourceByPath).map(([path, content]) => ({
        path, language: files.find((file) => file.path === path).language, content,
      })) });
    };
    const result = await generateProject(context(), { generationId: "small-single-provider-call" });
    assert.equal(calls, 1);
    assert.equal(result.generatedFiles.length, 10);
  });
});

test("a retry is refused when the remaining budget cannot preserve its reserve", async () => {
  await withProvider(async () => {
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return { ok: false, status: 429, headers: { get: () => "0" }, json: async () => ({ error: { type: "rate_limit" } }) };
    };
    await assert.rejects(requestProviderProject({ model: "gpt-4.1-mini", messages: [] }, "test-only", {
      generationId: "retry-budget-guard", phase: "initial-generation", deadlineAt: Date.now() + 1500, minimumRemainingMs: 1000,
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
    assert.equal(calls, 1);
  });
});

test("staged routing refuses to start when the shared deadline cannot cover its minimum workflow", async () => {
  await withProvider(async () => {
    let calls = 0;
    global.fetch = async () => { calls += 1; return successResponse(manifest()); };
    await assert.rejects(generateProject({ ...context(), requirements: { pages: ["Home", "About", "Services"] } }, {
      generationId: "staged-budget-guard", deadlineAt: Date.now() + 1000,
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED" && error.phase === "requirements-admission");
    assert.equal(calls, 0);
  });
});

test("small projects recover from a truncated full response through a staged manifest and bounded file batches", async () => {
  await withProvider(async () => {
    let calls = 0;
    const stages = [];
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) { stages.push("initial"); return limitedResponse(); }
      if (system.includes("Stage A manifest response only")) { stages.push("manifest"); return successResponse(manifest()); }
      stages.push("files");
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(context(), { generationId: "staged-small" });
    assert.equal(calls, 5); // initial + manifest + three bounded batches
    assert.deepEqual(stages, ["initial", "manifest", "files", "files", "files"]);
    assert.equal(result.generatedFiles.length, 10);
    assert.equal(result.projectName, "Cafe");
    assert.equal(result.layoutIslands, null);
    assert.equal(result.layoutIslandsProvided, false);
    assert.ok(result.generatedFiles.every((file) => Object.keys(file).sort().join(",") === "content,language,path"));
    const canonical = validateGeneratedProject({ schemaVersion: 1, project: manifest().project, files: result.generatedFiles });
    assert.equal(canonical.valid, true);
  });
});

test("initial legacy staged validation rejects an ambiguous multi-page composition", async () => {
  await withProvider(async () => {
    const stagedManifest = multiPageManifest(3);
    let calls = 0;
    const pageSource = (path) => {
      const pageName = path.match(/Page(\d+)/)?.[1] || "1";
      return `export default function Page${pageName}(){ return <main><h1>Page ${pageName}</h1></main>; }`;
    };

    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const text = body.messages.flatMap((message) => {
        if (typeof message.content === "string") return [message.content];
        return Array.isArray(message.content)
          ? message.content.filter((part) => part.type === "text").map((part) => part.text)
          : [];
      }).join("\n");

      if (text.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      if (text.includes("Make only the smallest changes needed")) {
        const allowedMatch = text.match(/update only these paths: (\[[\s\S]*?\])\./);
        const allowedPaths = allowedMatch ? JSON.parse(allowedMatch[1]) : ["frontend/src/App.jsx"];
        return successResponse({ files: allowedPaths.slice(0, 1).map((path) => ({
          path,
          content: `${sourceByPath[path] || pageSource(path)}\n// targeted repair fixture`,
        })) });
      }

      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: sourceByPath[path] || pageSource(path),
      })) });
    };

    await assert.rejects(
      generateProject({
        ...context(),
        requirements: { pages: ["Page 1", "Page 2", "Page 3"], devices: ["Desktop"] },
      }, { generationId: "legacy-initial-page-evidence" }),
      (error) => error.code === "QUALITY_REPAIR_FAILED"
        && error.issueCodes.includes("REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"),
    );
    assert.ok(calls >= 5, "Stage A, all Stage B batches, and the bounded repair should be exercised");
  });
});

test("whole-project fallback retains strict initial multi-page evidence", async () => {
  await withProvider(async () => {
    const stagedManifest = multiPageManifest(2);
    let calls = 0;
    const pageSource = (path) => {
      const pageName = path.match(/Page(\d+)/)?.[1] || "1";
      return `export default function Page${pageName}(){ return <main><h1>Page ${pageName}</h1></main>; }`;
    };

    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const text = body.messages.flatMap((message) => {
        if (typeof message.content === "string") return [message.content];
        return Array.isArray(message.content)
          ? message.content.filter((part) => part.type === "text").map((part) => part.text)
          : [];
      }).join("\n");

      if (calls === 1) return limitedResponse();
      if (text.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      if (text.includes("Make only the smallest changes needed")) {
        return successResponse({ files: [{
          path: "frontend/src/main.jsx",
          content: `${sourceByPath["frontend/src/main.jsx"]}\n// targeted repair fixture`,
        }] });
      }

      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: sourceByPath[path] || pageSource(path),
      })) });
    };

    await assert.rejects(
      generateProject({
        ...context(),
        requirements: { pages: ["Page 1", "Page 2"], devices: ["Desktop"] },
      }, { generationId: "whole-fallback-page-evidence" }),
      (error) => error.code === "QUALITY_REPAIR_FAILED"
        && error.issueCodes.includes("REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"),
    );
    assert.ok(calls >= 5, "whole-project output, staged fallback, batches, and repair should be exercised");
  });
});

test("an initially valid JSON response missing required files recovers through staged generation", async () => {
  await withProvider(async () => {
    let calls = 0;
    const incomplete = {
      schemaVersion: 1,
      project: manifest().project,
      files: Object.entries(sourceByPath)
        .filter(([path]) => !["backend/package.json", ".gitignore", ".env.example"].includes(path))
        .map(([path, content]) => ({ path, language: files.find((file) => file.path === path).language, content })),
    };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return successResponse(incomplete);
      if (system.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(context(), { generationId: "missing-required-recovery" });
    assert.equal(calls, 5);
    assert.equal(result.generatedFiles.length, 10);
    assert.equal(validateGeneratedProject({ schemaVersion: 1, project: manifest().project, files: result.generatedFiles }).valid, true);
  });
});

test("whole-project fallback preserves the Plan v2 lifecycle and recomputes split handoffs", async () => {
  await withProvider(async () => {
    const generationContext = {
      ...context(),
       project: { prompt: "Build a two-page cafe website with user authentication." },
      requirements: {
        pages: ["Home", "About"],
        features: ["Home booking", "About information"],
        devices: ["Desktop"],
        targetAudience: "Local customers",
      },
      preservedContextMarker: "fallback-context-preserved",
      assetManifest: [
        { assetId: "home-asset", purpose: "content-image", trustedReference: "https://example.com/home.png" },
        { assetId: "about-asset", purpose: "content-image", trustedReference: "https://example.com/about.png" },
      ],
    };
    generationContext.generationPlan = buildGenerationPlan({
      project: generationContext.project,
      requirements: generationContext.requirements,
    });
    generationContext.generationPlan.features[0].name = "Contact form";
    generationContext.generationPlan.features[0].ownerPageIds = ["page-home"];
    generationContext.generationPlan.features[0].ownershipStatus = "deterministic-default";
    generationContext.generationPlan.features[0].trigger.status = "inferred-from-supported-feature";
    generationContext.generationPlan.features[0].expectedOutcome.status = "inferred-from-supported-feature";
    generationContext.generationPlan.features[0].uiStates.status = "inferred-from-supported-feature";
    generationContext.generationPlan.features[1].name = "Search";
    generationContext.generationPlan.features[1].ownerPageIds = ["page-about"];
    generationContext.generationPlan.features[1].ownershipStatus = "deterministic-default";
    generationContext.generationPlan.features[1].trigger.status = "inferred-from-supported-feature";
    generationContext.generationPlan.features[1].expectedOutcome.status = "inferred-from-supported-feature";
    generationContext.generationPlan.features[1].uiStates.status = "inferred-from-supported-feature";

    const stageManifest = manifest();
    stageManifest.packageConfiguration.frontendDependencies["react-router-dom"] = "^7.0.0";
    stageManifest.visualSpecification = {
      ...stageManifest.visualSpecification,
      pages: stageManifest.visualSpecification.pages.filter((page) => ["Home", "About"].includes(page.page)),
      media: [
        { page: "Home", sectionId: "hero", needed: true, purpose: "Home lead image", subject: "Home asset", placement: "Hero", aspectRatio: "4:3", assetId: "home-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
        { page: "About", sectionId: "hero", needed: true, purpose: "About lead image", subject: "About asset", placement: "Hero", aspectRatio: "4:3", assetId: "about-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
      ],
    };
    stageManifest.files = [
      ...stageManifest.files.map((file) => file.path === "frontend/src/App.jsx"
        ? { ...file, dependencies: ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"] }
        : file),
      { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Home page", dependencies: [], assetIds: ["home-asset"] },
      { path: "frontend/src/pages/About.jsx", language: "jsx", purpose: "About page", dependencies: [], assetIds: ["about-asset"] },
      { path: "frontend/src/style.css", language: "css", purpose: "Shared navigation styles", dependencies: [], assetIds: [] },
      { path: "frontend/src/utils/content.js", language: "javascript", purpose: "Shared static content helper", dependencies: [], assetIds: [] },
    ];
    stageManifest.pageOwnership = [
      { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "About"] },
      { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
      { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
      { path: "frontend/src/style.css", role: "shared", pages: ["Home", "About"] },
    ];
    const generatedContent = {
      ...sourceByPath,
      "frontend/package.json": JSON.stringify({
        name: "cafe",
        version: "1.0.0",
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "react-router-dom": "^7.0.0" },
      }),
      "frontend/src/App.jsx": 'import "./style.css"; import Home from "./pages/Home.jsx"; import About from "./pages/About.jsx"; export default function App() { return <><nav><a href="#home">Home</a><a href="#about">About</a></nav><Home /><About /></>; }',
      "frontend/src/pages/Home.jsx": 'export default function Home() { return <main><h1>Home</h1></main>; }',
      "frontend/src/pages/About.jsx": 'export default function About() { const [query, setQuery] = useState(""); const results = items.filter((item) => item.name.includes(query)); return <main><h1>About</h1><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /><p>{results.length} results</p></main>; }',
      "frontend/src/style.css": "nav { display: flex; gap: 1rem; }",
      "frontend/src/utils/content.js": 'export const siteLabel = "Cafe";',
      "backend/src/app.js": 'const express = require("express"); const app = express(); app.post("/api/auth/login", (req, res) => res.json({ ok: true })); module.exports = app;',
    };
    let calls = 0;
    let splitTriggered = false;
    const stageBObservations = [];
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) {
        assert.deepEqual(providerProjectContextFromBody(body).generationPlan, generationContext.generationPlan);
        return limitedResponse();
      }
      if (system.includes("Stage A manifest response only")) {
        assert.deepEqual(providerProjectContextFromBody(body).generationPlan, generationContext.generationPlan);
        assert.match(system, /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
        assert.doesNotMatch(system, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
        return successResponse(stageManifest);
      }

      const providerContext = providerProjectContextFromBody(body);
      const stageContext = stagedProjectContextFromBody(body);
      assert.doesNotMatch(system, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
      const requested = requestedFilesFromBody(body);
      assert.equal(Object.prototype.hasOwnProperty.call(providerContext, "generationPlan"), false);
      assert.equal(providerContext.preservedContextMarker, generationContext.preservedContextMarker);
      assert.ok(stageContext.functionalHandoff);
      stageBObservations.push({ requested, stageContext });
      if (!splitTriggered && requested.some((file) => file.path === "frontend/src/pages/Home.jsx") && requested.length > 1) {
        splitTriggered = true;
        return limitedResponse();
      }
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: generatedContent[path] })) });
    };

    const result = await generateProject(generationContext, {
      generationId: "plan-v2-fallback-lifecycle",
      deadlineAt: Date.now() + 270000,
    });
    assert.equal(result.generatedFiles.length, stageManifest.files.length);
    assert.equal(splitTriggered, true);
    const broadHomeRequest = stageBObservations.find((observation) => observation.requested.some((file) => file.path === "frontend/src/pages/Home.jsx") && observation.requested.length > 1);
    const recoveredHomeRequest = stageBObservations.find((observation) => observation.requested.length === 1 && observation.requested[0].path === "frontend/src/pages/Home.jsx");
    assert.ok(broadHomeRequest, "the initial Home batch was observed before splitting");
    assert.ok(recoveredHomeRequest, "the split Home recovery request was observed");
    assert.deepEqual(recoveredHomeRequest.stageContext.functionalHandoff.scope.requestedFiles, ["frontend/src/pages/Home.jsx"]);
    assert.deepEqual(recoveredHomeRequest.stageContext.functionalHandoff.pages.map((page) => page.id), ["page-home"]);
    assert.deepEqual(recoveredHomeRequest.stageContext.functionalHandoff.features.map((feature) => feature.id), ["feature-home-booking"]);
    assert.deepEqual(recoveredHomeRequest.stageContext.designHandoff.pages.map((page) => page.page), ["Home"]);
    assert.deepEqual(recoveredHomeRequest.stageContext.designHandoff.media.map((slot) => slot.assetId), ["home-asset"]);
    assert.equal(recoveredHomeRequest.stageContext.functionalHandoff.pages.some((page) => page.name === "About"), false);
    assert.equal(recoveredHomeRequest.stageContext.designHandoff.pages.some((page) => page.page === "About"), false);
  });
});

test("staged recovery still fails when a required file is omitted", async () => {
  await withProvider(async () => {
    let calls = 0;
    const incomplete = { schemaVersion: 1, project: manifest().project, files: Object.entries(sourceByPath)
      .filter(([path]) => path !== "backend/package.json")
      .map(([path, content]) => ({ path, language: files.find((file) => file.path === path).language, content })) };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return successResponse(incomplete);
      if (system.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested
        .filter(({ path }) => path !== "backend/package.json")
        .map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    await assert.rejects(generateProject(context(), { generationId: "missing-required-staged-failure" }), (error) =>
      ["STAGED_FILE_INVALID", "STAGED_FILE_MISSING"].includes(error.code));
    assert.equal(calls, 3);
  });
});

test("unrelated validation errors do not trigger staged recovery", async () => {
  await withProvider(async () => {
    let calls = 0;
    const invalid = manifest();
    invalid.project.stack = ["React"];
    invalid.files = invalid.files.filter((file) => file.path !== "backend/package.json");
    global.fetch = async () => { calls += 1; return successResponse(invalid); };
    await assert.rejects(generateProject(context(), { generationId: "unrelated-validation" }), (error) => error.code === "INVALID_GENERATED_PROJECT");
    assert.equal(calls, 1);
  });
});

test("inspiration-enabled missing-file recovery completes before advisory review", async () => {
  await withProvider(async () => {
    let calls = 0;
    const incomplete = {
      schemaVersion: 1,
      project: manifest().project,
      files: Object.entries(sourceByPath)
        .filter(([path]) => path !== "backend/package.json")
        .map(([path, content]) => ({ path, language: files.find((file) => file.path === path).language, content })),
    };
    const stagedManifest = { ...manifest(), designProfiles: [validDesignProfile()] };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return successResponse(incomplete);
      if (system.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      if (system.includes("visual design fidelity reviewer")) return successResponse({ substantialMismatch: false, score: 90, issues: [] });
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(visualContext(), { generationId: "inspiration-missing-required" });
    assert.equal(result.generatedFiles.length, 10);
    assert.equal(calls, 6);
  });
});

test("staged generation preserves an explicitly empty versioned layout-islands manifest", async () => {
  await withProvider(async () => {
    let calls = 0;
    const explicitEmptyManifest = { ...manifest(), layoutIslands: { version: 1, islands: [] } };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return limitedResponse();
      if (system.includes("Stage A manifest response only")) return successResponse(explicitEmptyManifest);
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };

    const result = await generateProject(context(), { generationId: "staged-explicit-empty-layout" });
    assert.deepEqual(result.layoutIslands, { version: 1, islands: [] });
    assert.equal(result.layoutIslandsProvided, true);
    assert.equal(validateLayoutIslands(result.layoutIslands).valid, true);
    assert.equal(result.generatedFiles.length, 10);
  });
});

test("staged generation validates declared identities against generated source before returning", async () => {
  await withProvider(async () => {
    let calls = 0;
    const identityManifest = {
      ...manifest(),
      layoutIslands: {
        version: 1,
        islands: [{
          containerId: "hero-section",
          sourceFile: "frontend/src/App.jsx",
          classification: "static-content",
          elements: [{ id: "hero-copy", tag: "p" }],
        }],
      },
    };
    const identitySources = {
      ...sourceByPath,
      "frontend/src/App.jsx": 'export default function App() { return <main data-devpilot-container="hero-section"><p data-devpilot-element="hero-copy">Welcome.</p></main>; }',
    };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return limitedResponse();
      if (system.includes("Stage A manifest response only")) return successResponse(identityManifest);
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: identitySources[path] })) });
    };
    const result = await generateProject(context(), { generationId: "staged-valid-layout-identities" });
    assert.deepEqual(result.layoutIslands, identityManifest.layoutIslands);
    assert.equal(result.layoutIslandsProvided, true);
  });
});

test("initial staged generation synthesizes README.md without requesting provider work", async () => {
  await withProvider(async () => {
    let calls = 0;
    const requestedPaths = [];
    const stagedManifest = manifest();
    stagedManifest.files = stagedManifest.files.filter((file) => file.path !== "README.md");
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return limitedResponse();
      if (system.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      const requested = requestedFilesFromBody(body);
      requestedPaths.push(...requested.map((file) => file.path));
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(context(), { generationId: "staged-readme-fallback" });
    const readme = result.generatedFiles.find((file) => file.path === "README.md");
    assert.ok(readme);
    assert.equal(readme.language, "markdown");
    assert.match(readme.content, /# Cafe/);
    assert.match(readme.content, /A small cafe website/);
    assert.match(readme.content, /frontend\/src\/App\.jsx/);
    assert.equal(requestedPaths.includes("README.md"), false);
    assert.equal(requestedPaths.length, manifest().files.length - 1);
    assert.equal(calls, 5);
  });
});

test("staged README recovery does not waive any other required manifest file", async () => {
  await withProvider(async () => {
    let calls = 0;
    const stagedManifest = manifest();
    stagedManifest.files = stagedManifest.files.filter((file) => file.path !== "README.md" && file.path !== "backend/src/app.js");
    global.fetch = async (_url, options) => {
      calls += 1;
      if (calls === 1) return limitedResponse();
      return successResponse(stagedManifest);
    };
    await assert.rejects(generateProject(context(), { generationId: "staged-readme-other-required" }),
      (error) => error.code === "GENERATION_MANIFEST_INVALID");
    assert.equal(calls, 3);
  });
});

test("staged manifest canonicalizes README casing before final project assembly", () => {
  const stagedManifest = manifest();
  stagedManifest.files.find((file) => file.path === "README.md").path = "readme.md";
  const normalized = normalizeStagedManifest(stagedManifest, context());
  assert.ok(normalized.files.some((file) => file.path === "README.md"));
  assert.equal(normalized.files.some((file) => file.path === "readme.md"), false);
  assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
});

test("staged generation succeeds with a selected image and uses its trusted URL", async () => {
  await withProvider(async () => {
    const trustedReference = "https://res.cloudinary.com/demo/image/upload/v1/cafe.jpg";
    const assetContext = {
      ...context(),
      assetManifest: [{ assetId: "asset-123", filename: "cafe.jpg", trustedReference, purpose: "content-image", content: "image-input" }],
      visualReferences: [{ assetId: "asset-123", role: "content-asset", label: "cafe.jpg", purpose: "content-image", url: "data:image/png;base64,dGVzdA==" }],
    };
    const assetManifest = manifest();
    assetManifest.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["asset-123"];
    assetManifest.visualSpecification.pages = [assetManifest.visualSpecification.pages[0]];
    assetManifest.visualSpecification.media = [{
      page: "Home",
      sectionId: "hero",
      needed: true,
      purpose: "Establish the cafe's visual identity",
      subject: "The supplied cafe image",
      placement: "Hero media column",
      aspectRatio: "4:3",
      assetId: "asset-123",
      assetPurpose: "content-image",
      worksWithoutPhotography: false,
    }];
    assetManifest.pageOwnership = [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }];
    let calls = 0;
    let fileCallIncludedTrustedReference = false;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      if (calls === 1) return limitedResponse();
      const system = body.messages.find((message) => message.role === "system").content;
      if (system.includes("Stage A manifest response only")) return successResponse(assetManifest);
      const requested = requestedFilesFromBody(body);
      fileCallIncludedTrustedReference ||= JSON.stringify(body.messages).includes(trustedReference);
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: path === "frontend/src/App.jsx"
          ? `<main><img src="${trustedReference}" alt="Cafe" /><h1>Cafe</h1></main>`
          : sourceByPath[path],
      })) });
    };
    const result = await generateProject(assetContext, { generationId: "staged-with-image" });
    assert.equal(result.generatedFiles.length, 10);
    assert.equal(fileCallIncludedTrustedReference, true);
    assert.doesNotThrow(() => require("../src/services/projectGenerationService").validateSelectedAssetUsage(assetContext, result.generatedFiles));
  });
});

test("asset propagation diagnostics distinguish assignment, batch delivery, and recognized usage", () => {
  const trustedReference = "https://res.cloudinary.com/demo/image/upload/v1/hero.jpg";
  const diagnostics = buildContentAssetUsageDiagnostics({
    assetManifest: [{
      assetId: "asset-123",
      filename: "hero.jpg",
      trustedReference,
      purpose: "content-image",
      content: "image-input",
    }],
  }, [{
    path: "frontend/src/App.jsx",
    content: `<main><img src="${trustedReference}" alt="Hero" /></main>`,
  }], {
    manifestFiles: [{ path: "frontend/src/App.jsx", assetIds: ["asset-123"] }],
    batchHandoffs: [{ batchIndex: 2, requestedFiles: ["frontend/src/App.jsx"], assignedAssetIds: ["asset-123"], attachedAssetIds: ["asset-123"] }],
  });

  assert.deepEqual(diagnostics, [{
    assetId: "asset-123",
    filename: "hero.jpg",
    manifestAssigned: true,
    assignedFiles: ["frontend/src/App.jsx"],
    assignedBatches: [2],
    attachedBatches: [2],
    imageInputAttached: true,
    sourceRecognized: true,
    result: "recognized",
  }]);
  assert.equal(JSON.stringify(diagnostics).includes(trustedReference), false);
  assert.equal(JSON.stringify(diagnostics).includes("<img"), false);
});

test("staged trusted asset recognition respects page and shared ownership scopes", () => {
  const reference = "https://res.cloudinary.com/demo/image/upload/v1/home.jpg";
  const context = {
    assetManifest: [{ assetId: "asset-home", filename: "home.jpg", trustedReference: reference, purpose: "content-image", content: "image-input" }],
  };
  const pageOwnership = [
    { path: "frontend/src/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/Portfolio.jsx", role: "page", pages: ["Portfolio"] },
  ];
  const manifestFiles = [
    { path: "frontend/src/Home.jsx", dependencies: [], assetIds: ["asset-home"] },
    { path: "frontend/src/Portfolio.jsx", dependencies: [], assetIds: [] },
  ];
  const ownership = { ownershipRequired: true, manifestFiles, pageOwnership };

  assert.doesNotThrow(() => validateSelectedAssetUsage(context, [
    { path: "frontend/src/Home.jsx", content: `<img src="${reference}" alt="Home" />` },
    { path: "frontend/src/Portfolio.jsx", content: "export default () => <main />;" },
  ], ownership));
  assert.throws(() => validateSelectedAssetUsage(context, [
    { path: "frontend/src/Home.jsx", content: "export default () => <main />;" },
    { path: "frontend/src/Portfolio.jsx", content: `<img src="${reference}" alt="Portfolio" />` },
  ], ownership), (error) => error.code === "ASSET_NOT_USED");

  assert.doesNotThrow(() => validateSelectedAssetUsage(context, [
    { path: "frontend/src/Home.jsx", content: "import Hero from './Hero.jsx'; export default () => <Hero />;" },
    { path: "frontend/src/Hero.jsx", content: `export default () => <img src="${reference}" alt="Home" />;` },
  ], {
    ownershipRequired: true,
    ownershipManifestFiles: [
      { path: "frontend/src/Home.jsx", dependencies: ["frontend/src/Hero.jsx"], assetIds: ["asset-home"] },
      { path: "frontend/src/Hero.jsx", dependencies: [], assetIds: [] },
    ],
    pageOwnership: [{ path: "frontend/src/Home.jsx", role: "page", pages: ["Home"] }],
    mediaAssignments: [{ assetId: "asset-home", page: "Home", sectionId: "hero" }],
  }));

  const sharedReference = "https://res.cloudinary.com/demo/image/upload/v1/shared.jpg";
  assert.doesNotThrow(() => validateSelectedAssetUsage({
    assetManifest: [{ assetId: "asset-shared", filename: "shared.jpg", trustedReference: sharedReference, purpose: "logo", content: "image-input" }],
  }, [
    { path: "frontend/src/Shared.jsx", content: "export default () => <div />;" },
    { path: "frontend/src/Home.jsx", content: `<img src="${sharedReference}" alt="Shared" />` },
  ], {
    ownershipRequired: true,
    manifestFiles: [
      { path: "frontend/src/Shared.jsx", dependencies: [], assetIds: ["asset-shared"] },
      { path: "frontend/src/Home.jsx", dependencies: ["frontend/src/Shared.jsx"], assetIds: [] },
    ],
    pageOwnership: [
      { path: "frontend/src/Shared.jsx", role: "shared", pages: ["Home", "Portfolio"] },
      { path: "frontend/src/Home.jsx", role: "page", pages: ["Home"] },
    ],
    mediaAssignments: [{ assetId: "asset-shared", page: "Home", sectionId: "hero" }],
  }));

  assert.throws(() => validateSelectedAssetUsage({
    assetManifest: [{ assetId: "asset-shared", filename: "shared.jpg", trustedReference: sharedReference, purpose: "logo", content: "image-input" }],
  }, [
    { path: "frontend/src/Shared.jsx", content: "export default () => <div />;" },
    { path: "frontend/src/Home.jsx", content: "export default () => <main />;" },
    { path: "frontend/src/Contact.jsx", content: `<img src="${sharedReference}" alt="Wrong page" />` },
  ], {
    ownershipRequired: true,
    ownershipManifestFiles: [
      { path: "frontend/src/Shared.jsx", dependencies: ["frontend/src/Home.jsx", "frontend/src/Contact.jsx"], assetIds: ["asset-shared"] },
      { path: "frontend/src/Home.jsx", dependencies: [], assetIds: [] },
      { path: "frontend/src/Contact.jsx", dependencies: [], assetIds: [] },
    ],
    pageOwnership: [
      { path: "frontend/src/Shared.jsx", role: "shared", pages: ["Home", "Portfolio"] },
      { path: "frontend/src/Home.jsx", role: "page", pages: ["Home"] },
      { path: "frontend/src/Contact.jsx", role: "page", pages: ["Contact"] },
    ],
    mediaAssignments: [{ assetId: "asset-shared", page: "Home", sectionId: "hero" }],
  }), (error) => error.code === "ASSET_NOT_USED");

  assert.throws(() => validateSelectedAssetUsage(context, [
    { path: "frontend/src/Home.jsx", content: `<img src="${reference}" alt="Home" />` },
  ], { ownershipRequired: true, manifestFiles }), (error) => error.code === "ASSET_OWNERSHIP_UNRESOLVED");
});

test("asset propagation diagnostics expose an assigned-but-undelivered asset without changing validation", () => {
  const trustedReference = "https://res.cloudinary.com/demo/image/upload/v1/contact.jpg";
  const diagnostics = buildContentAssetUsageDiagnostics({
    assetManifest: [{
      assetId: "asset-contact",
      filename: "contact.jpg",
      trustedReference,
      purpose: "content-image",
      content: "image-input",
    }],
  }, [{ path: "frontend/src/Contact.jsx", content: "export default function Contact(){ return <section />; }" }], {
    manifestFiles: [{ path: "frontend/src/Contact.jsx", assetIds: ["asset-contact"] }],
    batchHandoffs: [{ batchIndex: 1, requestedFiles: ["frontend/src/Contact.jsx"], assignedAssetIds: ["asset-contact"], attachedAssetIds: [] }],
  });

  assert.equal(diagnostics[0].manifestAssigned, true);
  assert.deepEqual(diagnostics[0].assignedFiles, ["frontend/src/Contact.jsx"]);
  assert.deepEqual(diagnostics[0].assignedBatches, [1]);
  assert.deepEqual(diagnostics[0].attachedBatches, []);
  assert.equal(diagnostics[0].imageInputAttached, false);
  assert.equal(diagnostics[0].sourceRecognized, false);
  assert.equal(diagnostics[0].result, "not-recognized");
});

test("asset propagation diagnostics report every missing selected content asset and multiple batch assignments", () => {
  const diagnostics = buildContentAssetUsageDiagnostics({
    assetManifest: [
      { assetId: "asset-one", filename: "one.jpg", trustedReference: "https://res.cloudinary.com/demo/one.jpg", purpose: "content-image", content: "image-input" },
      { assetId: "asset-two", filename: "two.jpg", trustedReference: "https://res.cloudinary.com/demo/two.jpg", purpose: "portfolio-gallery", content: "image-input" },
    ],
  }, [
    { path: "frontend/src/Home.jsx", content: "export default function Home(){ return <main />; }" },
    { path: "frontend/src/Gallery.jsx", content: "export default function Gallery(){ return <section />; }" },
  ], {
    manifestFiles: [
      { path: "frontend/src/Home.jsx", assetIds: ["asset-one", "asset-two"] },
      { path: "frontend/src/Gallery.jsx", assetIds: ["asset-two"] },
    ],
    batchHandoffs: [
      { batchIndex: 1, requestedFiles: ["frontend/src/Home.jsx"], assignedAssetIds: ["asset-one", "asset-two"], attachedAssetIds: ["asset-one", "asset-two"] },
      { batchIndex: 2, requestedFiles: ["frontend/src/Gallery.jsx"], assignedAssetIds: ["asset-two"], attachedAssetIds: ["asset-two"] },
    ],
  });

  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics.every((item) => item.result === "not-recognized"), true);
  assert.deepEqual(diagnostics[1].assignedFiles, ["frontend/src/Home.jsx", "frontend/src/Gallery.jsx"]);
  assert.deepEqual(diagnostics[1].assignedBatches, [1, 2]);
  assert.deepEqual(diagnostics[1].attachedBatches, [1, 2]);
  assert.equal(diagnostics[0].sourceRecognized, false);
  assert.equal(diagnostics[1].sourceRecognized, false);
});

test("staged assembly rejects the exact three-string file-entry shape before canonical validation", async () => {
  await withProvider(async () => {
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      if (calls === 1) return limitedResponse();
      if (body.messages.find((message) => message.role === "system").content.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }, index) => index < 3
        ? sourceByPath[path]
        : { path, language, content: sourceByPath[path] }) });
    };
    await assert.rejects(generateProject(context(), { generationId: "staged-three-string-files" }), (error) =>
      error.code === "STAGED_FILE_INVALID" && error.stage === "staged-file-validation");
    assert.equal(calls, 3);
  });
});

test("a complete response with three non-object files is recovered through manifest-based staging", async () => {
  await withProvider(async () => {
    const initial = {
      schemaVersion: 1,
      project: manifest().project,
      files: files.map((file, index) => index < 3
        ? sourceByPath[file.path]
        : { path: file.path, language: file.language, content: sourceByPath[file.path] }),
    };
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      if (calls === 1) return successResponse(initial);
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (system.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(context(), { generationId: "malformed-initial-files" });
    assert.equal(calls, 5);
    assert.equal(result.generatedFiles.length, 10);
    assert.equal(validateGeneratedProject({ schemaVersion: 1, project: manifest().project, files: result.generatedFiles }).valid, true);
  });
});

test("canonical assembly normalizes valid staged entries and refuses malformed values", () => {
  const normalized = normalizeStagedFileEntries([
    { path: "frontend/src/App.jsx", language: "JSX", content: "export default function App() {}" },
  ], "assembly-normalize-test");
  assert.deepEqual(normalized, [{ path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}" }]);
  assert.throws(() => normalizeStagedFileEntries(["first", "second", "third"], "assembly-malformed-test"), (error) =>
    error.code === "STAGED_FILE_INVALID" && error.stage === "staged-assembly-validation");
});

test("a truncated file batch is split and only a truncated individual file gets one targeted recovery", async () => {
  await withProvider(async () => {
    let calls = 0;
    const recoveredPaths = [];
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return limitedResponse();
      if (system.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      const userText = body.messages.find((message) => message.role === "user").content.filter((part) => part.type === "text").at(-1).text;
      if (requested.length > 1 && recoveredPaths.length === 0) return limitedResponse();
      if (requested.length === 1 && requested[0].path === "frontend/src/App.jsx" && !userText.includes("Targeted recovery")) return limitedResponse();
      if (userText.includes("Targeted recovery")) recoveredPaths.push(requested[0].path);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(context(), { generationId: "staged-targeted-recovery" });
    assert.ok(result.generatedFiles.some((file) => file.path === "frontend/src/App.jsx"));
    assert.deepEqual(recoveredPaths, ["frontend/src/App.jsx"]);
    assert.equal(calls, 10);
  });
});

test("assembled staged output runs through the existing quality repair pipeline", async () => {
  await withProvider(async () => {
    const stagedManifest = manifest();
    stagedManifest.files.push({ path: "frontend/src/style.css", language: "css", purpose: "Page styling", dependencies: [], assetIds: [] });
    const unstyledSources = { ...sourceByPath, "frontend/src/App.jsx": 'export default function App() { return <><nav><a href="/">Home</a></nav><main><h1>Cafe</h1></main></>; }' };
    let calls = 0;
    let sawRepair = false;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system").content;
      if (calls === 1) return limitedResponse();
      if (system.includes("Stage A manifest response only")) return successResponse(stagedManifest);
      const lastUser = body.messages.at(-1);
      if (typeof lastUser.content === "string" && lastUser.content.includes("smallest changes")) {
        sawRepair = true;
        return successResponse({ files: repairedQualityProject().files
          .filter((file) => ["frontend/src/main.jsx", "frontend/src/App.jsx", "frontend/src/style.css"].includes(file.path))
          .map(({ path, content }) => ({ path, content })) });
      }
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: path === "frontend/src/style.css" ? ".unused { color:red; }" : unstyledSources[path] })) });
    };
    const result = await generateProject(context(), { generationId: "staged-quality-repair" });
    assert.equal(sawRepair, true);
    assert.equal(calls, 6);
    assert.deepEqual(validateFrontendQuality(result.generatedFiles), []);
  });
});

test("quality repair is refused when its provider reserve is unavailable", async () => {
  await withProvider(async () => {
    const originalNow = Date.now;
    const start = originalNow();
    const deadlineAt = start + 270000;
    let now = start;
    let calls = 0;
    Date.now = () => now;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) return successResponse(manifest());
        const requested = requestedFilesFromBody(body);
        if (requested.includes(undefined)) throw new Error("unexpected request");
        if (calls === 4) now = deadlineAt - 20000;
        return successResponse({ files: requested.map(({ path, language }) => ({
          path, language, content: path === "frontend/src/App.jsx"
            ? 'export default function App() { return <><nav><a href="/">Home</a></nav><main><h1>Cafe</h1></main></>; }'
            : sourceByPath[path],
        })) });
      };
      await assert.rejects(generateProject({ ...context(), requirements: { pages: ["Home", "About", "Services"] } }, { generationId: "quality-repair-budget", deadlineAt }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
      assert.equal(calls, 4);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("invalid, unsafe, duplicate, and excessive manifests are rejected before file generation", async () => {
  const limits = getStagedGenerationLimits();
  for (const mutate of [
    (value) => { value.files[0].path = "frontend/../../outside.js"; },
    (value) => { value.files[1].path = value.files[0].path; },
    (value) => { value.files.push({ ...value.files.at(-1), path: "frontend/src/Extra.jsx" }); },
    (value) => { value.files.push({ path: "frontend/src/unknown.bin", language: "javascript", purpose: "Unsupported file", dependencies: [], assetIds: [] }); },
  ]) {
    const value = manifest();
    mutate(value);
    const result = validateGenerationManifest(value, context(), { ...limits, maxFiles: 10 });
    assert.equal(result.valid, false);
  }
  const invalidSchema = validateGenerationManifest({ files: [] }, context(), limits);
  assert.deepEqual(invalidSchema.issues, ["INVALID_MANIFEST_SCHEMA"]);
});

test("manifest diagnostics report exact safe schema findings and response shape only", () => {
  const invalid = manifest();
  invalid.packageConfiguration = { frontend: "private project detail" };
  invalid.files[0].language = "jsx";
  const checked = validateGenerationManifest(invalid, context(), getStagedGenerationLimits());
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("INVALID_PACKAGE_CONFIGURATION"));
  const shape = summarizeManifestShape(invalid);
  assert.equal(shape.rootType, "object");
  assert.equal(shape.fileCount, 10);
  assert.equal(shape.fileEntryTypes.object, 10);
  assert.equal(JSON.stringify(shape).includes("private project detail"), false);
  assert.equal(JSON.stringify(shape).includes("frontend/src/App.jsx"), false);
});

test("manifest design profiles follow the actual fidelity validator schema and trusted configuration", () => {
  const design = visualContext();
  const missing = manifest();
  assert.ok(validateGenerationManifest(missing, design, getStagedGenerationLimits()).issues.includes("INVALID_DESIGN_PROFILES"));

  const complete = manifest();
  complete.designProfiles = [validDesignProfile({ placement: "wrong", instructions: "provider changed this" })];
  const normalized = normalizeStagedManifest(complete, design);
  assert.equal(normalized.designProfiles[0].placement, "hero");
  assert.equal(normalized.designProfiles[0].instructions, "Use the warm palette");
  assert.equal(validateGenerationManifest(normalized, design, getStagedGenerationLimits()).valid, true);

  const incomplete = manifest();
  incomplete.designProfiles = [validDesignProfile({ mood: "" })];
  assert.ok(validateGenerationManifest(normalizeStagedManifest(incomplete, design), design, getStagedGenerationLimits()).issues.includes("INVALID_DESIGN_PROFILES"));
});

test("invalid design profiles expose bounded field diagnostics and actionable correction guidance", () => {
  const design = visualContext();
  const invalid = manifest();
  invalid.designProfiles = [validDesignProfile({ mood: "", palette: "not-an-array" })];
  const checked = validateGenerationManifest(normalizeStagedManifest(invalid, design), design, getStagedGenerationLimits());
  assert.equal(checked.valid, false);
  const diagnostic = checked.diagnostics.find((item) => item.code === "INVALID_DESIGN_PROFILES");
  assert.equal(diagnostic.profileIssueCode, "INCOMPLETE_REFERENCE_PROFILE");
  assert.equal(diagnostic.referenceId, "reference-cafe");
  assert.deepEqual(diagnostic.fields, [{ field: "mood" }, { field: "palette" }]);
  assert.match(diagnostic.reason, /observable profile field/i);

  const repair = makeStagedManifestRepairPayload(
    buildProviderPayload(design, "gpt-4.1-mini"),
    invalid,
    checked.diagnostics,
    getStagedGenerationLimits(),
    design,
  );
  const repairText = repair.messages.at(-1).content;
  assert.match(repairText, /profileIssueCode/);
  assert.match(repairText, /reference-cafe/);
  assert.match(repairText, /mood/);
  assert.match(repairText, /palette/);
  assert.match(repairText, /use not discernible/i);
});

test("a manifest correction that leaves design profiles invalid remains blocking with field diagnostics", async () => {
  await withProvider(async () => {
    const design = visualContext();
    const invalid = manifest();
    invalid.designProfiles = [validDesignProfile({ mood: "" })];
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const latestUser = body.messages.filter((message) => message.role === "user").at(-1);
      const userText = Array.isArray(latestUser?.content)
        ? latestUser.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
        : String(latestUser?.content || "");
      if (userText.includes("Correct this Stage A manifest")) return successResponse(invalid);
      return successResponse(invalid);
    };
    await assert.rejects(
      generateProjectStaged({
        context: design,
        providerPayload: buildProviderPayload(design, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "invalid-design-profile-correction",
        deadlineAt: Date.now() + 270000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("invalid-design-profile-correction", 8),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(design),
      }),
      (error) => {
        assert.equal(error.code, "GENERATION_MANIFEST_INVALID");
        assert.ok(error.validationDiagnostics.some((item) => item.profileIssueCode === "INCOMPLETE_REFERENCE_PROFILE"));
        assert.deepEqual(error.validationDiagnostics.find((item) => item.profileIssueCode === "INCOMPLETE_REFERENCE_PROFILE").fields, ["mood"]);
        return true;
      },
    );
    assert.equal(calls, 2);
  });
});

test("manifest prompt specifies the exact profile schema and saved reference configuration", () => {
  const design = visualContext();
  const providerPayload = {
    model: "gpt-4.1-mini",
    messages: [
      { role: "system", content: "Return only one JSON object matching schemaVersion 1 and this shape: {\"schemaVersion\":1}." },
      { role: "user", content: [{ type: "text", text: "project request" }, { type: "image_url", image_url: { url: design.visualReferences[0].url } }] },
    ],
  };
  const payload = makeStagedManifestPayload(providerPayload, providerPayload.model, getStagedGenerationLimits(), design);
  const system = payload.messages.find((message) => message.role === "system").content;
  const userText = payload.messages.filter((message) => message.role === "user").map((message) => Array.isArray(message.content)
    ? message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
    : message.content).join("\n");
  assert.match(system, /saved configuration supplied as user data/);
  assert.match(system, /non-empty string arrays palette and distinctiveFeatures/);
  assert.match(system, /return exactly one designProfiles object/);
  assert.match(system, /FRONTEND STYLESHEET PLAN/);
  assert.match(system, /DEPENDENCY PREFLIGHT CHECKLIST/);
  assert.match(system, /every files\[\]\.dependencies entry against the complete files\[\]\.path inventory/i);
  assert.match(system, /main\.jsx depends on frontend\/src\/App\.jsx and backend\/src\/server\.js depends on backend\/src\/app\.js/i);
  assert.match(system, /npm package names and import specifiers exclusively in packageConfiguration/i);
  assert.match(system, /resulting graph is acyclic/i);
  assert.match(system, /className-based layout.*authored \.css stylesheet/i);
  assert.match(system, /navigation, hero, page layouts, buttons, forms, cards, typography, spacing, and responsive behavior/i);
  assert.match(userText, /reference-cafe/);
  assert.doesNotMatch(system, /Use the warm palette|Use for the landing page hero style/);
});

test("manifest planning requires a bounded visual design plan without inventing assets", () => {
  const assetContext = contentAssetContext();
  const payload = makeStagedManifestPayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    getStagedGenerationLimits(),
    assetContext,
  );
  const system = payload.messages.find((message) => message.role === "system").content;
  assert.match(system, /MANDATORY STAGED DESIGN PLAN/);
  assert.match(system, /siteIdentity/);
  assert.match(system, /designSystem/);
  assert.match(system, /reducedMotion/);
  assert.match(system, /"assetId":"hero-photo","purpose":"content-image"/);
  assert.match(system, /never put URLs .* visualSpecification/i);
  assert.match(system, /TRUSTED FILE ASSET ASSIGNMENT/);
  assert.match(system, /"assetId":"hero-photo","purpose":"content-image"/);
  assert.match(system, /REQUEST-SCOPED ASSET ASSIGNMENT CHECKLIST/);
  assert.match(system, /"assignmentStatus":"missing-media-assignment"/);
  assert.match(system, /one exact requested page from requestedPages/);
  assert.match(system, /Never put a design-reference or requirements-document ID in files\[\]\.assetIds/);
  assert.match(system, /matching visualSpecification\.media slot with the exact page and sectionId/i);
  assert.match(system, /pageOwnership entry cover that media page/i);
  assert.match(system, /intentional typography-led or non-photographic fallback/i);
  assert.match(system, /Missing or malformed visualSpecification is a blocking design-plan validation error/i);
  assert.doesNotMatch(system, /res\.cloudinary\.com/);

  const corrected = makeStagedManifestRepairPayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    { ...manifest(), visualSpecification: validVisualSpecification({ assetId: "hero-photo", assetPurpose: "content-image" }) },
    [{ code: "REQUIRED_FILE_MISSING", path: "backend/src/app.js" }],
    getStagedGenerationLimits(),
    assetContext,
  );
  const correctionText = corrected.messages.filter((message) => message.role === "user")
    .map((message) => Array.isArray(message.content) ? JSON.stringify(message.content) : message.content)
    .join("\n");
  assert.match(correctionText, /Preserve the mandatory visualSpecification plan/);
  assert.match(correctionText, /Remove design-reference and requirements-document IDs/);
  assert.match(correctionText, /ensure each listed content asset remains assigned/);
});

test("stage file generation and recovery receive the same normalized design handoff", () => {
  const assetContext = contentAssetContext();
  const value = manifest();
  value.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["hero-photo"];
  value.visualSpecification = validVisualSpecification({ assetId: "hero-photo", assetPurpose: "wrong-provider-role" });
  const normalized = normalizeStagedManifest(value, assetContext);
  const requested = [normalized.files.find((file) => file.path === "frontend/src/App.jsx")];
  const providerPayload = buildProviderPayload(assetContext, "gpt-4.1-mini");
  const references = new Map([["hero-photo", { image: { type: "image_url", image_url: { url: assetContext.visualReferences[0].url } } }]]);
  const normalPayload = makeStagedFilePayload(providerPayload, normalized, requested, [], references, getStagedGenerationLimits(), false, assetContext.assetManifest);
  const recoveryPayload = makeStagedFilePayload(providerPayload, normalized, requested, [], references, getStagedGenerationLimits(), true, assetContext.assetManifest);
  const normalContext = stagedProjectContextFromBody(normalPayload);
  const recoveryContext = stagedProjectContextFromBody(recoveryPayload);
  assert.deepEqual(normalContext.designHandoff, recoveryContext.designHandoff);
  assert.equal(normalContext.designHandoff.media[0].assetId, "hero-photo");
  assert.equal(normalContext.designHandoff.media[0].assetPurpose, "content-image");
  assert.equal(normalContext.requestedAssets[0].trustedReference, assetContext.assetManifest[0].trustedReference);
});

test("DesignSystemArtifact preserves the existing Stage B handoff exactly", () => {
  const value = manifest();
  const artifactResult = normalizeDesignSystemArtifact({
    visualSpecification: value.visualSpecification,
    requestedPages: value.visualSpecification.pages.map((page) => page.page),
  });
  assert.equal(artifactResult.diagnostics.length, 0);
  assert.deepEqual(artifactResult.artifact, value.visualSpecification);

  const legacyHandoff = buildStageBDesignHandoff(value, { requestedFiles: [] });
  const artifactHandoff = buildStageBDesignHandoff({
    ...value,
    visualSpecification: artifactResult.artifact,
  }, { requestedFiles: [] });
  assert.deepEqual(artifactHandoff, legacyHandoff);
  assert.deepEqual(artifactHandoff.sharedDesignSystem, legacyHandoff.sharedDesignSystem);
  assert.deepEqual(artifactHandoff.pages, legacyHandoff.pages);
  assert.deepEqual(artifactHandoff.media, legacyHandoff.media);
});

test("Stage B receives only manifest-assigned trusted content assets with responsive rendering guidance", () => {
  const assetContext = contentAssetContext();
  const requested = [{
    path: "frontend/src/App.jsx",
    language: "jsx",
    purpose: "Render the hero",
    dependencies: [],
    assetIds: ["hero-photo", "reference-only"],
  }];
  const assetManifest = [
    ...assetContext.assetManifest,
    {
      assetId: "reference-only",
      purpose: "design-reference",
      placement: "hero",
      trustedReference: "https://res.cloudinary.com/example/image/upload/reference.png",
    },
  ];
  const references = new Map([
    ["hero-photo", { image: { type: "image_url", image_url: { url: "data:image/png;base64,Y29udGVudA==" } } }],
    ["reference-only", { image: { type: "image_url", image_url: { url: "data:image/png;base64,cmVmZXJlbmNl" } } }],
  ]);
  const payload = makeStagedFilePayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    manifest(),
    requested,
    [],
    references,
    getStagedGenerationLimits(),
    false,
    assetManifest,
  );
  const stageContext = stagedProjectContextFromBody(payload);
  const serialized = JSON.stringify(payload.messages);
  const imageParts = payload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .filter((part) => part.type === "image_url");

  assert.deepEqual(stageContext.requestedAssets.map((asset) => asset.assetId), ["hero-photo"]);
  assert.equal(stageContext.requestedAssets[0].trustedReference, assetContext.assetManifest[0].trustedReference);
  assert.equal(imageParts.length, 1);
  assert.match(serialized, /useful contextual alt text/);
  assert.match(serialized, /max-width:100%/);
  assert.match(serialized, /non-image fallback state for load failure/);
  assert.match(serialized, /never render a design-reference image/i);
  assert.match(serialized, /one primary navigation DOM tree/);
  assert.match(serialized, /navigation-list reset/);
});

test("stylesheet-only Stage B batches retain trusted asset guidance without duplicate image inputs", () => {
  const assetContext = contentAssetContext();
  const requested = [{
    path: "frontend/src/styles.css",
    language: "css",
    purpose: "Shared hero background stylesheet",
    dependencies: [],
    assetIds: ["hero-photo"],
  }];
  const references = new Map([[
    "hero-photo",
    { image: { type: "image_url", image_url: { url: assetContext.visualReferences[0].url } } },
  ]]);
  const payload = makeStagedFilePayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    manifest(),
    requested,
    [],
    references,
    getStagedGenerationLimits(),
    false,
    assetContext.assetManifest,
  );
  const stageContext = stagedProjectContextFromBody(payload);
  const imageParts = payload.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .filter((part) => part.type === "image_url");

  assert.deepEqual(stageContext.requestedAssets.map((asset) => asset.assetId), ["hero-photo"]);
  assert.equal(stageContext.requestedAssets[0].trustedReference, assetContext.assetManifest[0].trustedReference);
  assert.equal(imageParts.length, 0);
  assert.match(JSON.stringify(payload.messages), /exact trustedReference URL/);
});

test("Stage B styling instructions require reachable authored CSS for class-based layouts", () => {
  const design = context();
  const payload = makeStagedFilePayload(
    buildProviderPayload(design, "gpt-4.1-mini"),
    manifest(),
    [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "App", dependencies: [], assetIds: [] }],
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
  );
  const text = JSON.stringify(payload.messages);
  assert.match(text, /className-based layouts/i);
  assert.match(text, /declared stylesheet.*reachable from the frontend entry point/i);
  assert.match(text, /valid inline styling or declared CSS-in-JS/i);
  assert.match(text, /navigation, hero, page layouts, buttons, forms, cards, typography, spacing, and responsive behavior/i);
  assert.match(text, /one primary site navigation structure/i);
  assert.match(text, /desktop\/mobile changes with CSS visibility, wrapping, or one accessible toggle/i);
  assert.match(text, /purposeful restrained transitions/i);
  assert.match(text, /interactive controls visible hover, focus-visible, active, disabled, and error states/i);
  assert.match(text, /touch-friendly spacing/i);
  assert.match(text, /prefers-reduced-motion fallback for substantial animation or transitions/i);
  assert.match(text, /category-aware visual planning/i);
});

test("actual staged orchestration propagates one consistent design handoff to every file batch", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    Date.now = () => 0;
    try {
      const stagedManifest = {
        ...manifest(),
        visualSpecification: validVisualSpecification({ assetId: "hero-photo", assetPurpose: "content-image" }),
      };
      stagedManifest.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["hero-photo"];
      stagedManifest.pageOwnership = [{
        path: "frontend/src/App.jsx",
        role: "page",
        pages: ["Home"],
      }];
      const observedHandoffs = [];
      let observedAssetPropagation = null;
      let providerRequestCount = 0;
      global.fetch = async (_url, options) => {
        providerRequestCount += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) return successResponse(stagedManifest);
        const stageContext = stagedProjectContextFromBody(body);
        observedHandoffs.push(stageContext.designHandoff);
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      const stagedContext = contentAssetContext();
      const limits = getStagedGenerationLimits();
      const result = await generateProjectStaged({
        context: stagedContext,
        providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "visual-specification-propagation",
        deadlineAt: 270000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("visual-specification-propagation", limits.maxCalls),
        limits,
        downstreamReserve: createDownstreamReservePolicy(stagedContext),
        onAssetHandoff: (value) => {
          observedAssetPropagation = value;
        },
      });
      assert.equal(providerRequestCount, 1 + calculateStagedBatchCount(stagedManifest.files.length, limits.batchSize));
      assert.equal(observedHandoffs.length, calculateStagedBatchCount(stagedManifest.files.length, limits.batchSize));
      observedHandoffs.forEach((handoff) => assert.deepEqual(handoff.sharedDesignSystem, observedHandoffs[0].sharedDesignSystem));
      observedHandoffs.forEach((handoff) => assert.equal(handoff.shellOwnership.headerOwner, stagedManifest.visualSpecification.sharedShell.headerOwner));
      assert.deepEqual(observedAssetPropagation.mediaAssignments, [{
        assetId: "hero-photo",
        page: "Home",
        sectionId: "hero",
      }]);
      assert.deepEqual(result.visualSpecification, normalizeVisualSpecification(stagedManifest.visualSpecification, stagedContext));
      assert.equal(validateGeneratedProject(result).valid, true);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("explicit initial staged integration keeps the full Stage A plan and sends only batch handoffs to Stage B", async () => {
  await withProvider(async () => {
    const previousNow = Date.now;
    Date.now = () => 0;
    try {
      const stagedContext = {
        ...context(),
         prompt: "Build a responsive cafe home page with user authentication.",
        requirements: {
          pages: ["Home"],
          features: ["Home search"],
          devices: ["Desktop", "Mobile"],
          targetAudience: "Local customers",
        },
      };
      stagedContext.generationPlan = buildGenerationPlan({
        project: { prompt: stagedContext.prompt },
        requirements: stagedContext.requirements,
      });
      const stageManifest = manifest();
      const observedStageB = [];
      let calls = 0;
      global.fetch = async (_url, options) => {
        calls += 1;
        const body = JSON.parse(options.body);
        const system = body.messages.find((message) => message.role === "system").content;
        if (system.includes("Stage A manifest response only")) {
          assert.deepEqual(providerProjectContextFromBody(body).generationPlan, stagedContext.generationPlan);
          assert.match(system, /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
          return successResponse(stageManifest);
        }
        const providerContext = providerProjectContextFromBody(body);
        const stageContext = stagedProjectContextFromBody(body);
        assert.equal(Object.prototype.hasOwnProperty.call(providerContext, "generationPlan"), false);
        assert.ok(stageContext.functionalHandoff);
        observedStageB.push(stageContext.functionalHandoff);
        const requested = requestedFilesFromBody(body);
        return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
      };
      const limits = getStagedGenerationLimits();
      const result = await generateProjectStaged({
        context: stagedContext,
        providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId: "functional-plan-staged-propagation",
        deadlineAt: 270000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget("functional-plan-staged-propagation", limits.maxCalls),
        limits,
        downstreamReserve: createDownstreamReservePolicy(stagedContext),
        initialFunctionalPlanIntegration: true,
      });
      const expectedBatchCount = calculateStagedBatchCount(stageManifest.files.length, limits.batchSize);
      assert.equal(calls, 1 + expectedBatchCount);
      assert.equal(observedStageB.length, expectedBatchCount);
      assert.equal(validateGeneratedProject(result).valid, true);
    } finally {
      Date.now = previousNow;
    }
  });
});

test("staged manifest, file generation, and recovery retain the responsive device contract", () => {
  const design = { ...context(), requirements: { ...context().requirements, devices: ["Tablet", "Mobile"] } };
  const providerPayload = { model: "gpt-4.1-mini", messages: createProviderMessages(design) };
  const manifestPayload = makeStagedManifestPayload(providerPayload, providerPayload.model, getStagedGenerationLimits(), design);
  const requested = [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "App", dependencies: [], assetIds: [] }];
  const filePayload = makeStagedFilePayload(providerPayload, manifest(), requested, [], new Map(), getStagedGenerationLimits(), false, []);
  const recoveryPayload = makeStagedFilePayload(providerPayload, manifest(), requested, [], new Map(), getStagedGenerationLimits(), true, []);
  for (const payload of [manifestPayload, filePayload, recoveryPayload]) {
    const text = JSON.stringify(payload.messages);
    assert.match(text, /RESPONSIVE DEVICE CONTRACT/);
    assert.match(text, /768px/);
    assert.match(text, /390px/);
    assert.doesNotMatch(text, /1440px/);
  }
});

test("the bounded generation plan is available in the provider context without adding a provider request", () => {
  const generationContext = {
    ...context(),
    requirements: { pages: ["Home", "About", "Contact"], features: ["Search"], devices: ["Desktop", "Mobile"] },
  };
  const generationPlan = buildGenerationPlan({ requirements: generationContext.requirements });
  const messages = createProviderMessages({ ...generationContext, generationPlan });
  const userText = messages.find((message) => message.role === "user").content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .find((text) => text.includes("Project context follows:"));
  const contextStart = userText.indexOf("Project context follows:") + "Project context follows:".length;
  const contextEnd = userText.indexOf("\n\nRESPONSIVE DEVICE CONTRACT", contextStart);
  const serializedContext = userText.slice(contextStart, contextEnd).trim();
  const parsedContext = JSON.parse(serializedContext);

  assert.deepEqual(parsedContext.generationPlan, generationPlan);
  assert.deepEqual(parsedContext.requirements.pages, ["Home", "About", "Contact"]);
});

test("whole-project requests explicitly establish valid Plan v2 authority without changing serialized context", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a useful campus hub." },
    requirements: {
      pages: ["Home", "Events"],
      features: ["Events registration"],
      devices: ["Desktop", "Mobile"],
      targetAudience: "University students",
    },
  });
  const generationContext = {
    ...context(),
    project: { prompt: "Build a useful campus hub." },
    requirements: { pages: ["Home"], features: [], devices: ["Desktop"], targetAudience: "University students" },
    generationPlan,
  };
  const whole = createGenerationPlan(
    generationContext,
    "gpt-4.1-mini",
    "whole-plan-authority",
    null,
    { includeWholeProjectPlanAuthority: true },
  );
  const wholeText = JSON.stringify(whole.wholeProjectProviderPayload.messages);
  assert.match(wholeText, /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.match(wholeText, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.match(wholeText, /shared shell for navigation, header, footer/);
  assert.match(wholeText, /supplied trusted assets/);
  assert.match(wholeText, /Treat legacy requirements and other context as supplementary compatible context/);
  assert.match(wholeText, /do not invent endpoints, data models, persistence, authentication/);
  assert.doesNotMatch(JSON.stringify(whole.providerPayload.messages), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(whole.providerPayload.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.deepEqual(providerProjectContextFromBody({ messages: whole.wholeProjectProviderPayload.messages }).generationPlan, generationPlan);
  assert.match(wholeText, /Build a useful campus hub/);

  const missing = createGenerationPlan(context(), "gpt-4.1-mini", "missing-plan-authority", null, {
    includeWholeProjectPlanAuthority: true,
  });
  assert.doesNotMatch(JSON.stringify(missing.wholeProjectProviderPayload.messages), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(missing.wholeProjectProviderPayload.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  const invalid = createGenerationPlan({
    ...context(),
    generationPlan: { version: 2 },
  }, "gpt-4.1-mini", "invalid-plan-authority", null, {
    includeWholeProjectPlanAuthority: true,
  });
  assert.doesNotMatch(JSON.stringify(invalid.wholeProjectProviderPayload.messages), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(invalid.wholeProjectProviderPayload.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);

  const followUp = createGenerationPlan({
    ...generationContext,
    followUpInstruction: "Change the hero heading",
  }, "gpt-4.1-mini", "follow-up-plan-authority", null, {
    includeWholeProjectPlanAuthority: true,
  });
  assert.doesNotMatch(JSON.stringify(followUp.wholeProjectProviderPayload.messages), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(followUp.wholeProjectProviderPayload.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);

  const staged = createGenerationPlan({
    ...generationContext,
    requirements: {
      pages: ["Home", "Events", "Resources"],
      features: ["Events registration", "Resources sharing", "Authentication", "Search", "Notifications", "Analytics"],
      devices: ["Desktop", "Tablet", "Mobile"],
      targetAudience: "University students",
    },
  }, "gpt-4.1-mini", "staged-plan-authority", null, {
    includeWholeProjectPlanAuthority: true,
  });
  assert.equal(staged.routing.strategy, "staged");
  assert.doesNotMatch(JSON.stringify(staged.wholeProjectProviderPayload.messages), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(staged.wholeProjectProviderPayload.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
});

test("the same Plan v2 preserves semantic visual intent across whole-project, Stage A, and Stage B", () => {
  const requirements = {
    pages: ["Home", "Resources", "Dashboard"],
    features: ["Home booking", "Resources Dashboard sharing"],
    devices: ["Desktop", "Tablet", "Mobile"],
    targetAudience: "Local customers and staff",
  };
  const assetManifest = [
    {
      assetId: "home-asset",
      purpose: "content-image",
      placement: "hero",
      page: "Home",
      sectionId: "hero",
      trustedReference: "https://example.com/home.png",
    },
    {
      assetId: "resources-asset",
      purpose: "content-image",
      placement: "resource header",
      page: "Resources",
      sectionId: "intro",
      trustedReference: "https://example.com/resources.png",
    },
    {
      assetId: "dashboard-asset",
      purpose: "content-image",
      placement: "dashboard header",
      page: "Dashboard",
      sectionId: "intro",
      trustedReference: "https://example.com/dashboard.png",
    },
  ];
  const project = { prompt: "Build a responsive cafe resource hub." };
  const generationPlan = buildGenerationPlan({ project, requirements, assetManifest });
  const generationContext = {
    ...context(),
    project,
    requirements,
    assetManifest,
    generationPlan,
  };

  const wholeProjectProviderPayload = buildProviderPayload(
    generationContext,
    "gpt-4.1-mini",
    { includeWholeProjectPlanAuthority: true },
  );
  const wholeText = JSON.stringify(wholeProjectProviderPayload.messages);
  const wholeContext = providerProjectContextFromBody(wholeProjectProviderPayload);
  assert.match(wholeText, /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.deepEqual(wholeContext.generationPlan.pages.map(({ id, responsibility }) => ({ id, responsibility })), generationPlan.pages.map(({ id, responsibility }) => ({ id, responsibility })));
  assert.deepEqual(wholeContext.generationPlan.responsive.targets, ["Desktop", "Tablet", "Mobile"]);
  assert.deepEqual(wholeContext.generationPlan.assetAssignments, generationPlan.assetAssignments);
  assert.equal(wholeContext.assetManifest.find((asset) => asset.assetId === "home-asset").trustedReference, "https://example.com/home.png");

  const stageAPayload = makeStagedManifestPayload(
    buildProviderPayload(generationContext, "gpt-4.1-mini"),
    "gpt-4.1-mini",
    getStagedGenerationLimits(),
    generationContext,
    { initialFunctionalPlanIntegration: true },
  );
  const stageASystem = stageAPayload.messages.find((message) => message.role === "system").content;
  const stageAContext = providerProjectContextFromBody(stageAPayload);
  assert.match(stageASystem, /MANDATORY STAGED DESIGN PLAN/);
  assert.match(stageASystem, /TRUSTED FILE ASSET ASSIGNMENT/);
  assert.deepEqual(stageAContext.generationPlan.pages.map(({ id, responsibility }) => ({ id, responsibility })), wholeContext.generationPlan.pages.map(({ id, responsibility }) => ({ id, responsibility })));
  assert.deepEqual(stageAContext.generationPlan.responsive.targets, wholeContext.generationPlan.responsive.targets);
  assert.deepEqual(stageAContext.generationPlan.assetAssignments, wholeContext.generationPlan.assetAssignments);

  const stageManifest = manifest();
  stageManifest.visualSpecification = {
    ...validVisualSpecification(),
    pages: ["Home", "Resources", "Dashboard"].map((page) => ({
      page,
      sections: [{
        id: "intro",
        purpose: `${page} responsibility`,
        layout: "Editorial composition",
        content: `${page} content and actions`,
        treatment: "Clear visual hierarchy",
      }],
    })),
    hero: { ...validVisualSpecification().hero, page: "Home" },
    media: [
      { page: "Home", sectionId: "intro", needed: true, purpose: "Home asset", subject: "Home subject", placement: "Hero", aspectRatio: "4:3", assetId: "home-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
      { page: "Resources", sectionId: "intro", needed: true, purpose: "Resources asset", subject: "Resources subject", placement: "Header", aspectRatio: "4:3", assetId: "resources-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
      { page: "Dashboard", sectionId: "intro", needed: true, purpose: "Dashboard asset", subject: "Dashboard subject", placement: "Header", aspectRatio: "4:3", assetId: "dashboard-asset", assetPurpose: "content-image", worksWithoutPhotography: false },
    ],
  };
  stageManifest.pageOwnership = [
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/components/ResourceDashboardShell.jsx", role: "shared", pages: ["Resources", "Dashboard"] },
  ];
  const stageBHandoff = buildStageBDesignHandoff(stageManifest, {
    ...generationContext,
    requestedFiles: [
      { path: "frontend/src/pages/Home.jsx", purpose: "Home page", assetIds: ["home-asset"] },
      { path: "frontend/src/components/ResourceDashboardShell.jsx", purpose: "Shared Resources and Dashboard renderer", assetIds: ["resources-asset"] },
    ],
  });
  assert.deepEqual(stageBHandoff.pages.map((page) => page.page), ["Home", "Resources", "Dashboard"]);
  assert.deepEqual(stageBHandoff.pages, stageManifest.visualSpecification.pages);
  assert.deepEqual(stageBHandoff.sharedDesignSystem.responsive, stageManifest.visualSpecification.responsive);
  assert.deepEqual(stageBHandoff.sharedDesignSystem.designSystem, stageManifest.visualSpecification.designSystem);
  assert.deepEqual(stageBHandoff.media.map((slot) => slot.assetId), ["home-asset", "resources-asset"]);
  assert.equal(stageBHandoff.media.some((slot) => slot.assetId === "dashboard-asset"), false);
});

test("initial whole-project generation sends the authoritative Plan v2 payload through the real entry point", async () => {
  await withProvider(async () => {
    const generationPlan = buildGenerationPlan({
       project: { prompt: "Build a small cafe website with user authentication." },
      requirements: { pages: ["Home"], features: [], devices: ["Desktop"], targetAudience: "Local customers" },
    });
    const generationContext = {
      ...context(),
       project: { prompt: "Build a small cafe website with user authentication." },
      requirements: { pages: ["Home"], features: [], devices: ["Desktop"], targetAudience: "Local customers" },
      generationPlan,
    };
    let observedBody = null;
    global.fetch = async (_url, options) => {
      observedBody = JSON.parse(options.body);
      return successResponse({
        ...manifest(),
        files: Object.entries({
          ...sourceByPath,
          "backend/src/app.js": 'const express = require("express"); const app = express(); app.post("/api/auth/login", (req, res) => res.json({ ok: true })); module.exports = app;',
        }).map(([path, content]) => ({
          path,
          language: files.find((file) => file.path === path).language,
          content,
        })),
      });
    };
    await generateProject(generationContext, { generationId: "whole-plan-authority-entry" });
    assert.ok(observedBody);
    assert.match(JSON.stringify(observedBody.messages), /AUTHORITATIVE WHOLE-PROJECT FUNCTIONAL BLUEPRINT/);
    assert.match(JSON.stringify(observedBody.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
    assert.deepEqual(providerProjectContextFromBody(observedBody).generationPlan, generationPlan);
  });
});

test("the initial Stage A request and its correction retain the complete functional blueprint contract", () => {
  const generationContext = {
    ...context(),
    prompt: "Build a useful campus hub.",
    requirements: {
      pages: ["Events", "Resources"],
      features: ["Events Resources sharing"],
      devices: ["Desktop", "Mobile"],
      targetAudience: "University students",
    },
  };
  generationContext.generationPlan = buildGenerationPlan({
    project: { prompt: generationContext.prompt },
    requirements: generationContext.requirements,
  });
  const originalPayload = buildProviderPayload(generationContext, "gpt-4.1-mini");
  const stageA = makeStagedManifestPayload(
    originalPayload,
    originalPayload.model,
    getStagedGenerationLimits(),
    generationContext,
    { initialFunctionalPlanIntegration: true },
  );
  const correction = makeStagedManifestRepairPayload(
    originalPayload,
    manifest(),
    [{ code: "MISSING_PAGE_OWNERSHIP", path: "pageOwnership" }],
    getStagedGenerationLimits(),
    generationContext,
    { initialFunctionalPlanIntegration: true },
  );

  assert.deepEqual(providerProjectContextFromBody(stageA).generationPlan, generationContext.generationPlan);
  assert.match(JSON.stringify(stageA.messages), /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(stageA.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.match(JSON.stringify(stageA.messages), /pageOwnership remains the sole physical file-to-page authority/);
  assert.match(JSON.stringify(stageA.messages), /PAGE OWNERSHIP PREFLIGHT CHECKLIST/);
  assert.match(JSON.stringify(correction.messages), /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
  assert.doesNotMatch(JSON.stringify(correction.messages), /WHOLE-PROJECT VISUAL AND PAGE COMPOSITION/);
  assert.match(JSON.stringify(correction.messages), /PAGE OWNERSHIP PREFLIGHT CHECKLIST/);
  assert.match(correction.messages.at(-1).content, /FUNCTIONAL BLUEPRINT CORRECTION/);
  assert.match(JSON.stringify(correction.messages), /do not turn them into established facts or invent endpoints, models, persistence, authentication, or API contracts/);

  const ungated = makeStagedManifestPayload(
    originalPayload,
    originalPayload.model,
    getStagedGenerationLimits(),
    generationContext,
  );
  assert.doesNotMatch(JSON.stringify(ungated.messages), /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
});

test("initial Stage A omits functional authority when Plan v2 is missing or invalid", () => {
  const baseContext = context();
  for (const generationPlan of [undefined, { version: 2 }]) {
    const generationContext = {
      ...baseContext,
      preservedContextMarker: "stage-a-context-preserved",
      ...(generationPlan ? { generationPlan } : {}),
    };
    const providerPayload = buildProviderPayload(generationContext, "gpt-4.1-mini");
    const payload = makeStagedManifestPayload(
      providerPayload,
      providerPayload.model,
      getStagedGenerationLimits(),
      generationContext,
      { initialFunctionalPlanIntegration: true },
    );
    const serialized = JSON.stringify(payload.messages);
    assert.doesNotMatch(serialized, /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
    assert.match(serialized, /MANDATORY STAGED DESIGN PLAN/);
    assert.match(serialized, /Create a small cafe website/);
    assert.match(serialized, /stage-a-context-preserved/);
  }
});

test("initial staged generation records bounded staged design-plan diagnostics", async () => {
  await withProvider(async () => {
    const generationPlan = buildGenerationPlan({
      project: { prompt: "Build a small cafe website with user authentication." },
      requirements: { pages: ["Home"], features: [], devices: ["Desktop"] },
    });
    const stagedContext = { ...context(), generationPlan };
    const stagedManifest = manifest();
    stagedManifest.visualSpecification = {
      ...stagedManifest.visualSpecification,
      pages: stagedManifest.visualSpecification.pages.map((page, index) => index === 0 ? {
        ...page,
        sections: [
          { ...page.sections[0], layout: "Editorial composition" },
          { id: "proof", purpose: "Proof", layout: "Editorial composition", content: "Proof", treatment: "Editorial" },
          { id: "action", purpose: "Action", layout: "Editorial composition", content: "Action", treatment: "Editorial" },
        ],
      } : page),
    };
    const diagnosticCollector = createGenerationRunCollector({ strategy: "staged" });
    let stageACalls = 0;
    let stageBCalls = 0;
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      const systemText = body.messages.find((message) => message.role === "system")?.content || "";
      if (systemText.includes("Stage A manifest response only")) {
        stageACalls += 1;
        return successResponse(stagedManifest);
      }
      stageBCalls += 1;
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: sourceByPath[path] || "export default function Generated() { return <main />; }",
      })) });
    };
    const limits = getStagedGenerationLimits();
    await generateProjectStaged({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "staged-design-plan-diagnostics",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("staged-design-plan-diagnostics", limits.maxCalls, diagnosticCollector),
      limits,
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
      initialFunctionalPlanIntegration: true,
    });
    assert.equal(stageACalls, 1);
    assert.ok(stageBCalls > 0);
    const summary = diagnosticCollector.snapshot().events.find((event) => event.phase === "staged-design-plan" && event.event === "summary");
    assert.ok(summary);
    assert.equal(summary.kind, "validation");
    assert.equal(summary.outcome, "partial");
    assert.ok(summary.advisoryFindings.includes("REPETITIVE_SECTION_COMPOSITION:Home"));
    assert.ok(summary.pageCount >= 1);
    assert.ok(summary.handoffCount >= 1);
  });
});

test("follow-up staged generation does not emit initial design-plan diagnostics", async () => {
  await withProvider(async () => {
    const stageManifest = manifest();
    const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
    const diagnosticCollector = createGenerationRunCollector({ strategy: "staged" });
    global.fetch = async (_url, options) => {
      const requested = requestedFilesFromBody(JSON.parse(options.body));
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: sourceByPath[path],
      })) });
    };
    const generationId = "follow-up-design-plan-diagnostics";
    await generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId,
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget(generationId, 8, diagnosticCollector),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(context()),
      followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
      initialFunctionalPlanIntegration: true,
    });
    assert.equal(diagnosticCollector.snapshot().events.some((event) => event.phase === "staged-design-plan"), false);
  });
});

test("functional handoffs use exact Stage A ownership and deterministic Plan v2 slices", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a campus community hub." },
    requirements: {
      projectType: "Community",
      targetAudience: "University students",
      pages: ["Events", "Resources", "Authentication"],
      features: ["Events registration", "Events Resources sharing", "Custom alerts", "Authentication"],
      devices: ["Desktop", "Mobile"],
    },
  });
  const stageManifest = {
    ...manifest(),
    pageOwnership: [
      { path: "frontend/src/views/X7.jsx", role: "page", pages: ["Events"] },
      { path: "frontend/src/layout/SharedSurface.jsx", role: "shared", pages: ["Events", "Resources", "Authentication"] },
    ],
  };
  const enabled = { initialFunctionalPlanIntegration: true };
  const pageHandoff = buildStageBFunctionalHandoff(
    generationPlan,
    stageManifest,
    [{ path: "frontend/src/views/X7.jsx", assetIds: [] }],
    enabled,
  );
  assert.deepEqual(pageHandoff.scope.directPageIds, ["page-events"]);
  assert.deepEqual(pageHandoff.pages.map((page) => page.id), ["page-events"]);
  assert.deepEqual(pageHandoff.features.map((feature) => feature.id), [
    "feature-events-registration",
    "feature-events-resources-sharing",
  ]);
  assert.deepEqual(pageHandoff.features[1].ownerPageIds, ["page-events", "page-resources"]);
  assert.deepEqual(pageHandoff.features[1].batchPageIds, ["page-events"]);
  assert.deepEqual(pageHandoff.responsiveTargets, ["Desktop", "Mobile"]);
  assert.deepEqual(pageHandoff.acceptanceCriteria.map((criterion) => criterion.id), [
    "page-coverage",
    "feature-coverage",
    "responsive-targets",
    "feature-events-registration-outcome",
    "feature-events-resources-sharing-outcome",
  ]);
  assert.equal(pageHandoff.acceptanceCriteria.find((criterion) => criterion.id === "page-coverage").targetCount, 3);
  assert.equal(pageHandoff.acceptanceCriteria.find((criterion) => criterion.id === "feature-coverage").targetCount, 4);
  assert.deepEqual(pageHandoff.acceptanceCriteria.find((criterion) => criterion.id === "responsive-targets").targets, ["Desktop", "Mobile"]);
  assert.equal(pageHandoff.acceptanceCriteria.some((criterion) => criterion.id === "feature-authentication-outcome"), false);
  assert.equal(pageHandoff.unresolvedResponsibilities.unassignedFeatures[0].id, "feature-custom-alerts");
  assert.equal(Object.prototype.hasOwnProperty.call(pageHandoff, "journeys"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(pageHandoff, "assetAssignments"), false);

  const sharedHandoff = buildStageBFunctionalHandoff(
    generationPlan,
    stageManifest,
    [{ path: "frontend/src/layout/SharedSurface.jsx", assetIds: [] }],
    enabled,
  );
  assert.deepEqual(sharedHandoff.features.map((feature) => feature.id), ["feature-events-resources-sharing"]);
  assert.equal(sharedHandoff.navigation.mode, "multi-page");

  const unownedHandoff = buildStageBFunctionalHandoff(
    generationPlan,
    stageManifest,
    [{ path: "frontend/src/styles/unowned.css", assetIds: [] }],
    enabled,
  );
  assert.deepEqual(unownedHandoff.scope.unownedFrontendFiles, ["frontend/src/styles/unowned.css"]);
  assert.deepEqual(unownedHandoff.scope.directPageIds, []);
  assert.deepEqual(unownedHandoff.scope.sharedPageIds, []);
  assert.deepEqual(unownedHandoff.pages, []);
  assert.deepEqual(unownedHandoff.features, []);
  assert.equal(unownedHandoff.navigation, null);

  const backendHandoff = buildStageBFunctionalHandoff(
    generationPlan,
    stageManifest,
    [{ path: "backend/src/app.js", assetIds: [] }],
    enabled,
  );
  assert.deepEqual(backendHandoff.backendRequirements, generationPlan.backendRequirements);
  assert.deepEqual(backendHandoff.features.map((feature) => feature.id), [
    "feature-custom-alerts",
    "feature-authentication",
  ]);
  assert.deepEqual(backendHandoff.backendRequirements[0].endpoints, []);
  assert.deepEqual(backendHandoff.backendRequirements[0].models, []);
  assert.equal(backendHandoff.navigation, null);
  assert.deepEqual(backendHandoff.responsiveTargets, []);
  assert.equal(buildStageBFunctionalHandoff(generationPlan, stageManifest, [{ path: "backend/src/app.js" }]), null);
});

test("mixed direct and shared batches union relevant feature ownership without guessing page scope", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build an events, resources, and dashboard hub." },
    requirements: {
      pages: ["Events", "Resources", "Dashboard"],
      features: ["Events registration", "Resources Dashboard sharing", "Dashboard analytics"],
      devices: ["Desktop", "Mobile"],
    },
  });
  const stageManifest = {
    ...manifest(),
    pageOwnership: [
      { path: "frontend/src/views/EventsPanel.jsx", role: "page", pages: ["Events"] },
      { path: "frontend/src/layout/ResourceDashboardShell.jsx", role: "shared", pages: ["Resources", "Dashboard"] },
    ],
  };
  const handoff = buildStageBFunctionalHandoff(
    generationPlan,
    stageManifest,
    [
      { path: "frontend/src/views/EventsPanel.jsx", assetIds: [] },
      { path: "frontend/src/layout/ResourceDashboardShell.jsx", assetIds: [] },
    ],
    { initialFunctionalPlanIntegration: true },
  );

  assert.deepEqual(handoff.features.map((feature) => feature.id), [
    "feature-events-registration",
    "feature-resources-dashboard-sharing",
  ]);
  assert.equal(new Set(handoff.features.map((feature) => feature.id)).size, handoff.features.length);
  assert.deepEqual(handoff.features[0].ownerPageIds, ["page-events"]);
  assert.deepEqual(handoff.features[0].batchPageIds, ["page-events"]);
  assert.deepEqual(handoff.features[1].ownerPageIds, ["page-resources", "page-dashboard"]);
  assert.deepEqual(handoff.features[1].batchPageIds, ["page-resources", "page-dashboard"]);
  assert.equal(handoff.features.some((feature) => feature.id === "feature-dashboard-analytics"), false);
});

test("frontend batches retain exactly linked backend requirements and unresolved decisions", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build an authentication and search workspace." },
    requirements: {
      pages: ["Authentication", "Search"],
      features: ["Authentication", "Search", "Custom editorial workflow"],
      devices: ["Desktop", "Mobile"],
    },
  });
  const authentication = generationPlan.features.find((feature) => feature.name === "Authentication");
  const authenticationRequirement = generationPlan.backendRequirements.find((requirement) => requirement.featureId === authentication.id);
  const search = generationPlan.features.find((feature) => feature.name === "Search");
  const searchRequirement = generationPlan.backendRequirements.find((requirement) => requirement.featureId === search.id);
  const stageManifest = {
    ...manifest(),
    pageOwnership: [
      { path: "frontend/src/pages/Authentication.jsx", role: "page", pages: ["Authentication"] },
      { path: "frontend/src/pages/Search.jsx", role: "page", pages: ["Search"] },
    ],
  };
  const handoff = buildStageBFunctionalHandoff(
    generationPlan,
    stageManifest,
    [{ path: "frontend/src/pages/Authentication.jsx", assetIds: [] }],
    { initialFunctionalPlanIntegration: true },
  );

  assert.deepEqual(handoff.features.map((feature) => feature.id), [authentication.id]);
  assert.deepEqual(handoff.backendRequirements, [authenticationRequirement]);
  assert.equal(handoff.backendRequirements[0].authentication.required, true);
  assert.ok(handoff.unresolvedResponsibilities.decisions.some((item) => item.path === `backendRequirements.${authenticationRequirement.id}.endpoints`));
  assert.equal(handoff.unresolvedResponsibilities.decisions.some((item) => item.path.startsWith(`backendRequirements.${searchRequirement.id}`)), false);
  assert.equal(handoff.backendRequirements.some((requirement) => requirement.id === searchRequirement.id), false);
  assert.equal(handoff.unresolvedResponsibilities.unassignedFeatures.some((feature) => feature.id === "feature-custom-editorial-workflow"), true);
});

test("frontend handoffs resolve backend unresolved paths by the longest known requirement ID", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build an authentication and search workspace." },
    requirements: {
      pages: ["Authentication", "Search"],
      features: ["Authentication", "Search"],
    },
  });
  const authentication = generationPlan.features.find((feature) => feature.name === "Authentication");
  const search = generationPlan.features.find((feature) => feature.name === "Search");
  const authenticationRequirement = generationPlan.backendRequirements.find((requirement) => requirement.featureId === authentication.id);
  const searchRequirement = generationPlan.backendRequirements.find((requirement) => requirement.featureId === search.id);
  const authenticationOldId = authenticationRequirement.id;
  const searchOldId = searchRequirement.id;
  authenticationRequirement.id = "backend";
  searchRequirement.id = "backend.foo";
  authentication.backendRequirementIds = ["backend"];
  search.backendRequirementIds = ["backend.foo"];
  generationPlan.unresolved = generationPlan.unresolved.map((item) => {
    const authenticationPrefix = `backendRequirements.${authenticationOldId}`;
    const searchPrefix = `backendRequirements.${searchOldId}`;
    if (item.path === searchPrefix || item.path.startsWith(`${searchPrefix}.`)) {
      return { ...item, path: item.path.replace(searchPrefix, "backendRequirements.backend.foo") };
    }
    if (item.path === authenticationPrefix || item.path.startsWith(`${authenticationPrefix}.`)) {
      return { ...item, path: item.path.replace(authenticationPrefix, "backendRequirements.backend") };
    }
    return item;
  });
  const handoff = buildStageBFunctionalHandoff(
    generationPlan,
    {
      ...manifest(),
      pageOwnership: [{ path: "frontend/src/pages/Authentication.jsx", role: "page", pages: ["Authentication"] }],
    },
    [{ path: "frontend/src/pages/Authentication.jsx", assetIds: [] }],
    { initialFunctionalPlanIntegration: true },
  );

  assert.deepEqual(handoff.backendRequirements.map((requirement) => requirement.id), ["backend"]);
  assert.ok(handoff.unresolvedResponsibilities.decisions.some((item) => item.path === "backendRequirements.backend.endpoints"));
  assert.equal(handoff.unresolvedResponsibilities.decisions.some((item) => item.path.startsWith("backendRequirements.backend.foo")), false);
});

test("frontend handoffs resolve feature unresolved paths by the longest known feature ID", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build an events and resources workspace." },
    requirements: {
      pages: ["Events", "Resources"],
      features: ["Events registration", "Resources sharing"],
    },
  });
  const events = generationPlan.features.find((feature) => feature.name === "Events registration");
  const resources = generationPlan.features.find((feature) => feature.name === "Resources sharing");
  const eventsOldId = events.id;
  const resourcesOldId = resources.id;
  events.id = "feature";
  resources.id = "feature.long";
  generationPlan.acceptanceCriteria = generationPlan.acceptanceCriteria.map((criterion) => criterion.featureId === eventsOldId
    ? { ...criterion, featureId: "feature" }
    : criterion.featureId === resourcesOldId
      ? { ...criterion, featureId: "feature.long" }
      : criterion);
  generationPlan.unresolved = generationPlan.unresolved.map((item) => {
    const eventsPrefix = `features.${eventsOldId}`;
    const resourcesPrefix = `features.${resourcesOldId}`;
    if (item.path === resourcesPrefix || item.path.startsWith(`${resourcesPrefix}.`)) {
      return { ...item, path: item.path.replace(resourcesPrefix, "features.feature.long") };
    }
    if (item.path === eventsPrefix || item.path.startsWith(`${eventsPrefix}.`)) {
      return { ...item, path: item.path.replace(eventsPrefix, "features.feature") };
    }
    return item;
  });
  const handoff = buildStageBFunctionalHandoff(
    generationPlan,
    {
      ...manifest(),
      pageOwnership: [{ path: "frontend/src/pages/Events.jsx", role: "page", pages: ["Events"] }],
    },
    [{ path: "frontend/src/pages/Events.jsx", assetIds: [] }],
    { initialFunctionalPlanIntegration: true },
  );

  assert.deepEqual(handoff.features.map((feature) => feature.id), ["feature"]);
  assert.ok(handoff.unresolvedResponsibilities.decisions.some((item) => item.path === "features.feature.persistence"));
  assert.equal(handoff.unresolvedResponsibilities.decisions.some((item) => item.path.startsWith("features.feature.long")), false);
});

test("initial Stage B replaces the full plan with a batch handoff without mutating shared messages", () => {
  const generationContext = {
    ...context(),
    prompt: "Build an events and resources hub.",
    requirements: {
      pages: ["Events", "Resources"],
      features: ["Events registration", "Events Resources sharing"],
      devices: ["Desktop", "Mobile"],
      targetAudience: "Students",
    },
    preservedContextMarker: "keep-this-context",
  };
  generationContext.generationPlan = buildGenerationPlan({
    project: { prompt: generationContext.prompt },
    requirements: generationContext.requirements,
  });
  const stageManifest = {
    ...manifest(),
    files: [
      ...manifest().files,
      { path: "frontend/src/views/AmbiguousName.jsx", language: "jsx", purpose: "Event experience", dependencies: [], assetIds: [] },
      { path: "frontend/src/views/Other.jsx", language: "jsx", purpose: "Resource experience", dependencies: [], assetIds: [] },
    ],
    pageOwnership: [
      { path: "frontend/src/views/AmbiguousName.jsx", role: "page", pages: ["Events"] },
      { path: "frontend/src/views/Other.jsx", role: "page", pages: ["Resources"] },
    ],
  };
  const providerPayload = buildProviderPayload(generationContext, "gpt-4.1-mini");
  const originalMessages = structuredClone(providerPayload.messages);
  const requested = [stageManifest.files.find((file) => file.path === "frontend/src/views/AmbiguousName.jsx")];
  const enabled = { initialFunctionalPlanIntegration: true };
  const payload = makeStagedFilePayload(
    providerPayload,
    stageManifest,
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    generationContext,
    enabled,
  );
  const stageContext = stagedProjectContextFromBody(payload);
  const providerContext = providerProjectContextFromBody(payload);
  assert.equal(Object.prototype.hasOwnProperty.call(providerContext, "generationPlan"), false);
  assert.equal(providerContext.preservedContextMarker, "keep-this-context");
  assert.equal(stageContext.functionalHandoff.scope.requestedFiles[0], "frontend/src/views/AmbiguousName.jsx");
  assert.deepEqual(stageContext.functionalHandoff.features.map((feature) => feature.id), [
    "feature-events-registration",
    "feature-events-resources-sharing",
  ]);
  assert.deepEqual(providerPayload.messages, originalMessages, "shared provider messages remain unchanged");
  assert.match(JSON.stringify(payload.messages), /AUTHORITATIVE FUNCTIONAL HANDOFF/);

  const recovery = makeStagedFilePayload(
    providerPayload,
    stageManifest,
    [stageManifest.files.find((file) => file.path === "frontend/src/views/Other.jsx")],
    [],
    new Map(),
    getStagedGenerationLimits(),
    true,
    [],
    [],
    generationContext,
    enabled,
  );
  const recoveryContext = stagedProjectContextFromBody(recovery);
  assert.deepEqual(recoveryContext.functionalHandoff.scope.requestedFiles, ["frontend/src/views/Other.jsx"]);
  assert.deepEqual(recoveryContext.functionalHandoff.scope.directPageIds, ["page-resources"]);

  const ungated = makeStagedFilePayload(
    providerPayload,
    stageManifest,
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    generationContext,
  );
  assert.deepEqual(providerProjectContextFromBody(ungated).generationPlan, generationContext.generationPlan);
  assert.equal(Object.prototype.hasOwnProperty.call(stagedProjectContextFromBody(ungated), "functionalHandoff"), false);
});

test("initial functional integration fails open when Plan v2 is missing or invalid", () => {
  const requested = [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "Main page", dependencies: [], assetIds: [] }];
  for (const generationPlan of [undefined, { version: 2 }]) {
    const generationContext = { ...context(), preservedContextMarker: "fail-open-context", ...(generationPlan ? { generationPlan } : {}) };
    const providerPayload = buildProviderPayload(generationContext, "gpt-4.1-mini");
    const originalMessages = structuredClone(providerPayload.messages);
    const payload = makeStagedFilePayload(
      providerPayload,
      manifest(),
      requested,
      [],
      new Map(),
      getStagedGenerationLimits(),
      false,
      [],
      [],
      generationContext,
      { initialFunctionalPlanIntegration: true },
    );
    const stageContext = stagedProjectContextFromBody(payload);
    assert.equal(Object.prototype.hasOwnProperty.call(stageContext, "functionalHandoff"), false);
    assert.equal(stageContext.requestedFiles[0].path, "frontend/src/App.jsx");
    assert.deepEqual(providerPayload.messages, originalMessages);
  }
});

test("follow-up staged generation ignores the initial functional-plan option", async () => {
  await withProvider(async () => {
    const generationContext = {
      ...context(),
      requirements: { pages: ["Home"], features: ["Home search"], devices: ["Desktop"] },
    };
    generationContext.generationPlan = buildGenerationPlan({ requirements: generationContext.requirements });
    const stageManifest = manifest();
    const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      assert.deepEqual(providerProjectContextFromBody(body).generationPlan, generationContext.generationPlan);
      assert.equal(Object.prototype.hasOwnProperty.call(stagedProjectContextFromBody(body), "functionalHandoff"), false);
      return successResponse({ files: [{
        path: "frontend/src/App.jsx",
        language: "jsx",
        content: sourceByPath["frontend/src/App.jsx"],
      }] });
    };
    const limits = getStagedGenerationLimits();
    await generateProjectStaged({
      context: generationContext,
      providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "follow-up-functional-plan-isolation",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("follow-up-functional-plan-isolation", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(generationContext),
      followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
      initialFunctionalPlanIntegration: true,
    });
    assert.equal(calls, 1);
  });
});

test("backend stageScope cannot activate initial functional-plan integration", async () => {
  await withProvider(async () => {
    const generationContext = {
      ...context(),
      requirements: { pages: ["Home"], features: ["Home search"], devices: ["Desktop"] },
    };
    generationContext.generationPlan = buildGenerationPlan({ requirements: generationContext.requirements });
    const stageManifest = manifest();
    const requestedFiles = [stageManifest.files.find((file) => file.path === "backend/src/app.js")];
    let calls = 0;
    let observedSystem = "";
    let observedBody = null;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      observedSystem = body.messages.find((message) => message.role === "system").content;
      observedBody = body;
      return successResponse({
        files: [{ path: "backend/src/app.js", language: "javascript", content: sourceByPath["backend/src/app.js"] }],
        implementationContract: null,
      });
    };
    const limits = getStagedGenerationLimits();
    await generateProjectStaged({
      context: generationContext,
      providerPayload: buildProviderPayload(generationContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "stage-scope-functional-plan-isolation",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("stage-scope-functional-plan-isolation", limits.maxCalls),
      limits,
      downstreamReserve: createDownstreamReservePolicy(generationContext),
      stageScope: "backend",
      backendFrontendExpectations: { status: "unavailable", contract: null },
      followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
      initialFunctionalPlanIntegration: true,
    });
    assert.equal(calls, 1);
    const observedStageContext = stagedProjectContextFromBody(observedBody);
    assert.doesNotMatch(observedSystem, /AUTHORITATIVE FUNCTIONAL BLUEPRINT/);
    assert.equal(Object.prototype.hasOwnProperty.call(observedStageContext, "functionalHandoff"), false);
    assert.equal(observedStageContext.stage, "backend-file-generation");
  });
});

test("the optional integration contract stays out of the provider payload", () => {
  const generationContext = {
    ...context(),
    integrationContract: {
      version: 1,
      capabilities: [{ id: "authentication", status: "unresolved", sourceFeature: "Login" }],
      endpoints: [],
      models: [],
      environment: { frontend: [], server: [] },
      unresolved: [{ id: "authentication", reason: "Endpoint details remain unresolved." }],
    },
  };
  const payload = buildProviderPayload(generationContext, "gpt-4.1-mini");
  assert.doesNotMatch(JSON.stringify(payload), /integrationContract/);
});

test("backend-scoped file responses carry bounded implementation metadata while default schemas remain file-only", () => {
  const generationContext = { ...context(), stageScope: "backend", backendFrontendExpectations: { status: "unavailable", contract: null } };
  const providerPayload = { model: "gpt-4.1-mini", messages: createProviderMessages(context()) };
  const requested = [{ path: "backend/src/app.js", language: "javascript", purpose: "Backend app", dependencies: [], assetIds: [] }];
  const backendPayload = makeStagedFilePayload(
    providerPayload,
    manifest(),
    requested,
    [],
    new Map(),
    getStagedGenerationLimits(),
    false,
    [],
    [],
    generationContext,
  );
  const defaultPayload = makeStagedFilePayload(providerPayload, manifest(), requested, [], new Map(), getStagedGenerationLimits(), false, []);
  assert.deepEqual(backendPayload.response_format.json_schema.schema.required, ["files", "implementationContract"]);
  assert.deepEqual(defaultPayload.response_format.json_schema.schema.required, ["files"]);
});

test("backend-scoped response validation rejects malformed implementation metadata and accepts null metadata", () => {
  const requested = [{ path: "backend/src/app.js", language: "javascript", purpose: "Backend app", dependencies: [], assetIds: [] }];
  const limits = getStagedGenerationLimits();
  const packageConfiguration = manifest().packageConfiguration;
  const file = { path: "backend/src/app.js", language: "javascript", content: "module.exports = {};" };
  const valid = validateStagedFileResponse(
    { files: [file], implementationContract: null },
    requested,
    limits,
    packageConfiguration,
    { allowImplementationContract: true },
  );
  assert.equal(valid.valid, true);
  assert.equal(valid.implementationContract, null);

  const invalid = validateStagedFileResponse(
    { files: [file], implementationContract: { version: 1, endpoints: [{ id: "bad" }] } },
    requested,
    limits,
    packageConfiguration,
    { allowImplementationContract: true },
  );
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.includes("INVALID_IMPLEMENTATION_CONTRACT"));
  assert.ok(invalid.implementationContractDiagnostics.length > 0);
});

test("backend staged assembly preserves implementation metadata across multiple batches", async () => {
  await withProvider(async () => {
    const stagedManifest = JSON.parse(JSON.stringify(manifest()));
    stagedManifest.files = stagedManifest.files.map((file) => file.path === "backend/src/app.js"
      ? { ...file, dependencies: ["backend/src/routes/contact.js"] }
      : file.path === "backend/src/routes/contact.js"
        ? file
        : file);
    stagedManifest.files.push(
      { path: "backend/src/routes/contact.js", language: "javascript", purpose: "Contact route", dependencies: ["backend/src/services/contact.js"], assetIds: [] },
      { path: "backend/src/services/contact.js", language: "javascript", purpose: "Contact service", dependencies: [], assetIds: [] },
    );
    const backendFiles = stagedManifest.files.filter((file) => file.path.startsWith("backend/"));
    let batchCount = 0;
    global.fetch = async (_url, options) => {
      batchCount += 1;
      const body = JSON.parse(options.body);
      const requested = requestedFilesFromBody(body);
      const includesRoute = requested.some((file) => file.path === "backend/src/routes/contact.js");
      return successResponse({
        files: requested.map(({ path, language }) => ({
          path,
          language,
          content: path === "backend/src/routes/contact.js"
            ? "const express = require('express'); const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));"
            : sourceByPath[path] || "module.exports = {};",
        })),
        implementationContract: includesRoute ? {
          version: 1,
          capabilities: [],
          endpoints: [{
            id: "contact-submit",
            path: "/api/contact",
            method: "POST",
            auth: "public",
            request: { contentType: null, fields: [] },
            success: { status: 200, fields: [] },
            errors: [],
            frontendConsumers: [],
            backendFiles: ["backend/src/routes/contact.js"],
            sourceFeature: "Contact form",
          }],
          models: [],
          environment: { frontend: [], server: [] },
          unresolved: [],
        } : null,
      });
    };
    const generationContext = context();
    const providerPayload = buildProviderPayload(generationContext, "gpt-4.1-mini");
    const result = await generateProjectStaged({
      context: generationContext,
      providerPayload,
      fileProviderPayload: providerPayload,
      generationId: "backend-contract-multi-batch",
      deadlineAt: Date.now() + 120_000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("backend-contract-multi-batch", 8),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(generationContext),
      stageScope: "backend",
      followUpScope: {
        manifest: stagedManifest,
        requestedFiles: backendFiles,
        requiresStageAManifest: false,
      },
    });
    assert.ok(batchCount >= 2);
    assert.equal(result.backendImplementationContractDeclarations.length, 1);
    assert.equal(result.backendImplementationContractDeclarations[0].endpoints[0].id, "contact-submit");
  });
});

test("manifest dependency normalization resolves relative, slash, and case variants to declared canonical paths", () => {
  const value = manifest();
  value.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = [".\\app.jsx"];
  const normalized = normalizeStagedManifest(value, context());
  assert.deepEqual(normalized.files.find((file) => file.path === "frontend/src/main.jsx").dependencies, ["frontend/src/App.jsx"]);
  assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
});

test("manifest dependency normalization resolves one unambiguous extensionless local path without correction", () => {
  const value = manifest();
  value.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./App"];
  const normalized = normalizeStagedManifest(value, context());
  assert.deepEqual(normalized.files.find((file) => file.path === "frontend/src/main.jsx").dependencies, ["frontend/src/App.jsx"]);
  assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
});

test("manifest dependency normalization follows a declared extensionless directory index", () => {
  const value = manifest();
  value.files.push({
    path: "frontend/src/components/index.jsx",
    language: "jsx",
    purpose: "Shared components",
    dependencies: [],
    assetIds: [],
  });
  value.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./components"];
  const normalized = normalizeStagedManifest(value, context());
  assert.deepEqual(normalized.files.find((file) => file.path === "frontend/src/main.jsx").dependencies, ["frontend/src/components/index.jsx"]);
  assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
});

test("ambiguous extensionless local dependencies remain blocking instead of guessing", () => {
  const value = manifest();
  value.files.push(
    { path: "frontend/src/App.js", language: "javascript", purpose: "Alternative app", dependencies: [], assetIds: [] },
    { path: "frontend/src/App.tsx", language: "tsx", purpose: "Alternative app", dependencies: [], assetIds: [] },
  );
  value.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./App"];
  const normalized = normalizeStagedManifest(value, context());
  assert.deepEqual(normalized.files.find((file) => file.path === "frontend/src/main.jsx").dependencies, ["frontend/src/App"]);
  const check = validateGenerationManifest(normalized, context(), getStagedGenerationLimits());
  assert.equal(check.valid, false);
  assert.ok(check.issues.includes("UNKNOWN_FILE_DEPENDENCY"));
});

test("manifest dependency normalization separates safely declared npm packages from local files", () => {
  const value = manifest();
  value.packageConfiguration.frontendDependencies = {
    react: "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.0.0",
    clsx: "^2.1.1",
    axios: "^1.7.0",
  };
  value.files.push(
    { path: "frontend/src/components/Header.jsx", language: "jsx", purpose: "Header", dependencies: [], assetIds: [] },
    { path: "frontend/src/components/Button.jsx", language: "jsx", purpose: "Button", dependencies: [], assetIds: [] },
    { path: "frontend/src/utils/helper.jsx", language: "jsx", purpose: "Helper", dependencies: [], assetIds: [] },
  );
  const header = value.files.find((file) => file.path === "frontend/src/components/Header.jsx");
  header.dependencies = ["react", "react-router-dom", "clsx", "axios", "@scope/package", "Button.jsx", "./Button.jsx", "../utils/helper.jsx", "frontend/src/components/Button.jsx", "backend/src/app.js"];

  const normalized = normalizeStagedManifest(value, context());
  assert.deepEqual(normalized.files.find((file) => file.path === "frontend/src/components/Header.jsx").dependencies, [
    "@scope/package",
    "frontend/src/components/Button.jsx",
    "frontend/src/components/Button.jsx",
    "frontend/src/utils/helper.jsx",
    "frontend/src/components/Button.jsx",
    "backend/src/app.js",
  ]);

  const check = validateGenerationManifest(normalized, context(), getStagedGenerationLimits());
  const unknownDependencies = check.diagnostics
    .filter((diagnostic) => diagnostic.code === "UNKNOWN_FILE_DEPENDENCY" && diagnostic.path === "frontend/src/components/Header.jsx")
    .map((diagnostic) => diagnostic.dependency);
  assert.deepEqual(unknownDependencies, ["@scope/package"]);
  assert.equal(check.issues.includes("UNKNOWN_FILE_DEPENDENCY"), true);

  header.dependencies = ["react", "react-router-dom", "clsx", "axios", "./Button.jsx", "../utils/helper.jsx"];
  const valid = normalizeStagedManifest(value, context());
  assert.equal(validateGenerationManifest(valid, context(), getStagedGenerationLimits()).valid, true);
  assert.deepEqual(valid.packageConfiguration.frontendDependencies, value.packageConfiguration.frontendDependencies);
});

test("Stage A dependency fixtures distinguish inventory errors, package edges, valid locals, cycles, and direction limits", () => {
  const check = (value) => validateGenerationManifest(normalizeStagedManifest(value, context()), context(), getStagedGenerationLimits());

  const undeclared = manifest();
  undeclared.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/Missing.jsx"];
  const undeclaredCheck = check(undeclared);
  assert.equal(undeclaredCheck.valid, false);
  assert.ok(undeclaredCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));

  const typo = manifest();
  typo.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/App.js"];
  const typoCheck = check(typo);
  assert.equal(typoCheck.valid, false);
  assert.ok(typoCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));

  const undeclaredPackage = manifest();
  undeclaredPackage.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["react-router-dom"];
  const undeclaredPackageCheck = check(undeclaredPackage);
  assert.equal(undeclaredPackageCheck.valid, false);
  assert.ok(undeclaredPackageCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));

  const declaredPackage = manifest();
  declaredPackage.packageConfiguration.frontendDependencies["react-router-dom"] = "^7.0.0";
  declaredPackage.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["react-router-dom"];
  const declaredPackageNormalized = normalizeStagedManifest(declaredPackage, context());
  assert.deepEqual(declaredPackageNormalized.files.find((file) => file.path === "frontend/src/main.jsx").dependencies, []);
  assert.equal(validateGenerationManifest(declaredPackageNormalized, context(), getStagedGenerationLimits()).valid, true);

  const validLocal = manifest();
  validLocal.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./App.jsx"];
  assert.equal(check(validLocal).valid, true);

  const reversed = manifest();
  reversed.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = [];
  reversed.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
  const reversedCheck = check(reversed);
  assert.equal(reversedCheck.valid, true, "existence validation cannot prove semantic import direction without source files");
  assert.equal(reversedCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"), false);

  const cyclic = manifest();
  cyclic.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/App.jsx"];
  cyclic.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
  const cyclicCheck = check(cyclic);
  assert.equal(cyclicCheck.valid, false);
  assert.ok(cyclicCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"));
});

test("undeclared or malformed npm-like manifest dependencies remain blocking", () => {
  const undeclared = manifest();
  undeclared.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["react-router-dom"];
  const undeclaredCheck = validateGenerationManifest(normalizeStagedManifest(undeclared, context()), context(), getStagedGenerationLimits());
  assert.ok(undeclaredCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));

  const malformed = manifest();
  malformed.packageConfiguration.frontendDependencies["react-router-dom"] = "file:../../outside";
  malformed.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["react-router-dom"];
  const malformedCheck = validateGenerationManifest(normalizeStagedManifest(malformed, context()), context(), getStagedGenerationLimits());
  assert.ok(malformedCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));
  assert.ok(malformedCheck.issues.includes("INVALID_PACKAGE_CONFIGURATION"));
});

test("unknown and cyclic manifest dependencies are reported without deleting edges", () => {
  const unknown = manifest();
  unknown.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./Missing.jsx"];
  const unknownNormalized = normalizeStagedManifest(unknown, context());
  assert.deepEqual(unknownNormalized.files.find((file) => file.path === "frontend/src/main.jsx").dependencies, ["frontend/src/Missing.jsx"]);
  const unknownCheck = validateGenerationManifest(unknownNormalized, context(), getStagedGenerationLimits());
  assert.ok(unknownCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));
  assert.equal(unknownCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"), false);

  const cyclic = manifest();
  cyclic.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
  const cyclicNormalized = normalizeStagedManifest(cyclic, context());
  const cyclicCheck = validateGenerationManifest(cyclicNormalized, context(), getStagedGenerationLimits());
  assert.ok(cyclicCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"));
  assert.deepEqual(cyclicCheck.diagnostics.find((item) => item.code === "CYCLIC_FILE_DEPENDENCIES").cyclePaths, ["frontend/src/main.jsx", "frontend/src/App.jsx"]);
  assert.deepEqual(cyclicCheck.diagnostics.find((item) => item.code === "CYCLIC_FILE_DEPENDENCIES").cycleEdges, [
    { from: "frontend/src/main.jsx", to: "frontend/src/App.jsx" },
    { from: "frontend/src/App.jsx", to: "frontend/src/main.jsx" },
  ]);
  assert.deepEqual(cyclicNormalized.files.find((file) => file.path === "frontend/src/App.jsx").dependencies, ["frontend/src/main.jsx"]);
});

test("manifest dependency validation distinguishes self, longer, and mixed cycles", () => {
  const self = manifest();
  self.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/App.jsx"];
  const selfCheck = validateGenerationManifest(normalizeStagedManifest(self, context()), context(), getStagedGenerationLimits());
  assert.ok(selfCheck.issues.includes("SELF_FILE_DEPENDENCY"));
  assert.ok(selfCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"));

  const longer = manifest();
  longer.files.push(
    { path: "frontend/src/A.jsx", language: "jsx", purpose: "A", dependencies: ["frontend/src/B.jsx"], assetIds: [] },
    { path: "frontend/src/B.jsx", language: "jsx", purpose: "B", dependencies: ["frontend/src/C.jsx"], assetIds: [] },
    { path: "frontend/src/C.jsx", language: "jsx", purpose: "C", dependencies: ["frontend/src/A.jsx"], assetIds: [] },
  );
  const longerCheck = validateGenerationManifest(normalizeStagedManifest(longer, context()), context(), getStagedGenerationLimits());
  const longerCycle = longerCheck.diagnostics.find((item) => item.code === "CYCLIC_FILE_DEPENDENCIES");
  assert.ok(longerCycle);
  assert.deepEqual(longerCycle.cyclePaths, ["frontend/src/A.jsx", "frontend/src/B.jsx", "frontend/src/C.jsx"]);

  const mixed = manifest();
  mixed.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/Missing.jsx", "frontend/src/App.jsx"];
  mixed.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
  const mixedCheck = validateGenerationManifest(normalizeStagedManifest(mixed, context()), context(), getStagedGenerationLimits());
  assert.ok(mixedCheck.issues.includes("UNKNOWN_FILE_DEPENDENCY"));
  assert.ok(mixedCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"));
  assert.ok(mixedCheck.diagnostics.find((item) => item.code === "CYCLIC_FILE_DEPENDENCIES").cyclePaths.includes("frontend/src/App.jsx"));
});

test("duplicate dependency references and valid shared entrypoint graphs do not create false cycles", () => {
  const duplicate = manifest();
  duplicate.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./App.jsx", "frontend/src/App.jsx"];
  const duplicateCheck = validateGenerationManifest(normalizeStagedManifest(duplicate, context()), context(), getStagedGenerationLimits());
  assert.equal(duplicateCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"), false);

  const valid = manifest();
  valid.files.push({ path: "frontend/src/shared.jsx", language: "jsx", purpose: "Shared view", dependencies: [], assetIds: [] });
  valid.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/shared.jsx"];
  valid.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/App.jsx", "frontend/src/shared.jsx"];
  valid.files.find((file) => file.path === "backend/src/server.js").dependencies = ["backend/src/app.js"];
  const validCheck = validateGenerationManifest(normalizeStagedManifest(valid, context()), context(), getStagedGenerationLimits());
  assert.equal(validCheck.issues.includes("CYCLIC_FILE_DEPENDENCIES"), false);
  assert.equal(validCheck.valid, true);
});

test("cycle diagnostics are bounded and optional layout metadata is not an unknown key", () => {
  const value = manifest();
  value.layoutIslands = { version: 1, islands: [] };
  value.unexpected = "ignored";
  const shape = summarizeManifestShape(value);
  assert.equal(shape.unknownKeyCount, 1);

  const cycle = manifest();
  cycle.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/App.jsx"];
  cycle.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
  const checked = validateGenerationManifest(normalizeStagedManifest(cycle, context()), context(), getStagedGenerationLimits());
  const diagnostic = checked.diagnostics.find((item) => item.code === "CYCLIC_FILE_DEPENDENCIES");
  assert.ok(JSON.stringify(diagnostic).length < 2000);
  assert.doesNotMatch(JSON.stringify(diagnostic), /source|prompt|secret|password/i);
});

test("manifest correction prompt includes actionable cycle members and edges", () => {
  const cycle = manifest();
  cycle.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["frontend/src/App.jsx"];
  cycle.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
  const checked = validateGenerationManifest(normalizeStagedManifest(cycle, context()), context(), getStagedGenerationLimits());
  const payload = makeStagedManifestRepairPayload(
    { model: "gpt-4.1-mini", messages: createProviderMessages(context()) },
    cycle,
    checked.diagnostics,
    getStagedGenerationLimits(),
    context(),
  );
  const text = payload.messages.map((message) => Array.isArray(message.content)
    ? message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
    : String(message.content || "")).join("\n");
  assert.match(text, /CYCLIC_FILE_DEPENDENCIES/);
  assert.match(text, /frontend\/src\/main\.jsx/);
  assert.match(text, /frontend\/src\/App\.jsx/);
});

test("manifest diagnostics identify invalid entries, unresolved dependencies, and missing canonical paths together", () => {
  const invalid = manifest();
  invalid.files[2].dependencies = ["frontend/src/Missing.jsx"];
  invalid.files[6] = {
    path: "backend/src/unknown.bin",
    language: "javascript",
    purpose: "Unsupported replacement",
    dependencies: [],
    assetIds: [],
    extra: true,
  };
  const checked = validateGenerationManifest(invalid, context(), getStagedGenerationLimits());
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("INVALID_MANIFEST_FILE"));
  assert.ok(checked.issues.includes("UNKNOWN_FILE_DEPENDENCY"));
  assert.ok(checked.issues.includes("REQUIRED_FILE_MISSING"));
  const diagnostics = JSON.stringify(checked.diagnostics);
  assert.match(diagnostics, /backend\/src\/unknown\.bin/);
  assert.match(diagnostics, /frontend\/src\/Missing\.jsx/);
  assert.match(diagnostics, /backend\/src\/app\.js/);
});

test("staged manifest accepts one supported TypeScript variant per entrypoint group", () => {
  const value = manifest();
  const replacements = {
    "frontend/src/main.jsx": ["frontend/src/main.tsx", "tsx"],
    "frontend/src/App.jsx": ["frontend/src/App.tsx", "tsx"],
    "backend/src/server.js": ["backend/src/server.ts", "typescript"],
    "backend/src/app.js": ["backend/src/app.ts", "typescript"],
  };
  value.files = value.files.map((file) => {
    const replacement = replacements[file.path];
    if (!replacement) return file;
    const dependencies = file.dependencies.map((dependency) => replacements[dependency]?.[0] || dependency);
    return { ...file, path: replacement[0], language: replacement[1], dependencies };
  });
  value.project.entrypoints = { frontend: "frontend/src/main.tsx", backend: "backend/src/server.ts" };
  const normalized = normalizeStagedManifest(value, context());
  assert.equal(validateGenerationManifest(normalized, context(), getStagedGenerationLimits()).valid, true);
});

test("manifest correction payload includes precise path and dependency guidance", () => {
  const invalid = manifest();
  invalid.files[2].dependencies = ["frontend/src/Missing.jsx"];
  invalid.files[6] = { path: "backend/src/unknown.bin", language: "javascript", purpose: "Bad", dependencies: [], assetIds: [], extra: true };
  const checked = validateGenerationManifest(invalid, context(), getStagedGenerationLimits());
  const payload = makeStagedManifestRepairPayload(
    { model: "gpt-4.1-mini", messages: createProviderMessages(context()) },
    invalid,
    checked.diagnostics,
    getStagedGenerationLimits(),
    context(),
  );
  const text = payload.messages.map((message) => Array.isArray(message.content)
    ? message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
    : String(message.content || "")).join("\n");
  assert.match(text, /backend\/src\/unknown\.bin/);
  assert.match(text, /frontend\/src\/Missing\.jsx/);
  assert.match(text, /backend\/src\/app\.js/);
  assert.match(text, /project-relative POSIX paths/);
  assert.match(text, /including extension and case/);
  assert.match(text, /DEPENDENCY PREFLIGHT CHECKLIST/);
  assert.match(text, /do not use package names, import specifiers, extensionless paths/i);
  assert.match(text, /NPM imports such as react, react-router-dom, clsx, and axios belong in packageConfiguration\.frontendDependencies/i);
});

test("combined invalid manifest failure is bounded and reports all precise correction findings", async () => {
  await withProvider(async () => {
    const invalid = manifest();
    invalid.files[2].dependencies = ["frontend/src/Missing.jsx"];
    invalid.files[6] = { path: "backend/src/unknown.bin", language: "javascript", purpose: "Bad", dependencies: [], assetIds: [], extra: true };
    let calls = 0;
    let repairText = "";
    global.fetch = async (_url, options) => {
      calls += 1;
      if (calls === 1) return limitedResponse();
      const body = JSON.parse(options.body);
      const latestUser = body.messages.filter((message) => message.role === "user").at(-1);
      repairText = Array.isArray(latestUser?.content)
        ? latestUser.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
        : String(latestUser?.content || "");
      if (repairText.includes("Correct this Stage A manifest")) return successResponse(invalid);
      if (body.messages.find((message) => message.role === "system")?.content.includes("Stage A manifest response only")) return successResponse(invalid);
      throw new Error("unexpected provider request");
    };
    await assert.rejects(
      generateProject(context(), { generationId: "combined-manifest-failure" }),
      (error) => {
        assert.equal(error.code, "GENERATION_MANIFEST_INVALID");
        const dependencyDiagnostic = error.validationDiagnostics.find((item) => item.code === "UNKNOWN_FILE_DEPENDENCY");
        assert.deepEqual(dependencyDiagnostic, {
          code: "UNKNOWN_FILE_DEPENDENCY",
          file: null,
          line: null,
          column: null,
          message: null,
          path: "frontend/src/main.jsx",
          dependency: "frontend/src/Missing.jsx",
          reason: "Each dependency must exactly match another declared file path, including its extension and case after safe normalization.",
        });
        assert.deepEqual(error.affectedFiles.includes("frontend/src/main.jsx"), true);
        assert.equal(JSON.stringify(error.validationDiagnostics).includes("prompt"), false);
        return true;
      },
    );
    assert.equal(calls, 3);
    assert.match(repairText, /INVALID_MANIFEST_FILE/);
    assert.match(repairText, /UNKNOWN_FILE_DEPENDENCY/);
    assert.match(repairText, /REQUIRED_FILE_MISSING/);
    assert.match(repairText, /backend\/src\/unknown\.bin/);
    assert.match(repairText, /frontend\/src\/Missing\.jsx/);
    assert.match(repairText, /backend\/src\/app\.js/);
  });
});

test("one bounded manifest correction repairs all three reported findings before file generation", async () => {
  await withProvider(async () => {
    const design = visualContext();
    const invalid = manifest();
    invalid.designProfiles = [];
    invalid.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["./Missing.jsx"];
    invalid.files.find((file) => file.path === "frontend/src/App.jsx").dependencies = ["frontend/src/main.jsx"];
    const corrected = manifest();
    corrected.designProfiles = [validDesignProfile()];
    let calls = 0;
    let observedRepairFindings = false;
    let observedRepairProfileContext = false;
    const diagnostics = [];
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") diagnostics.push(JSON.parse(value));
    };
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system")?.content || "";
      const user = body.messages.filter((message) => message.role === "user").at(-1);
      const userText = Array.isArray(user?.content) ? user.content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(user?.content || "");
      if (calls === 1) return limitedResponse();
      if (userText.includes("Correct this Stage A manifest")) {
        observedRepairFindings = userText.includes("INVALID_DESIGN_PROFILES")
          && userText.includes("UNKNOWN_FILE_DEPENDENCY")
          && !userText.includes("CYCLIC_FILE_DEPENDENCIES");
        const serializedMessages = JSON.stringify(body.messages);
        observedRepairProfileContext = serializedMessages.includes("reference-cafe") && serializedMessages.includes("required observational fields");
        return successResponse(corrected);
      }
      if (system.includes("Stage A manifest response only")) return successResponse(invalid);
      if (system.includes("visual design fidelity reviewer")) return successResponse({ substantialMismatch: false, issues: [], score: 95 });
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const result = await generateProject(design, { generationId: "manifest-bounded-repair" });
    assert.equal(result.generatedFiles.length, 10);
    assert.equal(observedRepairFindings, true, "repair prompt includes all exact validator findings");
    assert.equal(observedRepairProfileContext, true, "repair prompt retains the expected visual profile contract");
    const workflow = diagnostics.find((event) => event.scope === "staged-file-workflow");
    assert.deepEqual(workflow.manifestCorrectionIssueCodes.sort(), ["INVALID_DESIGN_PROFILES", "UNKNOWN_FILE_DEPENDENCY"]);
    assert.equal(calls, 7); // initial + manifest + one repair + 3 file batches + advisory review
  });
});

test("manifest correction separates npm dependencies from local file prerequisites before file generation", async () => {
  await withProvider(async () => {
    const invalid = manifest();
    delete invalid.packageConfiguration.frontendDependencies.react;
    invalid.files.find((file) => file.path === "frontend/src/main.jsx").dependencies = ["react"];
    const corrected = manifest();
    let calls = 0;
    let fileGenerationCalls = 0;
    let correctionPrompt = "";
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      const system = body.messages.find((message) => message.role === "system")?.content || "";
      const latestUser = body.messages.filter((message) => message.role === "user").at(-1);
      const userText = Array.isArray(latestUser?.content)
        ? latestUser.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
        : String(latestUser?.content || "");
      if (userText.includes("Correct this Stage A manifest")) {
        correctionPrompt = userText;
        return successResponse(corrected);
      }
      if (system.includes("Stage A manifest response only")) return successResponse(invalid);
      fileGenerationCalls += 1;
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };

    const result = await generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "manifest-package-correction",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("manifest-package-correction", 24),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(context()),
    });

    assert.match(correctionPrompt, /react/);
    assert.match(correctionPrompt, /NPM imports such as react, react-router-dom, clsx, and axios belong in packageConfiguration\.frontendDependencies/i);
    assert.match(correctionPrompt, /File-level dependencies are local project-file prerequisites only/i);
    assert.match(correctionPrompt, /remove those package names from files\[\]\.dependencies/i);
    assert.equal(fileGenerationCalls, 3);
    assert.equal(calls, 5);
    assert.equal(result.files.length, 10);
    assert.equal(result.files.find((file) => file.path === "frontend/src/main.jsx").content, sourceByPath["frontend/src/main.jsx"]);
  });
});

test("invalid provider manifests log issue codes and shape without user content", async () => {
  await withProvider(async () => {
    let calls = 0;
    const logs = [];
    console.error = (...args) => logs.push(args.join(" "));
    global.fetch = async (_url, options) => {
      calls += 1;
      if (calls === 1) return limitedResponse();
      const body = JSON.parse(options.body);
      if (body.messages.find((message) => message.role === "system").content.includes("Stage A manifest response only")) {
        const invalid = manifest();
        invalid.files[0].language = "jsx";
        return successResponse(invalid);
      }
      throw new Error("unexpected file generation call");
    };
    await assert.rejects(generateProject({ ...context(), project: { prompt: "private user requirement" } }, { generationId: "manifest-diagnostic" }), (error) =>
      error.code === "GENERATION_MANIFEST_INVALID");
    const logged = logs.join("\n");
    assert.match(logged, /UNSUPPORTED_MANIFEST_FILE_TYPE/);
    assert.match(logged, /responseShape/);
    assert.doesNotMatch(logged, /private user requirement|frontend\/src\/App\.jsx|Cafe/);
    assert.equal(calls, 3);
  });
});

test("staged manifest must assign selected renderable assets to a file", () => {
  const selectedContext = contentAssetContext();
  const unassigned = validateGenerationManifest(manifest(), selectedContext, getStagedGenerationLimits());
  assert.ok(unassigned.issues.includes("REQUIRED_CONTENT_ASSET_UNASSIGNED"));
  const assignedManifest = manifest();
  assignedManifest.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["hero-photo"];
  const assigned = validateGenerationManifest(assignedManifest, selectedContext, getStagedGenerationLimits());
  assert.equal(assigned.valid, true);
});

test("staged manifests reject design references as renderable file assets", () => {
  const design = visualContext();
  design.assetManifest = [{
    assetId: "reference-cafe",
    purpose: "design-reference",
    trustedReference: "https://res.cloudinary.com/example/image/upload/reference-cafe.png",
  }];
  const value = manifest();
  value.designProfiles = [validDesignProfile()];
  value.files.find((file) => file.path === "frontend/src/App.jsx").assetIds = ["reference-cafe"];

  const checked = validateGenerationManifest(value, design, getStagedGenerationLimits());
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("INVALID_FILE_ASSETS"));
  assert.ok(checked.diagnostics.some((diagnostic) => diagnostic.code === "INVALID_FILE_ASSETS"
    && /design references.*planning inputs/i.test(diagnostic.reason)));
});

function manifestWithAssetOwners(assetEntries, extraFiles = []) {
  const value = manifest();
  value.files.push(...extraFiles);
  for (const [path, assetIds] of Object.entries(assetEntries)) {
    const file = value.files.find((item) => item.path === path);
    if (file) file.assetIds = assetIds;
  }
  return value;
}

function purposeAssetContext(assetEntries, pages = ["Home", "Portfolio"]) {
  const assetManifest = assetEntries.map((asset) => ({
    trustedReference: `https://res.cloudinary.com/demo/${asset.assetId}.jpg`,
    content: "image-input",
    ...asset,
  }));
  return {
    ...context(),
    requirements: { pages },
    assetManifest,
    visualReferences: assetManifest.map((asset) => ({
      assetId: asset.assetId,
      role: "content-asset",
      purpose: asset.purpose,
      placement: asset.placement,
      label: asset.filename,
      url: "data:image/jpeg;base64,dGVzdA==",
    })),
  };
}

test("purpose-aware ownership accepts a gallery asset on a relevant portfolio page", () => {
  const value = manifestWithAssetOwners(
    { "frontend/src/pages/Portfolio.jsx": ["gallery-1"] },
    [{ path: "frontend/src/pages/Portfolio.jsx", language: "jsx", purpose: "Portfolio gallery page", dependencies: [], assetIds: [] }],
  );
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "gallery-1", filename: "work.jpg", purpose: "portfolio-gallery", placement: "gallery" },
  ]), getStagedGenerationLimits());
  assert.equal(checked.valid, true);
  assert.equal(checked.assetAssignmentDiagnostics[0].status, "compatible");
});

test("staged manifests reject asset-bearing files without ownership before Stage B", async () => {
  await withProvider(async () => {
    const assetId = "hero-photo";
    const stagedContext = {
      ...context(),
      assetManifest: [{
        assetId,
        filename: "hero.jpg",
        purpose: "background",
        placement: "hero",
        trustedReference: "https://res.cloudinary.com/demo/hero.jpg",
        content: "image-input",
      }],
    };
    const invalidManifest = manifest();
    invalidManifest.visualSpecification.pages = [invalidManifest.visualSpecification.pages[0]];
    invalidManifest.visualSpecification.hero.page = "Home";
    invalidManifest.pageOwnership = [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }];
    invalidManifest.files.push({
      path: "frontend/src/styles.css",
      language: "css",
      purpose: "Hero background stylesheet",
      dependencies: [],
      assetIds: [assetId],
    });
    let calls = 0;
    let stageBCalls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      if (body.response_format?.json_schema?.name === "devpilot_staged_file_batch") stageBCalls += 1;
      return successResponse(invalidManifest);
    };

    await assert.rejects(generateProjectStaged({
      context: stagedContext,
      providerPayload: buildProviderPayload(stagedContext, "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "asset-owner-required-before-stage-b",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("asset-owner-required-before-stage-b", 24),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(stagedContext),
    }), (error) => error.code === "GENERATION_DESIGN_PLAN_INVALID"
      && error.issueCodes.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));
    assert.equal(calls, 2); // initial manifest plus the existing bounded correction
    assert.equal(stageBCalls, 0);
  });
});

test("asset-bearing shared stylesheets require explicit shared ownership", () => {
  const assetId = "hero-photo";
  const stagedContext = {
    ...context(),
    assetManifest: [{
      assetId,
      filename: "hero.jpg",
      purpose: "background",
      placement: "hero",
      trustedReference: "https://res.cloudinary.com/demo/hero.jpg",
      content: "image-input",
    }],
  };
  const value = manifest();
  value.visualSpecification.pages = [value.visualSpecification.pages[0]];
  value.visualSpecification.hero.page = "Home";
  value.visualSpecification.media = [{
    page: "Home",
    sectionId: "hero",
    needed: true,
    purpose: "Establish the hero visual",
    subject: "The supplied hero image",
    placement: "Hero background treatment",
    aspectRatio: "16:9",
    assetId,
    assetPurpose: "background",
    worksWithoutPhotography: false,
  }];
  value.pageOwnership = [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }];
  value.files.push({
    path: "frontend/src/styles.css",
    language: "css",
    purpose: "Hero background stylesheet",
    dependencies: [],
    assetIds: [assetId],
  });
  value.pageOwnership.push({ path: "frontend/src/styles.css", role: "shared", pages: ["Home"] });
  const checked = validateGenerationManifest(value, stagedContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(checked.valid, true);
});

test("explicit media page ownership resolves page renderers and shared stylesheets without purpose-token matching", () => {
  const homeAsset = {
    assetId: "home-hero",
    filename: "home.jpg",
    purpose: "content-image",
    placement: "hero",
    trustedReference: "https://res.cloudinary.com/demo/home.jpg",
    content: "image-input",
  };
  const portfolioAsset = {
    assetId: "portfolio-work",
    filename: "portfolio.jpg",
    purpose: "content-image",
    placement: "gallery",
    trustedReference: "https://res.cloudinary.com/demo/portfolio.jpg",
    content: "image-input",
  };
  const stagedContext = {
    ...context(),
    requirements: { pages: ["Home", "Portfolio", "Contact"], devices: ["Desktop", "Tablet", "Mobile"] },
    assetManifest: [homeAsset, portfolioAsset],
  };
  const value = manifest();
  value.visualSpecification.pages = ["Home", "Portfolio", "Contact"].map((page) => ({
    page,
    sections: [{ id: "hero", purpose: `${page} lead`, layout: "Editorial composition", content: "Heading and media", treatment: "Clear hierarchy" }],
  }));
  value.visualSpecification.hero.page = "Home";
  value.visualSpecification.media = [
    { page: "Home", sectionId: "hero", needed: true, purpose: "Home lead", subject: "Home image", placement: "Hero media", aspectRatio: "4:3", assetId: homeAsset.assetId, assetPurpose: homeAsset.purpose, worksWithoutPhotography: false },
    { page: "Portfolio", sectionId: "hero", needed: true, purpose: "Portfolio work", subject: "Portfolio image", placement: "Gallery media", aspectRatio: "4:3", assetId: portfolioAsset.assetId, assetPurpose: portfolioAsset.purpose, worksWithoutPhotography: false },
  ];
  value.files = [
    ...value.files.map((file) => file.path === "frontend/src/App.jsx"
      ? { ...file, purpose: "Application shell", dependencies: ["frontend/src/pages/Home.jsx", "frontend/src/pages/Portfolio.jsx", "frontend/src/pages/Contact.jsx"] }
      : file),
    { path: "frontend/src/pages/Home.jsx", language: "jsx", purpose: "Page renderer", dependencies: [], assetIds: [homeAsset.assetId] },
    { path: "frontend/src/pages/Portfolio.jsx", language: "jsx", purpose: "Page renderer", dependencies: [], assetIds: [portfolioAsset.assetId] },
    { path: "frontend/src/pages/Contact.jsx", language: "jsx", purpose: "Page renderer", dependencies: [], assetIds: [] },
    { path: "frontend/src/styles.css", language: "css", purpose: "Shared stylesheet", dependencies: [], assetIds: [homeAsset.assetId, portfolioAsset.assetId] },
  ];
  value.pageOwnership = [
    { path: "frontend/src/App.jsx", role: "shared", pages: ["Home", "Portfolio", "Contact"] },
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/Portfolio.jsx", role: "page", pages: ["Portfolio"] },
    { path: "frontend/src/pages/Contact.jsx", role: "page", pages: ["Contact"] },
    { path: "frontend/src/styles.css", role: "shared", pages: ["Home", "Portfolio", "Contact"] },
  ];

  const original = JSON.parse(JSON.stringify(value));
  original.pageOwnership = original.pageOwnership.filter((entry) => entry.path !== "frontend/src/styles.css");
  const normalizedOriginal = normalizeStagedManifest(original, stagedContext);
  const rejected = validateGenerationManifest(normalizedOriginal, stagedContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(rejected.valid, false);
  assert.ok(rejected.issues.includes("MISSING_DESIGN_PLAN_OWNERSHIP"));

  const normalizedValue = normalizeStagedManifest(value, stagedContext);
  assert.deepEqual(normalizedValue.visualSpecification.media.map(({ assetId, page, sectionId }) => ({ assetId, page, sectionId })), [
    { assetId: homeAsset.assetId, page: "Home", sectionId: "hero" },
    { assetId: portfolioAsset.assetId, page: "Portfolio", sectionId: "hero" },
  ]);
  const checked = validateGenerationManifest(normalizedValue, stagedContext, getStagedGenerationLimits(), { requireDesignPlan: true });
  assert.equal(checked.valid, true);
  assert.deepEqual(checked.assetAssignmentDiagnostics.filter((item) => item.status === "compatible").map((item) => item.assetId), [homeAsset.assetId, portfolioAsset.assetId]);
  assert.deepEqual(checked.assetAssignmentDiagnostics.map((item) => item.explicitMediaAssignments
    .map(({ page, sectionId }) => ({ page, sectionId }))), [
    [{ page: "Home", sectionId: "hero" }],
    [{ page: "Portfolio", sectionId: "hero" }],
  ]);
});

test("explicit media ownership accepts a shared renderer but excludes unrelated page candidates", () => {
  const reference = "https://res.cloudinary.com/demo/shared.jpg";
  const asset = { assetId: "shared-media", filename: "shared.jpg", purpose: "content-image", placement: "hero", trustedReference: reference, content: "image-input" };
  const base = {
    assetManifest: [asset],
    visualSpecification: {
      media: [{ assetId: asset.assetId, page: "Home", sectionId: "hero" }],
    },
    pageOwnership: [
      { path: "frontend/src/components/SharedHero.jsx", role: "shared", pages: ["Home", "Portfolio"] },
      { path: "frontend/src/components/PortfolioCard.jsx", role: "page", pages: ["Portfolio"] },
    ],
  };
  const manifestFiles = [
    { path: "frontend/src/components/SharedHero.jsx", purpose: "Hero media renderer", assetIds: [asset.assetId], dependencies: [] },
    { path: "frontend/src/components/PortfolioCard.jsx", purpose: "Reusable renderer", assetIds: [], dependencies: [] },
  ];
  const accepted = assessManifestAssetOwnership({ ...base, files: manifestFiles }, { assetManifest: base.assetManifest });
  assert.equal(accepted.diagnostics.length, 1);
  assert.equal(accepted.diagnostics[0].status, "compatible");

  const wrongPage = assessManifestAssetOwnership({
    ...base,
    files: [{ ...manifestFiles[1], assetIds: [asset.assetId] }, { ...manifestFiles[0], assetIds: [] }],
  }, { assetManifest: base.assetManifest });
  assert.equal(wrongPage.diagnostics[0].status, "mismatch");
  assert.equal(wrongPage.diagnostics[0].mismatchClassification, "no-semantic-owner-match");
  assert.deepEqual(wrongPage.diagnostics[0].candidateFiles, ["frontend/src/components/SharedHero.jsx"]);

  const wrongPageWithoutAlternative = assessManifestAssetOwnership({
    ...base,
    files: [{ ...manifestFiles[1], assetIds: [asset.assetId] }],
  }, { assetManifest: base.assetManifest });
  assert.equal(wrongPageWithoutAlternative.diagnostics[0].status, "mismatch");
  assert.deepEqual(wrongPageWithoutAlternative.diagnostics[0].candidateFiles, []);
});

test("staged ownership requires explicit media assignments instead of generic page candidates", () => {
  const value = manifestWithAssetOwners({ "frontend/src/pages/Services.jsx": ["portfolio-asset"] }, [
    { path: "frontend/src/pages/Services.jsx", language: "jsx", purpose: "Services page", dependencies: [], assetIds: [] },
  ]);
  value.visualSpecification = validVisualSpecification({ assetId: "portfolio-asset", assetPurpose: "portfolio-gallery" });
  value.visualSpecification.media = [];
  value.pageOwnership = [
    { path: "frontend/src/pages/Services.jsx", role: "page", pages: ["Services"] },
  ];
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "portfolio-asset", purpose: "portfolio-gallery", trustedReference: "https://example.com/portfolio.png" },
  ]), getStagedGenerationLimits(), { requireDesignPlan: true });
  const diagnostic = checked.assetAssignmentDiagnostics.find((item) => item.assetId === "portfolio-asset");
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("CONTENT_ASSET_OWNER_MISMATCH"));
  assert.equal(diagnostic.mismatchClassification, "missing-explicit-media-assignment");
  assert.deepEqual(diagnostic.candidateFiles, []);
});

test("asset diagnostics preserve ownership and source-usage failure codes", () => {
  const asset = {
    assetId: "hero-photo",
    filename: "hero.jpg",
    trustedReference: "https://res.cloudinary.com/demo/hero.jpg",
    purpose: "background",
    content: "image-input",
  };
  const contextWithAsset = { ...context(), assetManifest: [asset] };
  const generatedStylesheet = [{ path: "frontend/src/styles.css", content: ".hero { color: red; }" }];
  const propagation = {
    ownershipRequired: true,
    manifestFiles: [{ path: "frontend/src/styles.css", dependencies: [], assetIds: [asset.assetId] }],
    pageOwnership: [{ path: "frontend/src/styles.css", role: "shared", pages: ["Home"] }],
  };

  const ownershipDiagnostics = buildContentAssetUsageDiagnostics(contextWithAsset, generatedStylesheet, {
    ...propagation,
    pageOwnership: [],
  });
  assert.equal(ownershipDiagnostics[0].sourceRecognized, false);
  assert.equal(ownershipDiagnostics[0].validationCode, "ASSET_OWNERSHIP_UNRESOLVED");

  const sourceDiagnostics = buildContentAssetUsageDiagnostics(contextWithAsset, generatedStylesheet, propagation);
  assert.equal(sourceDiagnostics[0].sourceRecognized, false);
  assert.equal(sourceDiagnostics[0].validationCode, "ASSET_NOT_USED");
});

test("asset-bearing shared stylesheet usage remains valid with exact trusted CSS URL", () => {
  const asset = {
    assetId: "hero-photo",
    filename: "hero.jpg",
    trustedReference: "https://res.cloudinary.com/demo/hero.jpg",
    purpose: "background",
    content: "image-input",
  };
  assert.doesNotThrow(() => validateSelectedAssetUsage({ assetManifest: [asset] }, [{
    path: "frontend/src/styles.css",
    content: `.hero { background-image: url("${asset.trustedReference}"); }`,
  }], {
    ownershipRequired: true,
    manifestFiles: [{ path: "frontend/src/styles.css", dependencies: [], assetIds: [asset.assetId] }],
    pageOwnership: [{ path: "frontend/src/styles.css", role: "shared", pages: ["Home", "Portfolio"] }],
  }));
});

test("purpose-aware ownership rejects a gallery asset assigned only to an unrelated application shell", () => {
  const value = manifestWithAssetOwners(
    { "frontend/src/App.jsx": ["gallery-1"] },
    [{ path: "frontend/src/pages/Portfolio.jsx", language: "jsx", purpose: "Portfolio page", dependencies: [], assetIds: [] }],
  );
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "gallery-1", filename: "work.jpg", purpose: "portfolio-gallery", placement: "gallery" },
  ]), getStagedGenerationLimits());
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("CONTENT_ASSET_OWNER_MISMATCH"));
  const diagnostic = checked.diagnostics.find((item) => item.code === "CONTENT_ASSET_OWNER_MISMATCH");
  assert.deepEqual(diagnostic.candidateFiles, ["frontend/src/pages/Portfolio.jsx"]);
  assert.equal(diagnostic.mismatchClassification, "no-semantic-owner-match");
  assert.equal(diagnostic.assignedFileRoles[0].classifiedFileRole, "application-shell");
  assert.equal(diagnostic.assignedFileRoles[0].ownershipScope, "shared");
});

test("asset ownership mismatch diagnostics expose safe assignment evidence without raw purpose text", () => {
  const events = [];
  const detail = {
    assetId: "gallery-opaque-1",
    status: "mismatch",
    assignedFiles: ["frontend/src/App.jsx"],
    assignedFileRoles: [{ path: "frontend/src/App.jsx", classifiedFileRole: "application-shell", declaredOwnershipRole: "shared", ownershipScope: "shared", declaredPageCount: 2 }],
    explicitMediaAssignments: [{ page: "Portfolio", sectionId: "hero", needed: true }],
    candidateFiles: ["frontend/src/pages/Portfolio.jsx"],
    mismatchClassification: "no-semantic-owner-match",
    purpose: "private user purpose must not be logged",
    placement: "private placement must not be logged",
  };
  logStagedAssetOwnershipDiagnostics({ assetAssignmentDiagnostics: [detail] }, {
    generationId: "asset-diagnostic-test",
    phase: "staged-manifest",
    diagnosticSink: { record: (event) => events.push(event) },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].assetId, "gallery-opaque-1");
  assert.deepEqual(events[0].assignedFiles, ["frontend/src/App.jsx"]);
  assert.deepEqual(events[0].assignedFileRoles, detail.assignedFileRoles);
  assert.deepEqual(events[0].explicitMediaAssignments, detail.explicitMediaAssignments);
  assert.equal(events[0].mismatchClassification, "no-semantic-owner-match");
  assert.equal(JSON.stringify(events).includes("private user purpose"), false);
  assert.equal(JSON.stringify(events).includes("private placement"), false);
});

test("asset ownership diagnostic fields remain bounded and sanitized", () => {
  const events = [];
  logStagedAssetOwnershipDiagnostics({ assetAssignmentDiagnostics: [{
    assetId: "safe-asset",
    status: "mismatch",
    assignedFiles: ["frontend/src/App.jsx"],
    assignedFileRoles: [{
      path: "frontend/src/App.jsx\nnot-a-second-path",
      classifiedFileRole: "untrusted-role",
      declaredOwnershipRole: "untrusted-role",
      ownershipScope: "untrusted-scope",
      declaredPageCount: 999999,
    }],
    explicitMediaAssignments: [{
      page: `Portfolio https://example.com/${"x".repeat(300)}`,
      sectionId: "section http://example.com/private-section",
      needed: true,
    }, {
      page: "Gallery data:image/png;base64,private-image",
      sectionId: "thumbnail blob:https://example.com/private-thumbnail",
      needed: false,
    }],
    candidateFiles: ["frontend/src/pages/Portfolio.jsx"],
    mismatchClassification: "no-semantic-owner-match",
  }] }, {
    generationId: "asset-diagnostic-sanitization-test",
    phase: "staged-manifest",
    diagnosticSink: { record: (event) => events.push(event) },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].assignedFileRoles[0].path, "[invalid-path]");
  assert.equal(events[0].assignedFileRoles[0].classifiedFileRole, "unknown");
  assert.equal(events[0].assignedFileRoles[0].ownershipScope, "unmapped");
  assert.equal(events[0].assignedFileRoles[0].declaredPageCount, 100);
  assert.equal(events[0].explicitMediaAssignments[0].page, "Portfolio [redacted-url]");
  assert.equal(events[0].explicitMediaAssignments[0].sectionId, "section [redacted-url]");
  assert.equal(events[0].explicitMediaAssignments[1].page, "Gallery [redacted-url]");
  assert.equal(events[0].explicitMediaAssignments[1].sectionId, "thumbnail [redacted-url]");
  assert.equal(JSON.stringify(events).includes("private-section"), false);
  assert.equal(JSON.stringify(events).includes("private-image"), false);
  assert.equal(JSON.stringify(events).includes("private-thumbnail"), false);
});

test("ownership diagnostics resolve manifest paths case-insensitively", () => {
  const value = manifestWithAssetOwners({ "frontend/src/App.jsx": ["image-1"] });
  value.pageOwnership = [{ path: "FRONTEND\\SRC\\APP.JSX", role: "shared", pages: ["Home", "Portfolio"] }];
  const result = assessManifestAssetOwnership(value, purposeAssetContext([
    { assetId: "image-1", filename: "hero.jpg", purpose: "background", placement: "hero" },
  ]));
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0].assignedFileRoles[0].ownershipScope, "shared");
  assert.notEqual(result.diagnostics[0].assignedFileRoles[0].ownershipScope, "unmapped");
});

test("purpose-aware ownership accepts product and background assets on matching renderers", () => {
  const value = manifestWithAssetOwners({
    "frontend/src/components/ProductCard.jsx": ["product-1"],
    "frontend/src/components/Hero.jsx": ["background-1"],
  }, [
    { path: "frontend/src/components/ProductCard.jsx", language: "jsx", purpose: "Product content card", dependencies: [], assetIds: [] },
    { path: "frontend/src/components/Hero.jsx", language: "jsx", purpose: "Hero background component", dependencies: [], assetIds: [] },
  ]);
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "product-1", filename: "product.jpg", purpose: "product", placement: "product" },
    { assetId: "background-1", filename: "hero.jpg", purpose: "background", placement: "hero" },
  ]), getStagedGenerationLimits());
  assert.equal(checked.valid, true);
  assert.deepEqual(checked.assetAssignmentDiagnostics.map((item) => item.status), ["compatible", "compatible"]);
});

test("App.jsx remains valid when it is the only plausible single-page renderer", () => {
  const value = manifestWithAssetOwners({ "frontend/src/App.jsx": ["image-1"] });
  value.files.find((file) => file.path === "frontend/src/App.jsx").purpose = "Application shell";
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "image-1", filename: "hero.jpg", purpose: "background", placement: "hero" },
  ], ["Home"]), getStagedGenerationLimits());
  assert.equal(checked.valid, true);
  assert.equal(checked.assetAssignmentDiagnostics[0].status, "inconclusive");
});

test("multiple assets may share one semantically compatible gallery renderer", () => {
  const value = manifestWithAssetOwners(
    { "frontend/src/components/PortfolioGallery.jsx": ["gallery-1", "gallery-2"] },
    [{ path: "frontend/src/components/PortfolioGallery.jsx", language: "jsx", purpose: "Portfolio gallery component", dependencies: [], assetIds: [] }],
  );
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "gallery-1", filename: "one.jpg", purpose: "gallery", placement: "gallery" },
    { assetId: "gallery-2", filename: "two.jpg", purpose: "gallery", placement: "gallery" },
  ]), getStagedGenerationLimits());
  assert.equal(checked.valid, true);
  assert.deepEqual(checked.assetAssignmentDiagnostics.map((item) => item.compatibleFiles), [
    ["frontend/src/components/PortfolioGallery.jsx"],
    ["frontend/src/components/PortfolioGallery.jsx"],
  ]);
});

test("ambiguous ownership remains non-blocking and is reported as inconclusive", () => {
  const value = manifestWithAssetOwners({ "frontend/src/App.jsx": ["image-1"] });
  const checked = validateGenerationManifest(value, purposeAssetContext([
    { assetId: "image-1", filename: "image.jpg", purpose: "other", placement: "ai", instructions: "Use where appropriate" },
  ]), getStagedGenerationLimits());
  assert.equal(checked.valid, true);
  assert.equal(checked.assetAssignmentDiagnostics[0].status, "inconclusive");
  assert.equal(checked.issues.includes("CONTENT_ASSET_OWNER_MISMATCH"), false);
});

test("manifest correction explains ownership mismatches without adding a retry", () => {
  const value = manifestWithAssetOwners(
    { "frontend/src/App.jsx": ["gallery-1"] },
    [{ path: "frontend/src/pages/Portfolio.jsx", language: "jsx", purpose: "Portfolio page", dependencies: [], assetIds: [] }],
  );
  const assetContext = purposeAssetContext([
    { assetId: "gallery-1", filename: "work.jpg", purpose: "portfolio-gallery", placement: "gallery" },
  ]);
  const checked = validateGenerationManifest(value, assetContext, getStagedGenerationLimits());
  const payload = makeStagedManifestRepairPayload(
    buildProviderPayload(assetContext, "gpt-4.1-mini"),
    value,
    checked.diagnostics,
    getStagedGenerationLimits(),
    assetContext,
  );
  const serialized = JSON.stringify(payload.messages);
  assert.match(serialized, /CONTENT_ASSET_OWNER_MISMATCH/);
  assert.match(serialized, /frontend\/src\/pages\/Portfolio\.jsx/);
  assert.match(serialized, /do not assign every asset to App\.jsx/i);
});

test("file-generation calls receive the assigned trusted URL and relevant image input", () => {
  const trustedReference = "https://res.cloudinary.com/demo/image/upload/v1/hero.jpg";
  const payload = {
    model: "gpt-4.1-mini",
    messages: [
      { role: "system", content: "Return only one JSON object matching schemaVersion 1 and this shape: {\"schemaVersion\":1}." },
      { role: "user", content: [{ type: "text", text: "project requirements" }, { type: "text", text: "ASSET IMAGE 1: referenceId=asset-123; Hero; purpose=content-image. The next image part is the actual image input." }, { type: "image_url", image_url: { url: "data:image/png;base64,dGVzdA==" } }] },
    ],
  };
  const requested = [{ path: "frontend/src/App.jsx", language: "jsx", purpose: "Hero", dependencies: [], assetIds: ["asset-123"] }];
  const manifestValue = manifest();
  const result = makeStagedFilePayload(payload, manifestValue, requested, [], new Map([[
    "asset-123", { label: "ASSET IMAGE 1: referenceId=asset-123", image: { type: "image_url", image_url: { url: "data:image/png;base64,dGVzdA==" } } },
  ]]), getStagedGenerationLimits(), false, [{ assetId: "asset-123", purpose: "content-image", trustedReference }]);
  const serialized = JSON.stringify(result.messages);
  assert.ok(serialized.includes(trustedReference));
  assert.ok(serialized.includes("requestedAssets"));
  assert.ok(serialized.includes('"type":"image_url"'));
  assert.ok(serialized.includes("exact trustedReference URL"));
});

test("staged limits are configurable but cannot exceed canonical schema bounds", () => {
  const old = Object.fromEntries(["GENERATION_STAGED_MAX_FILES", "GENERATION_STAGED_MAX_CALLS", "GENERATION_STAGED_BATCH_SIZE", "GENERATION_STAGED_MAX_FILE_BYTES", "GENERATION_STAGED_MAX_TOTAL_BYTES"].map((name) => [name, process.env[name]]));
  process.env.GENERATION_STAGED_MAX_FILES = "24";
  process.env.GENERATION_STAGED_MAX_CALLS = "18";
  process.env.GENERATION_STAGED_BATCH_SIZE = "3";
  process.env.GENERATION_STAGED_MAX_FILE_BYTES = "32000";
  process.env.GENERATION_STAGED_MAX_TOTAL_BYTES = "500000";
  try {
    assert.deepEqual(getStagedGenerationLimits(), { maxFiles: 24, maxCalls: 18, batchSize: 3, maxFileBytes: 32000, maxTotalBytes: 500000 });
    process.env.GENERATION_STAGED_MAX_FILES = "1000";
    assert.equal(getStagedGenerationLimits().maxFiles, 32);
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("a provider-call budget exhaustion stops staged generation before another request", async () => {
  await withProvider(async () => {
    const previous = process.env.GENERATION_STAGED_MAX_CALLS;
    process.env.GENERATION_STAGED_MAX_CALLS = "3";
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      if (calls === 1) return limitedResponse();
      if (body.messages.find((message) => message.role === "system").content.includes("Stage A manifest response only")) return successResponse(manifest());
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    try {
      await assert.rejects(generateProject(context(), { generationId: "staged-call-budget" }), (error) => error.code === "GENERATION_CALL_LIMIT_EXCEEDED");
      assert.equal(calls, 3);
    } finally {
      if (previous === undefined) delete process.env.GENERATION_STAGED_MAX_CALLS;
      else process.env.GENERATION_STAGED_MAX_CALLS = previous;
    }
  });
});

test("cancellation during a staged file request stops subsequent batches", async () => {
  await withProvider(async () => {
    const controller = new AbortController();
    let calls = 0;
    global.fetch = async (_url, options) => {
      calls += 1;
      const body = JSON.parse(options.body);
      if (calls === 1) return limitedResponse();
      if (body.messages.find((message) => message.role === "system").content.includes("Stage A manifest response only")) return successResponse(manifest());
      controller.abort();
      const error = new Error("cancelled");
      error.name = "AbortError";
      throw error;
    };
    await assert.rejects(generateProject(context(), {
      generationId: "staged-cancel", signal: controller.signal,
    }), (error) => error.code === "GENERATION_CANCELLED");
    assert.equal(calls, 3);
  });
});

test("staged file responses enforce the per-file byte limit immediately", () => {
  const requested = [{ path: "frontend/src/App.jsx", language: "jsx" }];
  const response = { files: [{ ...requested[0], content: "x".repeat(16) }] };
  const result = validateStagedFileResponse(response, requested, { maxFileBytes: 8 });
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes("STAGED_FILE_SIZE_EXCEEDED"));
});

test("staged file rejection diagnostics identify missing, unexpected, and malformed batch entries without exposing content", () => {
  const requested = [
    { path: "frontend/src/App.jsx", language: "jsx" },
    { path: "frontend/src/style.css", language: "css" },
  ];
  const response = {
    files: [
      { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() {}", explanation: "must not be logged" },
      { path: "frontend/src/Unrequested.jsx", language: "jsx", content: "export default null;" },
      { path: "frontend/src/AnotherUnrequested.jsx", language: "jsx", content: "export default null;" },
    ],
  };
  const diagnostics = describeStagedFileResponse(response, requested);
  assert.equal(diagnostics.requestedCount, 2);
  assert.equal(diagnostics.returnedCount, 3);
  assert.deepEqual(diagnostics.missingFiles, ["frontend/src/style.css"]);
  assert.deepEqual(diagnostics.unexpectedFiles, ["frontend/src/Unrequested.jsx", "frontend/src/AnotherUnrequested.jsx"]);
  assert.deepEqual(diagnostics.duplicatedFiles, []);
  assert.deepEqual(diagnostics.invalidEntryIndexes, [0]);
  assert.equal(JSON.stringify(diagnostics).includes("must not be logged"), false);
  const checked = validateStagedFileResponse(response, requested, { maxFileBytes: 4096 });
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("FILE_BATCH_COUNT_MISMATCH"));
  assert.ok(checked.issues.includes("INVALID_FILE_RESPONSE"));
  assert.ok(checked.issues.includes("UNEXPECTED_OR_DUPLICATE_FILE"));
});

test("staged file rejection diagnostics identify duplicated paths separately", () => {
  const requested = [{ path: "frontend/src/App.jsx", language: "jsx" }];
  const response = {
    files: [
      { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() { return null; }" },
      { path: "frontend/src/App.jsx", language: "jsx", content: "export default function App() { return <main />; }" },
    ],
  };
  const diagnostics = describeStagedFileResponse(response, requested);
  assert.deepEqual(diagnostics.duplicatedFiles, ["frontend/src/App.jsx"]);
  const checked = validateStagedFileResponse(response, requested, { maxFileBytes: 4096 });
  assert.equal(checked.valid, false);
  assert.ok(checked.issues.includes("FILE_BATCH_COUNT_MISMATCH"));
  assert.ok(checked.issues.includes("UNEXPECTED_OR_DUPLICATE_FILE"));
});

test("semantically invalid Stage B responses end with one terminal failure diagnostic", async () => {
  await withProvider(async () => {
    const previousInfo = console.info;
    const diagnostics = [];
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") diagnostics.push(JSON.parse(value));
    };
    const stageManifest = manifest();
    const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
    const generationId = "staged-semantic-validation-failure";
    global.fetch = async () => successResponse({ files: [] });
    try {
      await assert.rejects(generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt: Date.now() + 270000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
        followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
      }), (error) => error.code === "STAGED_FILE_INVALID" && error.providerErrorCategory === "validation_error");
    } finally {
      console.info = previousInfo;
    }
    const ends = diagnostics.filter((event) => event.scope === "staged-file-request" && event.event === "end");
    assert.equal(ends.length, 1);
    assert.equal(ends[0].outcome, "failure");
    assert.equal(ends[0].normalizedErrorCategory, "validation_error");
  });
});

test("a parseable malformed five-entry Stage B batch is rejected without semantic retry", async () => {
  await withProvider(async () => {
    const stageManifest = manifest();
    const requestedFiles = stageManifest.files.slice(0, 4);
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      return successResponse({
        files: [
          { path: requestedFiles[0].path, language: requestedFiles[0].language, content: sourceByPath[requestedFiles[0].path] },
          null,
          "not-a-file-entry",
          { path: requestedFiles[2].path },
          { path: requestedFiles[3].path, language: requestedFiles[3].language, content: sourceByPath[requestedFiles[3].path], extra: "rejected" },
        ],
      });
    };
    await assert.rejects(generateProjectStaged({
      context: context(),
      providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
      apiKey: "test-only",
      generationId: "strict-stage-b-malformed-five-entry-batch",
      deadlineAt: Date.now() + 270000,
      signal: new AbortController().signal,
      callBudget: createProviderCallBudget("strict-stage-b-malformed-five-entry-batch", 24),
      limits: getStagedGenerationLimits(),
      downstreamReserve: createDownstreamReservePolicy(context()),
      followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
    }), (error) => error.code === "STAGED_FILE_INVALID"
      && error.issueCodes.includes("FILE_BATCH_COUNT_MISMATCH")
      && error.issueCodes.includes("INVALID_FILE_RESPONSE"));
    assert.equal(calls, 1);
  });
});

test("valid Stage B responses end with one terminal success diagnostic after validation", async () => {
  await withProvider(async () => {
    const previousInfo = console.info;
    const diagnostics = [];
    console.info = (label, value) => {
      if (label === "Generation diagnostic:") diagnostics.push(JSON.parse(value));
    };
    const stageManifest = manifest();
    const requestedFiles = [stageManifest.files.find((file) => file.path === "frontend/src/App.jsx")];
    const generationId = "staged-semantic-validation-success";
    global.fetch = async (_url, options) => {
      const requested = requestedFilesFromBody(JSON.parse(options.body));
      return successResponse({ files: requested.map(({ path, language }) => ({
        path,
        language,
        content: sourceByPath[path],
      })) });
    };
    try {
      const result = await generateProjectStaged({
        context: context(),
        providerPayload: buildProviderPayload(context(), "gpt-4.1-mini"),
        apiKey: "test-only",
        generationId,
        deadlineAt: Date.now() + 270000,
        signal: new AbortController().signal,
        callBudget: createProviderCallBudget(generationId, 24),
        limits: getStagedGenerationLimits(),
        downstreamReserve: createDownstreamReservePolicy(context()),
        followUpScope: { manifest: stageManifest, requestedFiles, requiresStageAManifest: false },
      });
      assert.deepEqual(result.files.map((file) => file.path), ["frontend/src/App.jsx"]);
    } finally {
      console.info = previousInfo;
    }
    const ends = diagnostics.filter((event) => event.scope === "staged-file-request" && event.event === "end");
    assert.equal(ends.length, 1);
    assert.equal(ends[0].outcome, "success");
    assert.equal(ends[0].normalizedErrorCategory, null);
  });
});

test("staged package files must match the manifest dependency contract", () => {
  const requested = [{ path: "frontend/package.json", language: "json" }];
  const response = { files: [{ ...requested[0], content: JSON.stringify({
    name: "cafe", version: "1.0.0", dependencies: { react: "^18.0.0" },
  }) }] };
  const result = validateStagedFileResponse(response, requested, { maxFileBytes: 4096 }, manifest().packageConfiguration);
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes("PACKAGE_CONFIGURATION_MISMATCH"));
});

test("staged package validation permits safe build metadata while keeping runtime dependencies exact", () => {
  const requested = [{ path: "frontend/package.json", language: "json" }];
  const valid = validateStagedFileResponse({ files: [{ ...requested[0], content: JSON.stringify({
    name: "cafe", version: "1.0.0",
    dependencies: manifest().packageConfiguration.frontendDependencies,
    devDependencies: { vite: "^6.0.0", "@vitejs/plugin-react": "^5.0.0" },
  }) }] }, requested, { maxFileBytes: 4096 }, manifest().packageConfiguration);
  assert.equal(valid.valid, true);

  const unsafe = validateStagedFileResponse({ files: [{ ...requested[0], content: JSON.stringify({
    name: "cafe", version: "1.0.0",
    dependencies: manifest().packageConfiguration.frontendDependencies,
    devDependencies: { vite: "file:../../outside" },
  }) }] }, requested, { maxFileBytes: 4096 }, manifest().packageConfiguration);
  assert.equal(unsafe.valid, false);
  assert.ok(unsafe.issues.includes("PACKAGE_CONFIGURATION_MISMATCH"));
});

test("staged JSON files are parsed before they are accepted", () => {
  const requested = [{ path: "frontend/package.json", language: "json" }];
  const result = validateStagedFileResponse({ files: [{ ...requested[0], content: "{\"incomplete\":" }] }, requested, { maxFileBytes: 4096 });
  assert.equal(result.valid, false);
  assert.ok(result.issues.includes("INVALID_JSON_FILE"));
});

test("backend packages can seed sample data without relaxing dependency or command checks", () => {
  const config = manifest().packageConfiguration;
  function check(command, side = "backend", dependencies = config[side + "Dependencies"]) {
    const requested = [{ path: side + "/package.json", language: "json" }];
    const content = JSON.stringify({ name: "store", version: "1.0.0", dependencies, scripts: { seed: command } });
    return validateStagedFileResponse({ files: [{ ...requested[0], content }] }, requested, { maxFileBytes: 4096 }, config);
  }

  const seed = "node --env-file-if-exists=../.env src/seed.js";
  assert.equal(check(seed).valid, true);
  assert.equal(check("node src/seed.js").valid, true);
  assert.equal(check(seed, "frontend").valid, false);
  assert.equal(check(seed, "backend", { express: "^4.0.0" }).valid, false);
  for (const command of ["node ../seed.js", "node src/seed.js && other", "node src/other.js", "node -e bad", "node src/seed.js --force"]) {
    const result = check(command);
    assert.equal(result.valid, false);
    assert.ok(result.issues.includes("PACKAGE_CONFIGURATION_MISMATCH"));
    assert.equal(result.packageDiagnostics[0].path, "backend/package.json");
    assert.match(result.packageDiagnostics[0].reason, /UNSAFE_SCRIPT_NAME/);
    assert.ok(!JSON.stringify(result.packageDiagnostics).includes(command));
  }
});

test("split a context module and a full batch of React consumers without changing file order", () => {
  const paths = ["context/StoreContext.jsx", "components/Shell.jsx", "components/ProductCard.jsx", "components/CommercePanel.jsx"];
  const files = paths.map((path, index) => ({
    path: "frontend/src/" + path,
    dependencies: index ? ["frontend/src/context/StoreContext.jsx"] : [],
    language: "jsx",
  }));
  const batches = planStagedFileBatches(files, 4);
  assert.deepEqual(batches.map((batch) => batch.length), [2, 2]);
  assert.deepEqual(batches.flat(), files);
  assert.deepEqual(planStagedFileBatches(files, 2), batches);
});

test("hosted continuation revalidates the saved prefix and never regenerates successful batches", async () => {
  await withProvider(async () => {
    const brief = { ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] } };
    const stages = [];
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      if (body.messages[0].content.includes("Stage A manifest response only")) {
        stages.push("manifest");
        return successResponse(manifest());
      }
      const requested = requestedFilesFromBody(body);
      stages.push(requested.map((file) => file.path).join(","));
      return successResponse({ files: requested.map(({ path, language }) => ({ path, language, content: sourceByPath[path] })) });
    };
    const stop = new Error("next request");
    let previous = null;
    const run = (input = brief) => generateProject(input, {
      generationId: "bounded-step-" + stages.length,
      continuation: { previous, pause(state) { previous = JSON.parse(JSON.stringify(state)); throw stop; } },
    });
    for (let index = 0; index < 4; index++) {
      await assert.rejects(run(), (error) => error === stop);
      assert.equal(stages.length, index + 1);
      assert.equal(previous.calls, index + 1);
      assert.equal(previous.groups.length, index);
    }
    await assert.rejects(run({ ...brief, persona: "different" }), /brief changed/);
    const file = previous.groups[0][0];
    const saved = file.path;
    file.path = "../outside";
    await assert.rejects(run(), /revalidation/);
    file.path = saved;
    const original = file.content;
    file.content = 'const API_KEY = "unsafe-test-value";';
    await assert.rejects(run(), /revalidation/);
    file.content = original;
    const result = await run();
    assert.equal(result.projectName, "Cafe");
    assert.equal(stages.length, 4);
    assert.equal(new Set(stages).size, 4);
  });
});

test("hosted batch content failures retry once with a clean request and count both attempts", async () => {
  await withProvider(async () => {
    const brief = { ...context(), requirements: { pages: ["Home"], devices: ["Desktop", "Mobile"] } };
    const stop = new Error("step");
    let previous = null;
    let attempts = 0;
    global.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      if (body.messages[0].content.includes("Stage A manifest response only")) return successResponse(manifest());
      attempts++;
      assert.ok(!options.body.includes("forbidden-test-string"));
      const requested = requestedFilesFromBody(body);
      return successResponse({ files: requested.map(({ path, language }) => ({
        path, language, content: sourceByPath[path] + '\nconst API_KEY = "forbidden-test-string";',
      })) });
    };
    const run = () => generateProject(brief, {
      continuation: { previous, pause(state) { previous = JSON.parse(JSON.stringify(state)); throw stop; } },
    });
    await assert.rejects(run(), (error) => error === stop);
    await assert.rejects(run(), (error) => error === stop);
    assert.equal(previous.retry, true);
    assert.equal(previous.calls, 2);
    assert.deepEqual(previous.groups, []);
    assert.ok(!JSON.stringify(previous).includes("forbidden-test-string"));
    await assert.rejects(run(), { code: "STAGED_FILE_INVALID" });
    assert.equal(attempts, 2);
  });
});

test("exhausted credit is actionable and never retried like a temporary 429", async () => {
  await withProvider(async () => {
    let calls = 0;
    global.fetch = async () => {
      calls++;
      return { status: 429, ok: false, headers: new Headers(), json: async () => ({error:{code:"credit_balance_exhausted"}}),
        text: async () => JSON.stringify({error:{code:"credit_balance_exhausted"}}) };
    };
    await assert.rejects(generateProject(context()), {code:"PROVIDER_QUOTA_EXHAUSTED"});
    assert.equal(calls, 1);
  });
});
