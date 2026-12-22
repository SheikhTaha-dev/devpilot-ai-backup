const assert = require("node:assert/strict");
const test = require("node:test");
const { appendFrontendBackendIntegrationAdvisories, appendFeatureObligationEvidence, collectFeatureObligationEvidence, applyQualityRepairPatch, createProviderMessages, buildColorRequirementContract, buildResponsiveDeviceContract, followUpAffectsBackendIntegration, generateProject, getRepairRelevantFiles, makeQualityRepairPayload, mergeFollowUpFileUpdates, normalizeManifestDesignProfiles, PROJECT_PROFILE_CONTRACT, repairCandidateOnce, STAGED_MANIFEST_OUTPUT_TOKENS, validateCandidate, validateDesignProfiles } = require("../src/services/projectGenerationService");
const { buildGenerationPlan, generationPlanRequiresBackend } = require("../src/generation/planning/generationPlan");
const { collectFrontendRenderedCompositionEvidence, validateFrontendQuality } = require("../src/generation/validators/frontendQualityValidator");
const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");

function generatedProject({ styled = false } = {}) {
  return {
    schemaVersion: 1,
    project: {
      name: "Restaurant",
      summary: "A responsive restaurant website.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    files: [
      { path: "frontend/package.json", language: "json", content: '{"name":"restaurant","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}' },
      { path: "frontend/index.html", language: "html", content: '<!doctype html><html><body><div id="root"></div></body></html>' },
      { path: "frontend/src/main.jsx", language: "jsx", content: `import App from "./App.jsx"; ${styled ? 'import "./style.css";' : ""} createRoot(document.getElementById("root")).render(<App />);` },
      { path: "frontend/src/App.jsx", language: "jsx", content: 'export default function App() { return <><nav><ul><li><a href="/">Menu</a></li></ul></nav><main><h1>Restaurant</h1></main></>; }' },
      { path: "frontend/src/style.css", language: "css", content: styled ? "nav { display:flex; gap:1rem; } nav ul { list-style:none; margin:0; padding:0; } a { color:#222; text-decoration:none; } @media (max-width:600px) { nav { flex-wrap:wrap; } }" : ".unused { color:red; }" },
      { path: "backend/package.json", language: "json", content: '{"name":"restaurant-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}' },
      { path: "backend/src/server.js", language: "javascript", content: "const app = require('./app'); app.listen(3000);" },
      { path: "backend/src/app.js", language: "javascript", content: "module.exports = require('express')();" },
      { path: "README.md", language: "markdown", content: "# Restaurant" },
      { path: ".gitignore", language: "text", content: "node_modules" },
      { path: ".env.example", language: "text", content: "MONGODB_URI=your_mongodb_uri_here" },
    ],
  };
}

function enableSupportedRouteTree(candidate) {
  const packageFile = candidate.files.find((file) => file.path === "frontend/package.json");
  const packageJson = JSON.parse(packageFile.content);
  packageJson.dependencies["react-router-dom"] = "^7.0.0";
  packageFile.content = JSON.stringify(packageJson);
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./style.css"; createRoot(document.getElementById("root")).render(<App />);';
  return candidate;
}

function integrationProject({
  frontendRequests = [{ method: "GET", path: "/api/events" }],
  backendRoutes = [{ method: "GET", path: "/events" }],
  absenceUnsafe = false,
} = {}) {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./style.css"; createRoot(document.getElementById("root")).render(<App />);';
  const handlers = frontendRequests.map((request, index) => `const handle${index} = () => fetch(${JSON.stringify(request.path)}${request.method === "GET" ? "" : `, { method: ${JSON.stringify(request.method)} }`});`).join(" ");
  const buttons = frontendRequests.map((request, index) => `<button onClick={handle${index}}>${request.method}</button>`).join("");
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `export default function App(){ ${handlers} return <main>${buttons || "<h1>Ready</h1>"}</main>; }`;
  candidate.files.find((file) => file.path === "backend/src/server.js").content = `const express = require("express"); const events = require("./routes/events"); ${absenceUnsafe ? 'const registration = require("./register");' : ""} const app = express(); app.use("/api", events); app.listen(3000); module.exports = app;`;
  candidate.files.push({
    path: "backend/src/routes/events.js",
    language: "javascript",
    content: `const express = require("express"); const router = express.Router(); ${backendRoutes.map((route) => `router.${route.method.toLowerCase()}(${JSON.stringify(route.path)}, (req, res) => res.json({ ok: true }));`).join(" ")} module.exports = router;`,
  });
  candidate.files.push({
    path: "backend/src/models/Event.js",
    language: "javascript",
    content: 'const mongoose = require("mongoose"); module.exports = mongoose.model("Event", {});',
  });
  if (absenceUnsafe) {
    candidate.files.push({ path: "backend/src/register.js", language: "javascript", content: "module.exports = true;" });
  }
  return candidate;
}

function mockProviderResponse(project) {
  return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(project) } }] }) };
}

function mockRepairResponse(project) {
  const files = project.files.filter((file) => ["frontend/src/main.jsx", "frontend/src/App.jsx", "frontend/src/style.css"].includes(file.path))
    .map(({ path, content }) => ({ path, content }));
  return mockProviderResponse({ files });
}

function globalTokenRepairFixture() {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  const visualSpecification = visualSpecificationFixture();
  visualSpecification.pages = [
    { page: "Home", sections: [{ id: "home", purpose: "Welcome visitors", layout: "Reading column", content: "Restaurant overview", treatment: "Warm editorial lead" }] },
    { page: "About", sections: [{ id: "about", purpose: "Explain the restaurant", layout: "Reading column", content: "Story and values", treatment: "Warm editorial narrative" }] },
  ];
  candidate.visualSpecification = visualSpecification;
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import { Routes, Route } from "react-router-dom";
import Home from "./pages/Home.jsx";
import About from "./pages/About.jsx";
export default function App() {
  return <main><Routes><Route path="/" element={<Home />} /><Route path="/about" element={<About />} /></Routes></main>;
}`;
  candidate.files.push(
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: 'import "./home.css"; export default function Home(){return <main className="home-page"><h1>Home</h1><p>Welcome to the restaurant.</p></main>}' },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: 'import "./about.css"; export default function About(){return <main className="about-page"><h1>About</h1><p>Our story and values.</p></main>}' },
    { path: "frontend/src/pages/home.css", language: "css", content: ":root { --site-primary: #e11d48; } .home-page { color: var(--site-primary); }" },
    { path: "frontend/src/pages/about.css", language: "css", content: ":root { --site-primary: #2563eb; } .about-page { color: var(--site-primary); }" },
  );
  return candidate;
}

function targetedRepairResponse(candidate, paths) {
  return mockProviderResponse({
    files: paths.map((path) => {
      const file = candidate.files.find((entry) => entry.path === path);
      return { path, content: file.content };
    }),
  });
}

function visualSpecificationFixture() {
  return {
    version: 1,
    siteIdentity: { category: "Restaurant", audience: "Local diners", visualDirection: "Warm editorial dining experience", designCharacter: "Welcoming and refined" },
    designSystem: {
      colors: { primary: "Saved primary", secondary: "Saved secondary", background: "Warm neutral", surface: "White" },
      typography: "Display headings and readable body text",
      spacing: "Generous section rhythm",
      layout: "Fluid responsive grids",
      componentPatterns: ["Menu cards"],
      visualMotifs: ["Fine dividers"],
    },
    pages: [{ page: "Home", sections: [{ id: "hero", purpose: "Introduce the restaurant", layout: "Split layout", content: "Headline and booking action", treatment: "Warm high-contrast lead" }] }],
    hero: { page: "Home", layout: "Split layout", hierarchy: "Heading, proof, CTA", cta: "Book a table", visualTreatment: "Typography-led", mediaType: "typography-led", worksWithoutPhotography: true },
    media: [],
    motion: { hover: "Subtle emphasis", focus: "Visible focus rings", transitions: "Short fades", entrance: "Optional reveal", scroll: "No essential effect", navigation: "Responsive menu states", interactions: "Immediate feedback", reducedMotion: "Disable nonessential movement" },
  };
}

function featureObligationPlan({ pages = ["Search"], features = ["Search"] } = {}) {
  return buildGenerationPlan({
    project: { prompt: "Build a useful project with server-side search over indexed records for the requested audience." },
    requirements: {
      projectType: "Application",
      targetAudience: "People using the application",
      pages,
      features,
      devices: ["Desktop", "Mobile"],
    },
  });
}

function featureObligationEvidenceFixture(plan, {
  request = null,
  requestResult = null,
  pageAssociations = "default",
  backendAbsenceComplete = true,
  frontendComplete = true,
  frontendAmbiguities = [],
} = {}) {
  const page = plan.pages[0];
  const filePath = "frontend/src/pages/Search.jsx";
  const associations = pageAssociations === "default" ? [{
    pageId: page.id,
    pageName: page.name,
    filePaths: [filePath],
    confidence: "proven",
    components: [{ filePath, renderedName: "Search", componentName: "Search", identityStatus: "resolved" }],
  }] : pageAssociations;
  const frontendRequest = request || {
    method: "GET",
    path: "/api/search",
    filePath,
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
    handlerType: "named",
    sourceType: "fetch",
    line: 4,
  };
  return {
    renderedCompositionEvidence: {
      complete: frontendComplete,
      pageAssociations: associations,
      ambiguities: frontendAmbiguities,
    },
    integrationEvidence: {
      frontend: { requests: request ? [frontendRequest] : [], ambiguities: frontendAmbiguities },
      backend: { absenceComplete: backendAbsenceComplete },
      results: request ? [{
        status: requestResult || "matched",
        request: frontendRequest,
        matchedRoutes: requestResult === "matched" ? [{ method: "GET", path: "/api/search", routeFile: "backend/src/routes/search.js", mountFiles: ["backend/src/app.js"] }] : undefined,
        candidateRoutes: requestResult === "missing" ? [] : undefined,
      }] : [],
    },
    backendCapabilityEvidence: {
      capabilityStatuses: [
        { capability: "search", status: requestResult === "matched" ? "matched" : "inconclusive" },
        { capability: "data-persistence", status: "matched" },
      ],
    },
  };
}

test("validateCandidate normalizes blocking and advisory findings without mutating the candidate", () => {
  const validCandidate = generatedProject({ styled: true });
  const original = JSON.stringify(validCandidate);
  const valid = validateCandidate(validCandidate, { requirements: {}, existingGeneratedFiles: [] });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.blockingIssues, []);
  assert.deepEqual(valid.advisoryIssues, []);
  assert.deepEqual(valid.affectedFiles, []);
  assert.equal(JSON.stringify(validCandidate), original);

  const qualityCandidate = generatedProject();
  const quality = validateCandidate(qualityCandidate, { requirements: {} });
  assert.equal(quality.valid, false);
  assert.ok(quality.blockingIssues.some((issue) => issue.code === "UNSTYLED_NAVIGATION"));

  const classBasedCandidate = generatedProject();
  classBasedCandidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);';
  classBasedCandidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App() { return <main className="pageShell"><h1>Restaurant</h1></main>; }';
  const classBased = validateCandidate(classBasedCandidate, { requirements: {} });
  assert.equal(classBased.valid, false);
  assert.ok(classBased.blockingIssues.some((issue) => issue.code === "UNSTYLED_CLASS_BASED_LAYOUT" && issue.path === "frontend/src/App.jsx"));

  const affectedCandidate = generatedProject({ styled: true });
  affectedCandidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import Missing from "./Missing.jsx"; export default function App() { return <Missing />; }';
  const affected = validateCandidate(affectedCandidate, { requirements: {} });
  assert.ok(affected.affectedFiles.includes("frontend/src/App.jsx"));

  const structuralCandidate = generatedProject({ styled: true });
  structuralCandidate.files = structuralCandidate.files.filter((file) => file.path !== "backend/package.json");
  const structural = validateCandidate(structuralCandidate, { requirements: {} });
  assert.equal(structural.valid, false);
  assert.ok(structural.blockingIssues.some((issue) => issue.code === "MISSING_REQUIRED_FILE"));

  const layoutCandidate = generatedProject({ styled: true });
  layoutCandidate.layoutIslands = { version: 2, islands: [] };
  const layout = validateCandidate(layoutCandidate, { requirements: {} });
  assert.ok(layout.blockingIssues.some((issue) => issue.code === "INVALID_LAYOUT_ISLANDS_SCHEMA"));

  const advisory = validateCandidate(validCandidate, { requirements: {} }, {
    inspirationReview: { substantialMismatch: true, visualIssues: ["spacing differs"] },
  });
  assert.equal(advisory.valid, true);
  assert.equal(advisory.blockingIssues.length, 0);
  assert.ok(advisory.advisoryIssues.some((issue) => issue.code === "INSPIRATION_FIDELITY_MISMATCH"));

  const originality = validateCandidate(validCandidate, { requirements: {} }, {
    inspirationReview: { originalityViolation: true, originalityIssues: ["copied heading"] },
  });
  assert.equal(originality.valid, false);
  assert.ok(originality.blockingIssues.some((issue) => issue.code === "INSPIRATION_ORIGINALITY_VIOLATION"));
});

test("initial whole-project validation blocks a multi-page candidate without page evidence", () => {
  const candidate = generatedProject({ styled: true });
  const validation = validateCandidate(candidate, {
    requirements: { pages: ["Home", "About"] },
  }, {
    initialWholeProject: true,
  });

  assert.equal(validation.valid, false);
  assert.ok(validation.blockingIssues.some((issue) => issue.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"));
});

test("final candidate validation blocks an unbound reachable JSX component without rejecting valid component bindings", () => {
  const missingComponent = generatedProject({ styled: true });
  missingComponent.files.find((file) => file.path === "frontend/src/App.jsx").content = "export default function App() { return <main><MissingPanel /></main>; }";

  const missingValidation = validateCandidate(missingComponent, { requirements: {} });
  assert.equal(missingValidation.valid, false);
  assert.ok(missingValidation.blockingIssues.some((issue) => issue.code === "UNRESOLVED_JSX_COMPONENT"
    && issue.path === "frontend/src/App.jsx"
    && issue.componentName === "MissingPanel"));

  const validBindings = generatedProject({ styled: true });
  validBindings.files.find((file) => file.path === "frontend/src/App.jsx").content = `
    import { Suspense } from "react";
    function Panel() { return <section>Ready</section>; }
    function Slot({ Component }) { return <Component />; }
    export default function App() {
      return <main><Suspense fallback={null}><Slot Component={Panel} /></Suspense></main>;
    }
  `;

  const validValidation = validateCandidate(validBindings, { requirements: {} });
  assert.equal(validValidation.valid, true);
  assert.equal(validValidation.blockingIssues.some((issue) => issue.code === "UNRESOLVED_JSX_COMPONENT"), false);
});

test("final validation preserves explicit staged page ownership in passive rendered provenance", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./style.css"; createRoot(document.getElementById("root")).render(<App />);';
  const context = {
    requirements: {},
    generationPlan: { pages: [{ id: "page-home", name: "Home" }] },
  };
  const validation = validateCandidate(candidate, context, {
    assetPropagation: {
      pageOwnership: [
        { path: "frontend/src/App.jsx", role: "page", pages: ["Home"] },
        { path: "frontend/src/style.css", role: "shared", pages: ["Home"] },
      ],
    },
  });

  assert.equal(validation.valid, true);
  assert.equal(validation.frontendRenderedCompositionEvidence.ownership.status, "proven");
  assert.deepEqual(validation.frontendRenderedCompositionEvidence.ownership.entries, [
    {
      filePath: "frontend/src/App.jsx",
      role: "page",
      pageNames: ["Home"],
      pageIds: ["page-home"],
      pagePairs: [{ pageName: "Home", pageId: "page-home" }],
      rendered: true,
      confidence: "proven",
    },
    {
      filePath: "frontend/src/style.css",
      role: "shared",
      pageNames: ["Home"],
      pageIds: ["page-home"],
      pagePairs: [{ pageName: "Home", pageId: "page-home" }],
      rendered: false,
      confidence: "proven",
    },
  ]);
  assert.deepEqual(validation.frontendRenderedCompositionEvidence.pageAssociations, [{
    pageId: "page-home",
    pageName: "Home",
    filePaths: ["frontend/src/App.jsx"],
    confidence: "proven",
    components: [{ name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" }],
  }]);
  assert.equal(validation.frontendRenderedCompositionEvidence.pageAssociations.some((entry) => entry.filePaths.includes("frontend/src/style.css")), false);

  const wholeProjectValidation = validateCandidate(candidate, context);
  assert.equal(wholeProjectValidation.frontendRenderedCompositionEvidence.ownership.status, "unresolved");
  assert.equal(wholeProjectValidation.frontendRenderedCompositionEvidence.pageAssociations.length, 0);
});

test("final validation uses candidate page ownership when integrated options omit it", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./style.css"; createRoot(document.getElementById("root")).render(<App />);';
  candidate.pageOwnership = [
    { path: "frontend/src/App.jsx", role: "page", pages: ["Home"] },
  ];

  const validation = validateCandidate(candidate, {
    requirements: {},
    generationPlan: { pages: [{ id: "page-home", name: "Home" }] },
  });

  assert.equal(validation.valid, true);
  assert.equal(validation.frontendRenderedCompositionEvidence.ownership.status, "proven");
  assert.deepEqual(validation.frontendRenderedCompositionEvidence.ownership.entries[0].pageIds, ["page-home"]);
});

test("feature-obligation evidence preserves exact feature/backend provenance for a proven request", () => {
  const plan = featureObligationPlan();
  const request = {
    method: "GET",
    path: "/api/search",
    filePath: "frontend/src/pages/Search.jsx",
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
    handlerType: "named",
    sourceType: "fetch",
    line: 4,
  };
  const fixture = featureObligationEvidenceFixture(plan, { request, requestResult: "matched" });
  const evidence = collectFeatureObligationEvidence({ generationPlan: plan, files: [], ...fixture });
  const feature = evidence.features[0];

  assert.equal(evidence.complete, true);
  assert.equal(feature.featureId, "feature-search");
  assert.deepEqual(feature.ownerPageIds, ["page-search"]);
  assert.equal(feature.status, "proven");
  assert.equal(feature.trigger.status, "proven");
  assert.equal(feature.backend.status, "matched");
  assert.deepEqual(feature.backend.requirementIds, ["backend-search"]);
  assert.equal(feature.backend.requirements[0].id, "backend-search");
  assert.equal(feature.backend.requirements[0].capability, "search");
  assert.ok(feature.acceptanceCriteria.some((criterion) => criterion.id === "feature-search-outcome"));
  assert.deepEqual(feature.requests.map(({ filePath, componentName, renderedName, handlerName }) => ({ filePath, componentName, renderedName, handlerName })), [{
    filePath: "frontend/src/pages/Search.jsx",
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
  }]);
  assert.deepEqual(feature.backend.routes, [{
    method: "GET",
    path: "/api/search",
    routeFile: "backend/src/routes/search.js",
    mountFiles: ["backend/src/app.js"],
  }]);
  assert.ok(feature.unresolved.some((item) => item.path === "backendRequirements.backend-search.endpoints"));
  assert.deepEqual(feature.affectedFiles.sort(), [
    "backend/src/app.js",
    "backend/src/routes/search.js",
    "frontend/src/pages/Search.jsx",
  ]);
});

function featureObligationValidationFixture() {
  return {
    valid: true,
    blockingIssues: [],
    advisoryIssues: [],
    affectedFiles: [],
    value: {
      project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
      files: [],
    },
  };
}

function acceptedFeatureEvidence(plan, status = "proven", backendStatus = "not_required") {
  return {
    version: 1,
    source: "generation-plan-v2-feature-obligations",
    complete: status === "proven",
    features: [{
      featureId: plan.features[0].id,
      status,
      backend: { status: backendStatus },
      affectedFiles: ["frontend/src/pages/Search.jsx"],
    }],
    ambiguities: [],
  };
}

function campusSearchPlan() {
  return buildGenerationPlan({
    project: {
      prompt: "Build Campus Connect with Dashboard, Events, and Resources pages. Include Events and Resources browsing, client-side search and filtering. Frontend-only: no backend, database, authentication, or APIs.",
    },
    requirements: {
      projectType: "Education",
      targetAudience: "University students",
      pages: ["Dashboard", "Events", "Resources"],
      features: ["Search"],
      devices: ["Desktop", "Mobile"],
    },
  });
}

function campusSearchEvidenceFixture(plan) {
  const events = plan.pages.find((page) => page.name === "Events");
  const resources = plan.pages.find((page) => page.name === "Resources");
  return {
    renderedCompositionEvidence: {
      complete: true,
      pageAssociations: [events, resources].map((page) => ({
        pageId: page.id,
        pageName: page.name,
        filePaths: [`frontend/src/pages/${page.name}.jsx`],
        confidence: "proven",
        components: [],
      })),
    },
    integrationEvidence: {
      frontend: { requests: [], ambiguities: [] },
      backend: { absenceComplete: true, ambiguities: [], absenceDiagnostics: [] },
      results: [],
    },
  };
}

test("client-side Search requires meaningful functionality on every explicitly owning page", () => {
  const plan = campusSearchPlan();
  const validFixture = campusSearchEvidenceFixture(plan);
  const validFiles = ["Events", "Resources"].map((page) => ({
    path: `frontend/src/pages/${page}.jsx`,
    content: `export default function ${page}(){ const [query, setQuery] = useState(\"\"); const results = items.filter((item) => item.name.includes(query)); return <main><input type=\"search\" value={query} onChange={(event) => setQuery(event.target.value)} /></main>; }`,
  }));
  const validEvidence = collectFeatureObligationEvidence({ generationPlan: plan, files: validFiles, ...validFixture });
  assert.equal(validEvidence.features[0].ownerPageIds.join(","), "page-events,page-resources");
  assert.equal(validEvidence.features[0].searchFunctionality.status, "proven");
  assert.equal(validEvidence.features[0].backend.status, "not_required");
  assert.equal(validEvidence.features[0].persistence.status, "not_required");
  assert.equal(validEvidence.features[0].status, "proven");
  const validValidation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(validValidation, { generationPlan: plan, collectEvidence: () => validEvidence });
  assert.equal(validValidation.valid, true);

  const missingPageFiles = [
    validFiles[0],
    { path: "frontend/src/pages/Resources.jsx", content: "export default function Resources(){ return <main><h1>Resources</h1><input type=\"search\" placeholder=\"Search\" onChange={() => {}} /></main>; }" },
  ];
  const missingEvidence = collectFeatureObligationEvidence({ generationPlan: plan, files: missingPageFiles, ...validFixture });
  assert.equal(missingEvidence.features[0].searchFunctionality.status, "inconclusive");
  assert.equal(missingEvidence.features[0].status, "inconclusive");

  const validation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(validation, {
    generationPlan: plan,
    collectEvidence: () => missingEvidence,
  });
  assert.equal(validation.valid, true);
  assert.equal(validation.blockingIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"), false);
  assert.ok(validation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"
    && issue.verificationStatus === "unverified"
    && /remains unverified/i.test(issue.message)));
});

test("frontend-state Search notes resolve Events ownership without backend Search obligations", () => {
  const plan = buildGenerationPlan({
    project: { prompt: "Build Campus Events Hub with Home, Events, and About pages." },
    requirements: {
      projectType: "Education",
      targetAudience: "University students",
      pages: ["Home", "Events", "About"],
      features: ["Search"],
      devices: ["Desktop", "Mobile"],
      notes: "Search events by title. Category filtering using frontend state. Allow users to reset filters.",
    },
  });
  const events = plan.pages.find((page) => page.name === "Events");
  const files = [{
    path: "frontend/src/pages/Events.jsx",
    content: 'export default function Events(){ const [query, setQuery] = useState(""); const results = events.filter((event) => event.title.includes(query)); return <main><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />{results.map((event) => <article key={event.id}>{event.title}</article>)}</main>; }',
  }];
  const evidence = collectFeatureObligationEvidence({
    generationPlan: plan,
    files,
    renderedCompositionEvidence: {
      complete: true,
      pageAssociations: [{
        pageId: events.id,
        pageName: events.name,
        filePaths: [files[0].path],
        confidence: "proven",
        components: [],
      }],
    },
    integrationEvidence: {
      frontend: { requests: [], ambiguities: [] },
      backend: { absenceComplete: true, ambiguities: [], absenceDiagnostics: [] },
      results: [],
    },
  });

  assert.deepEqual(evidence.features[0].ownerPageIds, ["page-events"]);
  assert.equal(evidence.features[0].implementation.mode, "client-side");
  assert.equal(evidence.features[0].backend.status, "not_required");
  assert.equal(evidence.features[0].searchFunctionality.status, "proven");
  assert.equal(evidence.features[0].status, "proven");
  assert.deepEqual(evidence.features[0].unresolved, []);

  const validation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(validation, { generationPlan: plan, collectEvidence: () => evidence });
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.blockingIssues, []);
});

test("client-side Search is proven on independently owned pages with conditional and mapped native JSX", () => {
  const plan = campusSearchPlan();
  const pageOwnership = [
    { path: "frontend/src/pages/Events.jsx", role: "page", pages: ["Events"] },
    { path: "frontend/src/pages/Resources.jsx", role: "page", pages: ["Resources"] },
  ];
  const files = [
    { path: "frontend/src/main.jsx", content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'import { Routes, Route } from "react-router-dom"; import Events from "./pages/Events.jsx"; import Resources from "./pages/Resources.jsx"; export default function App(){return <Routes><Route path="/events" element={<div>{enabled ? <Events /> : <Events />}</div>} /><Route path="/resources" element={<section><Resources /></section>} /></Routes>}' },
    { path: "frontend/src/pages/Events.jsx", content: 'import EventCard from "../components/EventCard.jsx"; export default function Events(){ const [query, setQuery] = useState(""); const results = events.filter((event) => event.name.includes(query)); return <main><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />{results.map((event) => <EventCard event={event} />)}</main>; }' },
    { path: "frontend/src/pages/Resources.jsx", content: 'import ResourceCard from "../components/ResourceCard.jsx"; export default function Resources(){ const [filter, setFilter] = useState(""); const results = resources.filter((resource) => resource.name.includes(filter)); return <main><input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />{results.map((resource) => <ResourceCard resource={resource} />)}</main>; }' },
    { path: "frontend/src/components/EventCard.jsx", content: "export default function EventCard(){return <article>Event</article>}" },
    { path: "frontend/src/components/ResourceCard.jsx", content: "export default function ResourceCard(){return <article>Resource</article>}" },
  ];
  const renderedCompositionEvidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx", {
    pageOwnership,
    pageDefinitions: plan.pages,
  });
  assert.equal(renderedCompositionEvidence.complete, true);
  const evidence = collectFeatureObligationEvidence({
    generationPlan: plan,
    files,
    frontendEntrypoint: "frontend/src/main.jsx",
    pageOwnership,
    renderedCompositionEvidence,
    integrationEvidence: {
      frontend: { requests: [], ambiguities: [] },
      backend: { absenceComplete: true, ambiguities: [], absenceDiagnostics: [] },
      results: [],
    },
  });
  const feature = evidence.features.find((item) => item.featureId === "feature-search");
  assert.equal(feature.status, "proven");
  assert.equal(feature.backend.status, "not_required");
  assert.deepEqual(feature.searchFunctionality.pages.map((page) => page.status), ["proven", "proven"]);
});

test("backend-powered Search remains blocked until its endpoint evidence is matched", () => {
  const plan = buildGenerationPlan({
    project: { prompt: "Build an events site with backend API search." },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Events"], features: ["Search"], devices: ["Desktop"] },
  });
  const fixture = featureObligationEvidenceFixture(plan, { request: {
    method: "GET",
    path: "/api/search",
    filePath: "frontend/src/pages/Search.jsx",
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
  }, requestResult: "missing" });
  const evidence = collectFeatureObligationEvidence({ generationPlan: plan, files: [], ...fixture });
  assert.equal(evidence.features[0].backend.status, "missing");
  const validation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(validation, { generationPlan: plan, collectEvidence: () => evidence });
  assert.equal(validation.valid, true);
  assert.equal(validation.blockingIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"), false);
  assert.ok(validation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"
    && issue.verificationStatus === "unverified"));
});

test("persistent and authenticated Search require their corresponding backend capability evidence", () => {
  const makePlan = (prompt) => buildGenerationPlan({
    project: { prompt },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Events"], features: ["Search"], devices: ["Desktop"] },
  });
  const matchedRequest = {
    method: "GET",
    path: "/api/search",
    filePath: "frontend/src/pages/Search.jsx",
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
  };

  const persistentPlan = makePlan("Build an events site with persistent saved searches in a database.");
  const persistentFixture = featureObligationEvidenceFixture(persistentPlan, { request: matchedRequest, requestResult: "matched" });
  const persistentMissing = collectFeatureObligationEvidence({
    generationPlan: persistentPlan,
    files: [],
    ...persistentFixture,
    backendCapabilityEvidence: { capabilityStatuses: [
      { capability: "search", status: "matched" },
      { capability: "data-persistence", status: "inconclusive" },
    ] },
  });
  assert.equal(persistentMissing.features[0].persistence.status, "inconclusive");
  assert.equal(persistentMissing.features[0].status, "inconclusive");
  const persistentBlocked = featureObligationValidationFixture();
  appendFeatureObligationEvidence(persistentBlocked, { generationPlan: persistentPlan, collectEvidence: () => persistentMissing });
  assert.equal(persistentBlocked.valid, true);
  assert.ok(persistentBlocked.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"
    && issue.verificationStatus === "unverified"));
  const persistentAccepted = collectFeatureObligationEvidence({ generationPlan: persistentPlan, files: [], ...persistentFixture });
  assert.equal(persistentAccepted.features[0].persistence.status, "matched");
  assert.equal(persistentAccepted.features[0].status, "proven");
  const persistentPass = featureObligationValidationFixture();
  appendFeatureObligationEvidence(persistentPass, { generationPlan: persistentPlan, collectEvidence: () => persistentAccepted });
  assert.equal(persistentPass.valid, true);

  const authenticatedPlan = makePlan("Build an events site with authenticated search for signed-in users.");
  const authenticatedFixture = featureObligationEvidenceFixture(authenticatedPlan, { request: matchedRequest, requestResult: "matched" });
  const authenticatedMissing = collectFeatureObligationEvidence({
    generationPlan: authenticatedPlan,
    files: [],
    ...authenticatedFixture,
    backendCapabilityEvidence: { capabilityStatuses: [
      { capability: "search", status: "matched" },
      { capability: "authentication", status: "inconclusive" },
    ] },
  });
  assert.equal(authenticatedMissing.features[0].authentication.status, "inconclusive");
  assert.equal(authenticatedMissing.features[0].status, "inconclusive");
  const authenticatedBlocked = featureObligationValidationFixture();
  appendFeatureObligationEvidence(authenticatedBlocked, { generationPlan: authenticatedPlan, collectEvidence: () => authenticatedMissing });
  assert.equal(authenticatedBlocked.valid, true);
  assert.ok(authenticatedBlocked.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"
    && issue.verificationStatus === "unverified"));
  const authenticatedAccepted = collectFeatureObligationEvidence({ generationPlan: authenticatedPlan, files: [], ...authenticatedFixture,
    backendCapabilityEvidence: { capabilityStatuses: [
      { capability: "search", status: "matched" },
      { capability: "authentication", status: "matched" },
    ] },
  });
  assert.equal(authenticatedAccepted.features[0].authentication.status, "matched");
  assert.equal(authenticatedAccepted.features[0].status, "proven");
  const authenticatedPass = featureObligationValidationFixture();
  appendFeatureObligationEvidence(authenticatedPass, { generationPlan: authenticatedPlan, collectEvidence: () => authenticatedAccepted });
  assert.equal(authenticatedPass.valid, true);
});

test("frontend-only Search failures do not attribute unrelated backend evidence files", () => {
  const plan = buildGenerationPlan({
    project: { prompt: "Build a frontend-only Events page with client-side search. No backend or database." },
    requirements: { projectType: "Education", targetAudience: "Students", pages: ["Events"], features: ["Search"], devices: ["Desktop"] },
  });
  const page = plan.pages.find((item) => item.name === "Events");
  const evidence = collectFeatureObligationEvidence({
    generationPlan: plan,
    files: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){ return <main><input type=\"search\" /></main>; }" }],
    renderedCompositionEvidence: {
      complete: true,
      pageAssociations: [{ pageId: page.id, pageName: page.name, filePaths: ["frontend/src/pages/Events.jsx"], confidence: "proven", components: [] }],
    },
    integrationEvidence: {
      frontend: { requests: [], ambiguities: [] },
      backend: { absenceComplete: true, ambiguities: [], absenceDiagnostics: [{ filePath: "backend/src/server.js", reason: "Unrelated backend inventory detail" }] },
      results: [],
    },
  });
  const feature = evidence.features[0];
  assert.equal(feature.backend.status, "not_required");
  assert.equal(feature.status, "inconclusive");
  assert.equal(feature.affectedFiles.includes("backend/src/server.js"), false);
  assert.deepEqual(feature.affectedFiles, ["frontend/src/pages/Events.jsx"]);
});

test("required frontend-only and backend feature obligations remain explicit when evidence is unverified", () => {
  const frontendOnlyPlan = buildGenerationPlan({
    project: { prompt: "Build a frontend-only client-side contact form page for a static website; no backend or database." },
    requirements: {
      projectType: "Website",
      targetAudience: "Visitors",
      pages: ["Contact"],
      features: ["Contact form"],
      devices: ["Desktop"],
    },
  });
  assert.equal(generationPlanRequiresBackend(frontendOnlyPlan), false);
  const frontendValidation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(frontendValidation, {
    generationPlan: frontendOnlyPlan,
    collectEvidence: () => acceptedFeatureEvidence(frontendOnlyPlan),
  });
  assert.equal(frontendValidation.valid, true);
  assert.deepEqual(frontendValidation.blockingIssues, []);

  const backendPlan = featureObligationPlan();
  assert.equal(generationPlanRequiresBackend(backendPlan), true);
  const backendValidation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(backendValidation, {
    generationPlan: backendPlan,
    collectEvidence: () => acceptedFeatureEvidence(backendPlan, "proven", "matched"),
  });
  assert.equal(backendValidation.valid, true);

  for (const status of ["partial", "inconclusive"]) {
    const validation = featureObligationValidationFixture();
    appendFeatureObligationEvidence(validation, {
      generationPlan: backendPlan,
      collectEvidence: () => acceptedFeatureEvidence(backendPlan, status, "inconclusive"),
    });
    assert.equal(validation.valid, true);
    assert.ok(validation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_NOT_PROVEN"
      && issue.verificationStatus === "unverified"));
  }

  const missingValidation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(missingValidation, {
    generationPlan: backendPlan,
    collectEvidence: () => ({ version: 1, features: [], ambiguities: [] }),
  });
  assert.equal(missingValidation.valid, true);
  assert.ok(missingValidation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_EVIDENCE_MISSING"
    && issue.verificationStatus === "unverified"));

  const failedValidation = featureObligationValidationFixture();
  appendFeatureObligationEvidence(failedValidation, {
    generationPlan: backendPlan,
    collectEvidence: () => { throw new Error("collector failure"); },
  });
  assert.equal(failedValidation.valid, true);
  assert.ok(failedValidation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_EVIDENCE_MISSING"
    && issue.verificationStatus === "unverified"));
});

test("placeholder backend handlers do not satisfy a backend feature obligation", () => {
  const plan = featureObligationPlan();
  const fixture = featureObligationEvidenceFixture(plan, {
    request: {
      method: "GET",
      path: "/api/search",
      filePath: "frontend/src/pages/Search.jsx",
      componentName: "Search",
      renderedName: "Search",
      handlerName: "handleSearch",
    },
    requestResult: "matched",
  });
  const evidence = collectFeatureObligationEvidence({
    generationPlan: plan,
    files: [{
      path: "backend/src/routes/search.js",
      content: 'router.get("/search", (req, res) => res.status(200).json({}));',
    }],
    ...fixture,
  });
  assert.equal(evidence.features[0].requests[0].status, "inconclusive_backend");
  assert.equal(evidence.features[0].status, "inconclusive");
});

test("feature-obligation evidence reuses validated rendered and route collectors", () => {
  const plan = featureObligationPlan();
  const candidate = integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/search" }],
    backendRoutes: [{ method: "GET", path: "/search" }],
  });
  const validation = validateCandidate(candidate, { requirements: {}, generationPlan: plan }, {
    assetPropagation: {
      pageOwnership: [{ path: "frontend/src/App.jsx", role: "page", pages: ["Search"] }],
    },
  });
  appendFrontendBackendIntegrationAdvisories(validation);
  appendFeatureObligationEvidence(validation, { generationPlan: plan });
  assert.equal(validation.valid, true);
  assert.equal(validation.featureObligationEvidence.features[0].status, "proven");
  assert.equal(validation.featureObligationEvidence.features[0].backend.status, "matched");
  assert.deepEqual(validation.featureObligationEvidence.features[0].rendered.files, ["frontend/src/App.jsx"]);
  assert.equal(validation.featureObligationEvidence.features[0].requests[0].path, "/api/search");
  assert.equal(validation.featureObligationEvidence.features[0].backend.routes[0].routeFile, "backend/src/routes/events.js");
});

test("feature-obligation evidence stays conservative for shared pages, unresolved ownership, and backend uncertainty", () => {
  const sharedPlan = featureObligationPlan({ pages: ["Search", "Contact"], features: ["Search", "Contact"] });
  sharedPlan.features[1].ownerPageIds = [sharedPlan.pages[0].id];
  const sharedFixture = featureObligationEvidenceFixture(sharedPlan, {
    request: null,
    pageAssociations: [{
      pageId: sharedPlan.pages[0].id,
      pageName: sharedPlan.pages[0].name,
      filePaths: ["frontend/src/pages/Search.jsx"],
      confidence: "proven",
      components: [{ filePath: "frontend/src/pages/Shared.jsx", renderedName: "Shared", componentName: "Shared", identityStatus: "resolved" }],
    }],
  });
  const sharedEvidence = collectFeatureObligationEvidence({ generationPlan: sharedPlan, files: [], ...sharedFixture });
  assert.deepEqual(sharedEvidence.features.map((feature) => feature.status), ["inconclusive", "inconclusive"]);
  assert.ok(sharedEvidence.ambiguities.every((ambiguity) => ambiguity.code === "FEATURE_OWNERSHIP_INCONCLUSIVE"));
  assert.deepEqual(sharedEvidence.features.flatMap((feature) => feature.requests), []);
  assert.deepEqual(sharedEvidence.features.flatMap((feature) => feature.rendered.components), []);

  const wholeProjectFixture = featureObligationEvidenceFixture(featureObligationPlan(), {
    request: null,
    pageAssociations: [],
  });
  wholeProjectFixture.renderedCompositionEvidence.ownership = { status: "unresolved", confidence: "inconclusive" };
  const wholeProjectEvidence = collectFeatureObligationEvidence({ generationPlan: featureObligationPlan(), files: [], ...wholeProjectFixture });
  assert.equal(wholeProjectEvidence.features[0].status, "inconclusive");
  assert.equal(wholeProjectEvidence.features[0].rendered.status, "inconclusive");

  const uncertainPlan = featureObligationPlan();
  const uncertainRequest = {
    method: "GET",
    path: "/api/search",
    filePath: "frontend/src/pages/Search.jsx",
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
  };
  const uncertainFixture = featureObligationEvidenceFixture(uncertainPlan, {
    request: uncertainRequest,
    requestResult: "missing",
    backendAbsenceComplete: false,
  });
  const uncertainEvidence = collectFeatureObligationEvidence({ generationPlan: uncertainPlan, files: [], ...uncertainFixture });
  assert.equal(uncertainEvidence.features[0].backend.status, "inconclusive");
  assert.equal(uncertainEvidence.features[0].requests[0].status, "inconclusive_backend");
  assert.equal(uncertainEvidence.features[0].status, "inconclusive");

  const emptyEvidence = collectFeatureObligationEvidence({
    generationPlan: featureObligationPlan(),
    files: [],
    ...featureObligationEvidenceFixture(featureObligationPlan(), { request: null }),
  });
  assert.equal(emptyEvidence.features[0].trigger.status, "partial");
  assert.equal(emptyEvidence.features[0].backend.status, "inconclusive");
  assert.equal(emptyEvidence.features[0].status, "inconclusive");

  const unsupportedPlan = featureObligationPlan();
  const unsupportedFixture = featureObligationEvidenceFixture(unsupportedPlan, {
    request: null,
    frontendComplete: false,
    frontendAmbiguities: [{ code: "UNSUPPORTED_RENDERED_COMPOSITION", filePath: "frontend/src/pages/Search.jsx", reason: "conditional component" }],
  });
  const unsupportedEvidence = collectFeatureObligationEvidence({ generationPlan: unsupportedPlan, files: [], ...unsupportedFixture });
  assert.equal(unsupportedEvidence.features[0].trigger.status, "inconclusive");
  assert.equal(unsupportedEvidence.features[0].status, "inconclusive");
});

test("feature-obligation evidence preserves absence-safe missing and method-mismatch statuses", () => {
  const missingPlan = featureObligationPlan();
  const missingRequest = {
    method: "GET",
    path: "/api/search",
    filePath: "frontend/src/pages/Search.jsx",
    componentName: "Search",
    renderedName: "Search",
    handlerName: "handleSearch",
  };
  const missingFixture = featureObligationEvidenceFixture(missingPlan, {
    request: missingRequest,
    requestResult: "missing",
    backendAbsenceComplete: true,
  });
  const missing = collectFeatureObligationEvidence({ generationPlan: missingPlan, files: [], ...missingFixture });
  assert.equal(missing.features[0].backend.status, "missing");
  assert.equal(missing.features[0].requests[0].status, "missing");

  const mismatchPlan = featureObligationPlan();
  const mismatchFixture = featureObligationEvidenceFixture(mismatchPlan, {
    request: { ...missingRequest, method: "POST" },
    requestResult: "method_mismatch",
    backendAbsenceComplete: true,
  });
  const mismatch = collectFeatureObligationEvidence({ generationPlan: mismatchPlan, files: [], ...mismatchFixture });
  assert.equal(mismatch.features[0].backend.status, "method_mismatch");
  assert.equal(mismatch.features[0].requests[0].status, "method_mismatch");
});

test("feature-obligation evidence warns at the diagnostic boundary but skips follow-up collection", () => {
  const plan = featureObligationPlan();
  const followUpValidation = {
    valid: true,
    value: { project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } }, files: [] },
    blockingIssues: [],
    advisoryIssues: [],
  };
  assert.doesNotThrow(() => appendFeatureObligationEvidence(followUpValidation, {
    generationPlan: plan,
    isFollowUp: true,
    collectEvidence: () => { throw new Error("follow-up must not collect"); },
  }));
  assert.equal("featureObligationEvidence" in followUpValidation, false);

  const validation = {
    valid: true,
    value: { project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } }, files: [] },
    blockingIssues: [],
    advisoryIssues: [],
    affectedFiles: [],
  };
  const diagnostics = [];
  appendFeatureObligationEvidence(validation, {
    generationPlan: plan,
    collectEvidence: () => {
      throw new Error("collector unavailable");
    },
    diagnosticSink: { record: (payload) => diagnostics.push(payload) },
  });
  assert.equal(validation.valid, true);
  assert.equal(validation.blockingIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_EVIDENCE_MISSING"), false);
  assert.equal(Object.keys(validation).includes("featureObligationEvidence"), false);
  assert.equal(validation.featureObligationEvidence.complete, false);
  assert.equal(validation.featureObligationEvidence.status, "inconclusive");
  assert.ok(validation.advisoryIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_EVIDENCE_MISSING"
    && issue.verificationStatus === "unverified"));
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].phase, "feature-obligation-evidence");

  const invalidPlanValidation = {
    valid: true,
    value: { project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } }, files: [] },
    blockingIssues: [],
    advisoryIssues: [],
  };
  appendFeatureObligationEvidence(invalidPlanValidation, { generationPlan: { version: 2 } });
  assert.equal(invalidPlanValidation.valid, true);
  assert.deepEqual(invalidPlanValidation.blockingIssues, []);
  assert.equal(invalidPlanValidation.featureObligationEvidence.complete, false);
  assert.equal(invalidPlanValidation.featureObligationEvidence.features.length, 0);

  const invalidFeaturePlanValidation = {
    valid: true,
    value: { project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } }, files: [] },
    blockingIssues: [],
    advisoryIssues: [],
  };
  appendFeatureObligationEvidence(invalidFeaturePlanValidation, {
    generationPlan: { version: 2, features: [{ id: "feature-search" }] },
  });
  assert.equal(invalidFeaturePlanValidation.valid, false);
  assert.ok(invalidFeaturePlanValidation.blockingIssues.some((issue) => issue.code === "FEATURE_OBLIGATION_PLAN_INVALID"));
  assert.equal(invalidFeaturePlanValidation.advisoryIssues.length, 0);

  const unresolved = collectFeatureObligationEvidence({
    generationPlan: plan,
    files: [],
    ...featureObligationEvidenceFixture(plan, { request: null }),
  });
  assert.ok(unresolved.features[0].unresolved.some((item) => item.path === "backendRequirements.backend-search.authentication"));
});

test("feature-obligation diagnostics identify resolved, unresolved, ambiguous, and empty feature cases", () => {
  const plan = featureObligationPlan({ pages: ["Search"], features: ["Search", "Custom workflow"] });
  const diagnostics = [];
  const validation = {
    valid: true,
    value: { project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } }, files: [] },
  };
  appendFeatureObligationEvidence(validation, {
    generationPlan: plan,
    diagnosticSink: { record: (event) => diagnostics.push(event) },
    collectEvidence: () => ({
      version: 1,
      source: "generation-plan-v2-feature-obligations",
      complete: false,
      features: [
        { featureId: "feature-search", status: "proven", backend: { status: "matched" }, unresolved: [] },
        { featureId: "feature-custom-workflow", status: "inconclusive", backend: { status: "inconclusive" }, unresolved: [{ path: "features.feature-custom-workflow.ownerPageIds" }] },
      ],
      ambiguities: [{ featureId: "feature-search", code: "FEATURE_OWNERSHIP_INCONCLUSIVE" }],
    }),
  });
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0].featureStatuses, [
    { featureId: "feature-search", status: "proven", backendStatus: "matched" },
    { featureId: "feature-custom-workflow", status: "inconclusive", backendStatus: "inconclusive" },
  ]);
  assert.deepEqual(diagnostics[0].featureResolutionIssues, [
    { featureId: "feature-search", featureName: "Search", resolutionStatus: "ambiguous", unresolvedPaths: [], ambiguityCodes: ["FEATURE_OWNERSHIP_INCONCLUSIVE"] },
    { featureId: "feature-custom-workflow", featureName: "Custom workflow", resolutionStatus: "unresolved", unresolvedPaths: ["features.feature-custom-workflow.ownerPageIds"], ambiguityCodes: [] },
  ]);

  const emptyDiagnostics = [];
  appendFeatureObligationEvidence({
    valid: true,
    value: { project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } }, files: [] },
  }, {
    generationPlan: featureObligationPlan({ pages: [], features: [] }),
    diagnosticSink: { record: (event) => emptyDiagnostics.push(event) },
    collectEvidence: () => ({ version: 1, source: "generation-plan-v2-feature-obligations", complete: true, features: [], ambiguities: [] }),
  });
  assert.deepEqual(emptyDiagnostics[0].featureStatuses, []);
  assert.deepEqual(emptyDiagnostics[0].featureResolutionIssues, []);
});

test("requested-page route implementation verification remains initial-generation only", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/package.json").content = '{"name":"restaurant","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","react-router-dom":"^7.0.0"}}';
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./style.css"; createRoot(document.getElementById("root")).render(<App />);';
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App(){return <Routes><Route path="/events" /></Routes>}';
  const context = {
    requirements: { pages: ["Events"] },
    existingGeneratedFiles: candidate.files.map((file) => ({ ...file })),
  };

  const initial = validateCandidate(candidate, context, { isFollowUp: false });
  assert.ok(initial.blockingIssues.some((issue) => issue.code === "REQUESTED_PAGE_DESTINATION_MISSING"));

  const followUp = validateCandidate(candidate, context, { isFollowUp: true });
  assert.equal(followUp.blockingIssues.some((issue) => issue.code === "REQUESTED_PAGE_DESTINATION_MISSING"), false);
});

test("final initial-generation integration advisories preserve matched, missing, and empty-request evidence", () => {
  const matchedCandidate = integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/events" }, { method: "POST", path: "/api/events" }],
    backendRoutes: [{ method: "GET", path: "/events" }, { method: "POST", path: "/events" }],
  });
  const matched = validateCandidate(matchedCandidate, { requirements: {} });
  appendFrontendBackendIntegrationAdvisories(matched);
  assert.equal(matched.valid, true);
  assert.equal(matched.advisoryIssues.some((issue) => issue.category === "integration"), false);
  assert.deepEqual(matched.frontendBackendIntegrationEvidence.results.map((item) => item.status), ["matched", "matched"]);
  assert.equal(Object.keys(matched).includes("frontendBackendIntegrationEvidence"), false);

  const missingCandidate = integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/missing" }],
  });
  const originalFiles = JSON.stringify(missingCandidate.files);
  const missing = validateCandidate(missingCandidate, { requirements: {} });
  appendFrontendBackendIntegrationAdvisories(missing);
  const missingAdvisory = missing.advisoryIssues.find((issue) => issue.code === "FRONTEND_BACKEND_ROUTE_MISSING_WARNING");
  assert.equal(missing.valid, true);
  assert.deepEqual(missing.blockingIssues, []);
  assert.equal(missingAdvisory.integrationStatus, "missing");
  assert.equal(missingAdvisory.filePath, "frontend/src/App.jsx");
  assert.equal(missingAdvisory.componentName, "App");
  assert.equal(missingAdvisory.renderedName, "App");
  assert.equal(missingAdvisory.handlerName, "handle0");
  assert.equal(missingAdvisory.method, "GET");
  assert.equal(missingAdvisory.requestPath, "/api/missing");
  assert.ok(missingAdvisory.affectedFiles.includes("frontend/src/App.jsx"));
  assert.equal("candidateRoutes" in missingAdvisory, false);
  assert.equal(JSON.stringify(missingCandidate.files), originalFiles);

  const noRequest = validateCandidate(integrationProject({ frontendRequests: [] }), { requirements: {} });
  appendFrontendBackendIntegrationAdvisories(noRequest);
  assert.deepEqual(noRequest.frontendBackendIntegrationEvidence.frontend.requests, []);
  assert.equal(noRequest.advisoryIssues.some((issue) => issue.category === "integration"), false);
});

test("integration method mismatch and backend uncertainty remain advisory with bounded provenance", () => {
  const mismatch = validateCandidate(integrationProject({
    frontendRequests: [{ method: "POST", path: "/api/events" }],
    backendRoutes: [{ method: "GET", path: "/events" }],
  }), { requirements: {} });
  appendFrontendBackendIntegrationAdvisories(mismatch);
  const mismatchAdvisory = mismatch.advisoryIssues.find((issue) => issue.code === "FRONTEND_BACKEND_METHOD_MISMATCH_WARNING");
  assert.equal(mismatch.valid, true);
  assert.equal(mismatchAdvisory.integrationStatus, "method_mismatch");
  assert.equal(mismatchAdvisory.candidateRoutes[0].method, "GET");
  assert.equal(mismatchAdvisory.candidateRoutes[0].path, "/api/events");
  assert.equal(mismatchAdvisory.candidateRoutes[0].routeFile, "backend/src/routes/events.js");
  assert.deepEqual(mismatchAdvisory.candidateRoutes[0].mountFiles, ["backend/src/server.js"]);
  assert.ok(mismatchAdvisory.affectedFiles.includes("backend/src/routes/events.js"));
  assert.ok(mismatchAdvisory.affectedFiles.includes("backend/src/server.js"));

  const uncertain = validateCandidate(integrationProject({
    frontendRequests: [{ method: "POST", path: "/api/missing" }],
    absenceUnsafe: true,
  }), { requirements: {} });
  appendFrontendBackendIntegrationAdvisories(uncertain);
  const integrationCodes = uncertain.advisoryIssues
    .filter((issue) => issue.category === "integration")
    .map((issue) => issue.code);
  assert.ok(integrationCodes.includes("FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));
  assert.equal(integrationCodes.includes("FRONTEND_BACKEND_ROUTE_MISSING_WARNING"), false);
  assert.equal(integrationCodes.includes("FRONTEND_BACKEND_METHOD_MISMATCH_WARNING"), false);
  assert.equal(uncertain.frontendBackendIntegrationEvidence.backend.absenceComplete, false);
});

test("backend-required initial integration failures block while matching routes pass", () => {
  const plan = featureObligationPlan();
  const validateIntegration = (candidate, options = {}) => {
    const validation = validateCandidate(candidate, { requirements: {}, generationPlan: plan });
    appendFrontendBackendIntegrationAdvisories(validation, {
      generationPlan: plan,
      enforceBlocking: true,
      ...options,
    });
    return validation;
  };

  const matched = validateIntegration(integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/events" }],
    backendRoutes: [{ method: "GET", path: "/events" }],
  }));
  assert.equal(matched.blockingIssues.some((issue) => issue.category === "integration"), false);

  const missing = validateIntegration(integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/missing" }],
  }));
  assert.ok(missing.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_ROUTE_MISSING"));
  assert.equal(missing.valid, false);

  const mismatch = validateIntegration(integrationProject({
    frontendRequests: [{ method: "POST", path: "/api/events" }],
    backendRoutes: [{ method: "GET", path: "/events" }],
  }));
  assert.ok(mismatch.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_METHOD_MISMATCH"));

  const inconclusive = validateIntegration(integrationProject({
    frontendRequests: [{ method: "POST", path: "/api/missing" }],
    absenceUnsafe: true,
  }));
  assert.ok(inconclusive.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));

  const ambiguous = validateIntegration(integrationProject({ frontendRequests: [] }), {
    collectEvidence: () => ({
      frontend: { requests: [{ method: "GET", path: "/api/events", filePath: "frontend/src/App.jsx" }], ambiguities: [] },
      backend: { routes: [], ambiguities: [], absenceComplete: true },
      results: [{
        status: "ambiguous_path",
        request: { method: "GET", path: "/api/events", filePath: "frontend/src/App.jsx" },
        candidateRoutes: [{ method: "GET", path: "/events/:id", routeFile: "backend/src/routes/events.js", mountFiles: ["backend/src/server.js"] }],
      }],
    }),
  });
  assert.ok(ambiguous.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));

  const unavailable = validateIntegration(integrationProject({ frontendRequests: [] }), {
    collectEvidence: () => { throw new Error("checker unavailable"); },
  });
  assert.ok(unavailable.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_UNAVAILABLE"));
});

test("prompt-level backend intent blocks empty and placeholder route handlers", () => {
  const plan = buildGenerationPlan({
    project: { prompt: "Build a website with a server-side API and persistent data." },
    requirements: {
      projectType: "Application",
      targetAudience: "Users",
      pages: [],
      features: [],
      devices: ["Desktop"],
    },
  });
  for (const response of ["res.json({})", "res.status(200).json({})"]) {
    const candidate = integrationProject({
      frontendRequests: [{ method: "GET", path: "/api/events" }],
      backendRoutes: [{ method: "GET", path: "/events" }],
    });
    candidate.files.find((file) => file.path === "backend/src/routes/events.js").content =
      candidate.files.find((file) => file.path === "backend/src/routes/events.js").content.replace("res.json({ ok: true })", response);
    const validation = validateCandidate(candidate, { requirements: {}, generationPlan: plan });
    appendFrontendBackendIntegrationAdvisories(validation, { generationPlan: plan, enforceBlocking: true });
    assert.ok(validation.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));
    assert.equal(validation.valid, false);
  }

  const meaningful = integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/events" }],
    backendRoutes: [{ method: "GET", path: "/events" }],
  });
  const meaningfulValidation = validateCandidate(meaningful, { requirements: {}, generationPlan: plan });
  appendFrontendBackendIntegrationAdvisories(meaningfulValidation, { generationPlan: plan, enforceBlocking: true });
  assert.equal(meaningfulValidation.blockingIssues.some((issue) => issue.category === "integration"), false);
});

test("backend-required semantic acceptance handles server-only capabilities without frontend requests", () => {
  const plan = buildGenerationPlan({
    project: { prompt: "Build a server-side webhook integration." },
    requirements: {
      projectType: "Application",
      targetAudience: "Users",
      pages: ["Home"],
      features: [],
      devices: ["Desktop"],
    },
  });
  const withServerEvidence = integrationProject({ frontendRequests: [], backendRoutes: [{ method: "POST", path: "/webhook" }] });
  const matched = validateCandidate(withServerEvidence, { requirements: {}, generationPlan: plan });
  appendFrontendBackendIntegrationAdvisories(matched, { generationPlan: plan, enforceBlocking: true, enforceCapabilityEvidence: true });
  assert.equal(matched.blockingIssues.some((issue) => issue.category === "integration"), false);

  const withoutServerEvidence = integrationProject({ frontendRequests: [], backendRoutes: [] });
  const missing = validateCandidate(withoutServerEvidence, { requirements: {}, generationPlan: plan });
  appendFrontendBackendIntegrationAdvisories(missing, { generationPlan: plan, enforceBlocking: true, enforceCapabilityEvidence: true });
  assert.equal(missing.valid, false);
  assert.ok(missing.blockingIssues.some((issue) => issue.code === "BACKEND_REQUIRED_CAPABILITY_INCONCLUSIVE"));
});

test("frontend-only projects remain exempt from backend integration blocking", () => {
  const plan = buildGenerationPlan({
    project: { prompt: "Build a frontend-only contact form site." },
    requirements: {
      projectType: "Website",
      targetAudience: "Visitors",
      pages: ["Contact"],
      features: ["Contact form"],
      devices: ["Desktop"],
    },
  });
  const candidate = generatedProject({ styled: true });
  candidate.project.stack = ["React", "Vite"];
  candidate.project.entrypoints = { frontend: "frontend/src/main.jsx" };
  candidate.files = candidate.files.filter((file) => !file.path.startsWith("backend/"));
  candidate.files.find((file) => file.path === ".env.example").content = "VITE_API_URL=/api";
  const validation = validateCandidate(candidate, { requirements: {}, generationPlan: plan });
  appendFrontendBackendIntegrationAdvisories(validation, { generationPlan: plan, enforceBlocking: true });
  assert.equal(validation.blockingIssues.some((issue) => issue.category === "integration"), false);
});

test("backend-required follow-ups enforce integration only when the follow-up affects it", () => {
  const plan = featureObligationPlan();
  const existing = integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/events" }],
    backendRoutes: [{ method: "GET", path: "/events" }],
  }).files;
  const candidate = {
    project: { entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
    files: existing.map((file) => ({ ...file })),
  };
  const context = {
    generationPlan: plan,
    existingGeneratedFiles: existing,
    followUpInstruction: "Improve the hero spacing",
  };

  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content += "\n/* visual-only change */";
  assert.equal(followUpAffectsBackendIntegration(context, candidate, { value: { files: candidate.files } }), false);

  context.followUpInstruction = "Connect the search API to the results list";
  assert.equal(followUpAffectsBackendIntegration(context, candidate, { value: { files: candidate.files } }), true);

  context.followUpInstruction = "Improve the hero spacing";
  candidate.files.find((file) => file.path === "backend/src/routes/events.js").content += "\n// route change";
  assert.equal(followUpAffectsBackendIntegration(context, candidate, { value: { files: candidate.files } }), true);

  const customCallCandidate = {
    ...integrationProject({
      frontendRequests: [{ method: "GET", path: "/api/events" }],
      backendRoutes: [{ method: "GET", path: "/events" }],
    }),
  };
  customCallCandidate.files.find((file) => file.path === "frontend/src/App.jsx").content += "\nconst load = () => customClient.send('/api/events');";
  context.followUpInstruction = "Improve the hero spacing";
  assert.equal(followUpAffectsBackendIntegration(context, customCallCandidate, { value: { files: customCallCandidate.files } }), true);

  const customValidation = validateCandidate(customCallCandidate, {
    requirements: {},
    generationPlan: plan,
    existingGeneratedFiles: existing,
  });
  appendFrontendBackendIntegrationAdvisories(customValidation, {
    isFollowUp: true,
    generationPlan: plan,
    enforceBlocking: true,
    scopeUncertain: true,
  });
  assert.equal(customValidation.valid, false);
  assert.ok(customValidation.blockingIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));
});

test("integration advisories skip follow-up and fail open when evidence collection throws", () => {
  const followUp = validateCandidate(integrationProject({
    frontendRequests: [{ method: "GET", path: "/api/missing" }],
  }), { requirements: {} });
  let collectorCalls = 0;
  appendFrontendBackendIntegrationAdvisories(followUp, {
    isFollowUp: true,
    collectEvidence: () => {
      collectorCalls += 1;
      throw new Error("must not run");
    },
  });
  assert.equal(collectorCalls, 0);
  assert.equal(followUp.advisoryIssues.some((issue) => issue.category === "integration"), false);

  const candidate = integrationProject({ frontendRequests: [{ method: "GET", path: "/api/missing" }] });
  const validation = validateCandidate(candidate, { requirements: {} });
  const originalValue = JSON.stringify(validation.value.files);
  assert.doesNotThrow(() => appendFrontendBackendIntegrationAdvisories(validation, {
    collectEvidence: () => {
      throw new Error("static checker unavailable");
    },
  }));
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.blockingIssues, []);
  assert.equal(JSON.stringify(validation.value.files), originalValue);
  assert.ok(validation.advisoryIssues.some((issue) => issue.code === "FRONTEND_BACKEND_INTEGRATION_INCONCLUSIVE"));
});

test("integration advisories do not trigger repair or increase initial provider calls", async () => {
  const candidate = integrationProject({ frontendRequests: [{ method: "GET", path: "/api/missing" }] });
  const validation = validateCandidate(candidate, { requirements: {} });
  appendFrontendBackendIntegrationAdvisories(validation);
  assert.strictEqual(await repairCandidateOnce(candidate, validation), candidate);

  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  global.fetch = async () => {
    calls += 1;
    return mockProviderResponse(candidate);
  };
  try {
    const generated = await generateProject({
      project: { prompt: "Create an events site" },
      requirements: {},
      visualReferences: [],
      assetManifest: [],
    });
    assert.equal(calls, 1);
    assert.deepEqual(generated.generatedFiles, validateGeneratedProject(candidate).value.files);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
  }
});

test("candidate-validation diagnostics report success only for a valid result", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const diagnostics = [];
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = (...args) => {
    if (args[0] === "Generation diagnostic:") diagnostics.push(JSON.parse(args[1]));
  };
  global.fetch = async () => {
    calls += 1;
    return mockProviderResponse(generatedProject({ styled: true }));
  };

  try {
    await generateProject({
      project: { prompt: "Create a valid responsive restaurant site" },
      requirements: {},
      visualReferences: [],
      assetManifest: [],
    });
    const end = diagnostics.find((event) => event.phase === "candidate-validation" && event.event === "end");
    assert.equal(end.outcome, "success");
    assert.equal(calls, 1);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("candidate-validation diagnostics identify sensitive content without logging its value", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const diagnostics = [];
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === ".env.example").content = "JWT_SECRET=production-secret-value";
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = (...args) => {
    if (args[0] === "Generation diagnostic:") diagnostics.push(JSON.parse(args[1]));
  };
  global.fetch = async () => mockProviderResponse(candidate);

  try {
    await assert.rejects(
      generateProject({
        project: { prompt: "Create a valid responsive restaurant site" },
        requirements: {},
        visualReferences: [],
        assetManifest: [],
      }),
      (error) => error.code === "INVALID_GENERATED_PROJECT"
        && error.issueCodes.includes("SENSITIVE_CONTENT")
        && error.affectedFiles.includes(".env.example")
        && error.validationDiagnostics.some((item) => item.detectionRule === "credential-assignment" && item.file === ".env.example" && item.line === 1),
    );
    const end = diagnostics.find((event) => event.phase === "candidate-validation" && event.event === "end");
    assert.equal(end.outcome, "failure");
    assert.ok(end.validationDiagnostics.some((item) => item.detectionRule === "credential-assignment" && item.file === ".env.example" && item.line === 1));
    assert.doesNotMatch(JSON.stringify(diagnostics), /production-secret-value/);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("candidate validation accepts request-derived auth state without weakening secret detection", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "backend/src/app.js").content = [
    "const express = require('express');",
    "const app = express();",
    "app.use((req, res, next) => {",
    "  const authToken = req.headers.authorization;",
    "  req.authToken = authToken;",
    "  next();",
    "});",
    "module.exports = app;",
  ].join("\n");

  const result = validateCandidate(candidate);
  assert.equal(result.valid, true, JSON.stringify(result.blockingIssues));
});

test("asset validation reports candidate-validation failure before escalating ASSET_NOT_USED", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const diagnostics = [];
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = (...args) => {
    if (args[0] === "Generation diagnostic:") diagnostics.push(JSON.parse(args[1]));
  };
  global.fetch = async () => {
    calls += 1;
    return mockProviderResponse(generatedProject({ styled: true }));
  };

  try {
    await assert.rejects(generateProject({
      project: { prompt: "Create a valid responsive restaurant site" },
      requirements: {},
      visualReferences: [],
      assetManifest: [{
        assetId: "asset-123",
        filename: "hero.jpg",
        purpose: "content-image",
        content: "image-input",
        trustedReference: "https://res.cloudinary.com/demo/hero.jpg",
      }],
    }), (error) => error.code === "ASSET_NOT_USED");

    const candidateEnd = diagnostics.find((event) => event.phase === "candidate-validation" && event.event === "end");
    const assetFailure = diagnostics.find((event) => event.phase === "asset-usage-validation" && event.event === "summary");
    assert.equal(candidateEnd.outcome, "failure");
    assert.equal(assetFailure.outcome, "failure");
    assert.equal(calls, 1);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("duplicate shared shell ownership remains a blocking candidate-validation failure until repaired", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import Header from "./components/Header.jsx";
import Footer from "./components/Footer.jsx";
import Home from "./pages/Home.jsx";
export default function App() {
  return <><Header /><main><Routes><Route path="/" element={<Home />} /></Routes></main><Footer /></>;
}`;
  candidate.files.push(
    { path: "frontend/src/components/Header.jsx", language: "jsx", content: 'export default function Header() { return <header><nav><a href="/">Home</a></nav></header>; }' },
    { path: "frontend/src/components/Footer.jsx", language: "jsx", content: 'export default function Footer() { return <footer>Footer</footer>; }' },
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: 'import Header from "../components/Header.jsx"; import Footer from "../components/Footer.jsx"; export default function Home() { return <><Header /><main><h1>Home</h1></main><Footer /></>; }' },
  );

  const rejected = validateCandidate(candidate, { requirements: {} });
  assert.equal(rejected.valid, false);
  assert.ok(rejected.blockingIssues.some((issue) => issue.code === "DUPLICATE_SHARED_HEADER"));
  assert.ok(rejected.blockingIssues.some((issue) => issue.code === "DUPLICATE_SHARED_FOOTER"));
  assert.ok(rejected.blockingIssues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK"));

  const repaired = JSON.parse(JSON.stringify(candidate));
  repaired.files.find((file) => file.path === "frontend/src/App.jsx").content = `import Header from "./components/Header.jsx";
import Footer from "./components/Footer.jsx";
import Home from "./pages/Home.jsx";
export default function App() {
  return <><Header /><main><Routes><Route path="/" element={<Home />} /></Routes></main><Footer /></>;
}`;
  repaired.files.find((file) => file.path === "frontend/src/pages/Home.jsx").content = 'export default function Home() { return <section><h1>Home</h1></section>; }';
  const accepted = validateCandidate(repaired, { requirements: {} });
  assert.equal(accepted.blockingIssues.some((issue) => issue.code.startsWith("DUPLICATE_SHARED_")), false);
  assert.equal(accepted.blockingIssues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK"), false);
});

test("quality repair remains blocked when nested landmarks are fixed but global token conflicts remain", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const initial = globalTokenRepairFixture();
  const partiallyRepaired = JSON.parse(JSON.stringify(initial));
  for (const pagePath of ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"]) {
    const file = partiallyRepaired.files.find((entry) => entry.path === pagePath);
    file.content = file.content.replace(/<main className="[^"]+">([\s\S]*)<\/main>/, "<section>$1</section>");
  }
  const initialValidation = validateCandidate(initial, { requirements: { pages: ["Home", "About"] } });
  assert.ok(initialValidation.blockingIssues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK"));
  assert.ok(initialValidation.blockingIssues.some((issue) => issue.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"));
  const repairedValidation = validateCandidate(partiallyRepaired, { requirements: { pages: ["Home", "About"] } });
  assert.equal(repairedValidation.blockingIssues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK"), false);
  assert.ok(repairedValidation.blockingIssues.some((issue) => issue.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"));

  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async () => {
    calls += 1;
    return calls === 1
      ? mockProviderResponse(initial)
      : targetedRepairResponse(partiallyRepaired, ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"]);
  };

  try {
    let failure;
    await assert.rejects(generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home", "About"] },
      visualReferences: [],
      assetManifest: [],
    }), (error) => {
      failure = error;
      return error.code === "QUALITY_REPAIR_FAILED";
    });
    assert.equal(calls, 2);
    assert.deepEqual(failure.issueCodes, ["CONFLICTING_GLOBAL_DESIGN_TOKEN"]);
    assert.equal(failure.generatedFiles, undefined);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("quality repair succeeds when nested landmarks and every conflicting global token are fixed", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const initial = globalTokenRepairFixture();
  const completelyRepaired = JSON.parse(JSON.stringify(initial));
  for (const pagePath of ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"]) {
    const file = completelyRepaired.files.find((entry) => entry.path === pagePath);
    file.content = file.content.replace(/<main className="[^"]+">([\s\S]*)<\/main>/, "<section>$1</section>");
  }
  completelyRepaired.files.find((file) => file.path === "frontend/src/pages/about.css").content = ":root { --site-primary: #e11d48; } .about-page { color: var(--site-primary); }";
  const initialValidation = validateCandidate(initial, { requirements: { pages: ["Home", "About"] } });
  assert.ok(initialValidation.blockingIssues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK"));
  assert.ok(initialValidation.blockingIssues.some((issue) => issue.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"));

  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async () => {
    calls += 1;
    return calls === 1
      ? mockProviderResponse(initial)
      : targetedRepairResponse(completelyRepaired, [
        "frontend/src/pages/Home.jsx",
        "frontend/src/pages/About.jsx",
        "frontend/src/pages/home.css",
        "frontend/src/pages/about.css",
      ]);
  };

  try {
    const result = await generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home", "About"] },
      visualReferences: [],
      assetManifest: [],
    });
    assert.equal(calls, 2);
    const finalValidation = validateCandidate({ ...initial, files: result.generatedFiles }, { requirements: { pages: ["Home", "About"] } });
    assert.equal(finalValidation.valid, true);
    assert.equal(finalValidation.blockingIssues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK"), false);
    assert.equal(finalValidation.blockingIssues.some((issue) => issue.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("generation and repair contracts protect composed landmarks and every token-conflict stylesheet", () => {
  const serializedMessages = JSON.stringify(createProviderMessages({
    project: { prompt: "Create a polished responsive restaurant site" },
    requirements: { pages: ["Home", "About"] },
  }));
  assert.match(serializedMessages, /Own exactly one document-level main landmark/);
  assert.match(serializedMessages, /routed pages and shared child components must use section, div, article/);

  const candidate = globalTokenRepairFixture();
  const tokenPaths = [
    "frontend/src/pages/home.css",
    "frontend/src/pages/about.css",
    ...Array.from({ length: 6 }, (_, index) => `frontend/src/pages/token-${index + 3}.css`),
  ];
  for (const filePath of tokenPaths.slice(2)) {
    candidate.files.push({ path: filePath, language: "css", content: ":root { --site-primary: #334155; } .page { color: var(--site-primary); }" });
  }
  const unrelatedPaths = Array.from({ length: 5 }, (_, index) => `frontend/src/unrelated-${index + 1}.jsx`);
  for (const filePath of unrelatedPaths) candidate.files.push({ path: filePath, language: "jsx", content: "export default function Unrelated(){return <section>Unrelated</section>}" });
  const tokenIssue = {
    code: "CONFLICTING_GLOBAL_DESIGN_TOKEN",
    path: tokenPaths[0],
    affectedFiles: tokenPaths,
    token: "--site-primary",
  };
  const issues = [
    ...unrelatedPaths.map((path) => ({ code: "UNSTYLED_NAVIGATION", path })),
    tokenIssue,
  ];
  const relevantPaths = getRepairRelevantFiles(candidate, issues).map((file) => file.path);
  assert.deepEqual(relevantPaths.slice(0, tokenPaths.length), tokenPaths);

  const repairPayload = makeQualityRepairPayload({
    messages: [{ role: "user", content: [{ type: "text", text: "Existing project context" }] }],
  }, candidate, [tokenIssue]);
  const repairRequest = repairPayload.messages.at(-1).content;
  assert.match(repairRequest, /every stylesheet listed in each issue's affectedFiles/);
  for (const filePath of tokenPaths) assert.match(repairRequest, new RegExp(filePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("backend provider contract requires environment-based runtime credentials", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Create a simple MERN project" },
    requirements: {
      projectType: "Business",
      targetAudience: "Customers",
      pages: ["Home"],
      features: ["Authentication"],
      devices: ["Desktop"],
    },
    assetManifest: [],
    attachments: [],
  });
  assert.equal(generationPlanRequiresBackend(generationPlan), true);
  const serializedMessages = JSON.stringify(createProviderMessages({
    project: { prompt: "Create a simple MERN project" },
    requirements: { pages: ["Home"], features: ["Authentication"] },
    generationPlan,
  }));
  assert.match(serializedMessages, /Read runtime credentials only through process\.env/);
  assert.match(serializedMessages, /never hardcode JWT secrets, MongoDB credentials, passwords, API keys, tokens, or private keys/);
  assert.match(serializedMessages, /MONGODB_URI=your_mongodb_connection_string_here/);
  assert.match(serializedMessages, /JWT_SECRET=your_jwt_secret_here/);
  assert.match(serializedMessages, /API_KEY=your_api_key_here/);
});

test("final validation blocks separate routed pages that repeat the authoritative shared navigation", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  const visualSpecification = visualSpecificationFixture();
  visualSpecification.pages.push({
    page: "About",
    sections: [{ id: "about", purpose: "Explain the restaurant", layout: "Reading column", content: "Story and values", treatment: "Shared editorial system" }],
  });
  candidate.visualSpecification = {
    ...visualSpecification,
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared site navigation owned by the application shell",
      layoutConventions: "Pages render inside one shared shell",
    },
    responsive: {
      navigation: "Collapse the shared navigation on narrow screens",
      hero: "Stack hero content",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve hierarchy",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import { Routes, Route } from "react-router-dom";
import Home from "./pages/Home.jsx";
import About from "./pages/About.jsx";
export default function App() {
  return <Routes><Route path="/" element={<Home />} /><Route path="/about" element={<About />} /></Routes>;
}`;
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = `nav { display:flex; gap:1rem; padding:1rem; }
nav a { text-decoration:none; }
.home-nav { background:#111; color:#fff; }
.about-nav { background:#fff; color:#111; }
@media (max-width:600px) { nav { flex-wrap:wrap; } }`;
  candidate.files.push(
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: 'import { Link } from "react-router-dom"; export default function Home(){return <><nav className="home-nav"><Link to="/">Home</Link><Link to="/about">About</Link></nav><main><h1>Home</h1></main></>}' },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: 'import { Link } from "react-router-dom"; export default function About(){return <><nav className="about-nav"><Link to="/">Home</Link><Link to="/about">About</Link></nav><main><h1>About</h1></main></>}' },
  );

  const result = validateCandidate(candidate, { requirements: { pages: ["Home", "About"] } });
  const issue = result.blockingIssues.find((item) => item.code === "DUPLICATE_PAGE_NAVIGATION");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.deepEqual(issue.routePageFiles, ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"]);
  assert.deepEqual(issue.affectedFiles, ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx", "frontend/src/App.jsx"]);
  assert.deepEqual(getRepairRelevantFiles(candidate, [issue]).map((file) => file.path), [
    "frontend/src/pages/Home.jsx",
    "frontend/src/pages/About.jsx",
    "frontend/src/App.jsx",
  ]);
  assert.equal(result.advisoryIssues.some((item) => item.code === "DUPLICATE_PAGE_NAVIGATION"), false);
});

test("final validation blocks identical page-owned composition against distinct Stage A section plans", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  const visualSpecification = visualSpecificationFixture();
  visualSpecification.pages.push({
    page: "About",
    sections: [{ id: "about-intro", purpose: "Explain the restaurant", layout: "Reading column", content: "Story and values", treatment: "Editorial narrative" }],
  });
  candidate.visualSpecification = visualSpecification;
  candidate.pageOwnership = [
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
  ];
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import { Routes, Route } from "react-router-dom";
import Home from "./pages/Home.jsx";
import About from "./pages/About.jsx";
export default function App() {
  return <Routes><Route path="/" element={<Home />} /><Route path="/about" element={<About />} /></Routes>;
}`;
  const repeatedPageSource = 'export default function Page(){return <main className="page-shell"><section className="lead"><h1>Restaurant</h1><p>Welcome to our table.</p></section></main>}';
  candidate.files.push(
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: repeatedPageSource },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: repeatedPageSource },
  );

  const result = validateCandidate(candidate, { requirements: { pages: ["Home", "About"] } });
  const issue = result.blockingIssues.find((item) => item.code === "DUPLICATE_PAGE_COMPOSITION");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.deepEqual(issue.pages, ["Home", "About"]);
  assert.deepEqual(issue.pageRendererFiles, ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"]);
  assert.deepEqual(issue.affectedFiles, issue.pageRendererFiles);
  assert.equal(result.advisoryIssues.some((item) => item.code === "DUPLICATE_PAGE_COMPOSITION"), false);
});

test("final validation blocks conflicting global color tokens against the authoritative shared design system", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  const visualSpecification = visualSpecificationFixture();
  visualSpecification.designSystem.colors.primary = "#e11d48";
  visualSpecification.pages.push({
    page: "About",
    sections: [{ id: "about", purpose: "Explain the restaurant", layout: "Reading column", content: "Story and values", treatment: "Shared editorial system" }],
  });
  candidate.visualSpecification = {
    ...visualSpecification,
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared site navigation owned by the application shell",
      layoutConventions: "Pages render inside one shared shell",
    },
    responsive: {
      navigation: "Collapse the shared navigation on narrow screens",
      hero: "Stack hero content",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve hierarchy",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import { Routes, Route } from "react-router-dom";
import Home from "./pages/Home.jsx";
import About from "./pages/About.jsx";
export default function App() {
  return <Routes><Route path="/" element={<Home />} /><Route path="/about" element={<About />} /></Routes>;
}`;
  candidate.files.push(
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: 'import "./home.css"; export default function Home(){return <main className="home-page"><h1>Home</h1></main>}' },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: 'import "./about.css"; export default function About(){return <main className="about-page"><h1>About</h1></main>}' },
    { path: "frontend/src/pages/home.css", language: "css", content: ":root { --site-primary:#e11d48; } .home-page { color:var(--site-primary); }" },
    { path: "frontend/src/pages/about.css", language: "css", content: ":root { --site-primary:#2563eb; } .about-page { color:var(--site-primary); }" },
  );

  const result = validateCandidate(candidate, { requirements: { pages: ["Home", "About"] } });
  const issue = result.blockingIssues.find((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.token, "--site-primary");
  assert.deepEqual(issue.affectedFiles, ["frontend/src/pages/home.css", "frontend/src/pages/about.css"]);
  assert.deepEqual(getRepairRelevantFiles(candidate, [issue]).map((file) => file.path), issue.affectedFiles);
  assert.equal(result.advisoryIssues.some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);
});

test("final validation blocks direct global typography conflicts after staged assembly", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  const visualSpecification = visualSpecificationFixture();
  visualSpecification.designSystem.typography = "One shared editorial type system";
  visualSpecification.pages.push({
    page: "About",
    sections: [{ id: "about", purpose: "Explain the restaurant", layout: "Reading column", content: "Story and values", treatment: "Shared editorial system" }],
  });
  candidate.visualSpecification = visualSpecification;
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import { Routes, Route } from "react-router-dom";
import Home from "./pages/Home.jsx";
import About from "./pages/About.jsx";
export default function App() {
  return <Routes><Route path="/" element={<Home />} /><Route path="/about" element={<About />} /></Routes>;
}`;
  candidate.files.push(
    { path: "frontend/src/pages/Home.jsx", language: "jsx", content: 'import "./home.css"; export default function Home(){return <main className="home-page"><h1>Home</h1></main>}' },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: 'import "./about.css"; export default function About(){return <main className="about-page"><h1>About</h1></main>}' },
    { path: "frontend/src/pages/home.css", language: "css", content: ':root { font-family: "Inter", sans-serif; } .home-page { color: #172033; }' },
    { path: "frontend/src/pages/about.css", language: "css", content: ':root { font-family: Georgia, serif; } .about-page { color: #172033; }' },
  );

  const result = validateCandidate(candidate, { requirements: { pages: ["Home", "About"] } });
  const issue = result.blockingIssues.find((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.token, "font-family");
  assert.deepEqual(issue.affectedFiles, ["frontend/src/pages/home.css", "frontend/src/pages/about.css"]);
});

test("final validation blocks inline fixed-width structural content at the selected mobile viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Stack content within the viewport",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve readable order without horizontal overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{width: "960px"}}><h1>Mobile page</h1></main>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<main>");
  assert.match(issue.message, /960px.*390px/);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{width: "960px", overflowX: "auto"}}><h1>Scrollable board</h1></main>}';
  const accepted = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(accepted.blockingIssues.some((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW"), false);
});

test("final validation blocks full-width structural content whose inline padding exceeds the mobile viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Keep shared shell content aligned without horizontal overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{width:"100%",paddingLeft:"32px",paddingRight:"32px"}}><h1>Mobile content</h1></main>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<main>");
  assert.deepEqual(issue.boxModel, { declaredWidth: "100%", horizontalPadding: "64px", totalWidth: "454px" });
  assert.equal(issue.viewport, "390px");

  const borderBox = JSON.parse(JSON.stringify(candidate));
  borderBox.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{width:"100%",padding:"0 32px",boxSizing:"border-box"}}><h1>Mobile content</h1></main>}';
  const borderBoxResult = validateCandidate(borderBox, { requirements: { devices: ["Mobile"] } });
  assert.equal(borderBoxResult.blockingIssues.some((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW"), false);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{width:"100%",padding:"0 32px",overflowX:"auto"}}><h1>Scrollable board</h1></main>}';
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW"), false);
});

test("final validation blocks fixed card grid tracks that exceed the selected mobile viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Collapse card columns on mobile",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve card content without horizontal overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><div className="cards"><article>One</article><article>Two</article><article>Three</article></div></main>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content += " .cards { display:grid; grid-template-columns:repeat(3, 280px); gap:16px; }";

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_GRID_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, ".cards");
  assert.equal(issue.trackMinimum, "840px");
  assert.equal(issue.viewport, "390px");

  const adaptive = JSON.parse(JSON.stringify(candidate));
  adaptive.files.find((file) => file.path === "frontend/src/style.css").content += " @media (max-width:600px) { .cards { grid-template-columns:1fr; } }";
  const adaptiveResult = validateCandidate(adaptive, { requirements: { devices: ["Mobile"] } });
  assert.equal(adaptiveResult.blockingIssues.some((item) => item.code === "RESPONSIVE_GRID_OVERFLOW"), false);

  const autoFit = JSON.parse(JSON.stringify(candidate));
  autoFit.files.find((file) => file.path === "frontend/src/style.css").content = ".cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:16px; }";
  const autoFitResult = validateCandidate(autoFit, { requirements: { devices: ["Mobile"] } });
  assert.equal(autoFitResult.blockingIssues.some((item) => item.code === "RESPONSIVE_GRID_OVERFLOW"), false);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/style.css").content += " .cards { overflow-x:auto; }";
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_GRID_OVERFLOW"), false);
});

test("final validation blocks non-wrapping flex children whose combined minimum exceeds the mobile viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Wrap card rows on mobile",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve cards without horizontal overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><div className="feature-row"><article className="feature-card">One</article><article className="feature-card">Two</article></div></main>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content += " .feature-row { display:flex; flex-wrap:nowrap; gap:16px; } .feature-card { flex:0 0 240px; }";

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_FLEX_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, ".feature-row");
  assert.equal(issue.childSelector, ".feature-card");
  assert.equal(issue.itemMinimum, "240px");
  assert.equal(issue.itemCount, 2);
  assert.equal(issue.gap, "16px");
  assert.equal(issue.requiredWidth, "496px");
  assert.equal(issue.viewport, "390px");

  const wrapping = JSON.parse(JSON.stringify(candidate));
  wrapping.files.find((file) => file.path === "frontend/src/style.css").content += " @media (max-width:600px) { .feature-row { flex-wrap:wrap; } }";
  const wrappingResult = validateCandidate(wrapping, { requirements: { devices: ["Mobile"] } });
  assert.equal(wrappingResult.blockingIssues.some((item) => item.code === "RESPONSIVE_FLEX_OVERFLOW"), false);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/style.css").content += " .feature-row { overflow-x:auto; }";
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_FLEX_OVERFLOW"), false);
});

test("final validation blocks an opaque fixed header that covers the first mobile heading", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Reserve space so a fixed header never covers the first heading",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <><header className="site-header">Brand</header><main><h1>Important heading</h1></main></>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content += " .site-header { position:fixed; top:0; height:72px; width:100%; z-index:10; background:#fff; } main { padding-top:0; margin-top:0; } main h1 { margin-top:0; padding-top:0; }";

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_POSITIONING_OVERLAP");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, ".site-header");
  assert.equal(issue.contentSelector, "h1");
  assert.equal(issue.headerHeight, "72px");
  assert.equal(issue.contentTop, "0px");
  assert.equal(issue.overlap, "72px");
  assert.equal(issue.viewport, "390px");

  const offset = JSON.parse(JSON.stringify(candidate));
  offset.files.find((file) => file.path === "frontend/src/style.css").content = offset.files.find((file) => file.path === "frontend/src/style.css").content.replace("padding-top:0", "padding-top:72px");
  const offsetResult = validateCandidate(offset, { requirements: { devices: ["Mobile"] } });
  assert.equal(offsetResult.blockingIssues.some((item) => item.code === "RESPONSIVE_POSITIONING_OVERLAP"), false);

  const intentionalOverlay = JSON.parse(JSON.stringify(candidate));
  intentionalOverlay.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <><header className="site-header" data-overlay="true">Brand</header><main><h1>Important heading</h1></main></>}';
  const overlayResult = validateCandidate(intentionalOverlay, { requirements: { devices: ["Mobile"] } });
  assert.equal(overlayResult.blockingIssues.some((item) => item.code === "RESPONSIVE_POSITIONING_OVERLAP"), false);
});

test("final validation blocks a full-width form control whose padding exceeds the mobile viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Stack form controls on mobile",
      imagery: "Keep media fluid",
      mobileComposition: "Keep real form controls usable without horizontal overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><form style={{width:"100%",padding:"0 16px"}}><label>Email<input type="email" aria-label="Email" style={{width:"100%",padding:"0 24px"}} /></label><button type="submit">Submit</button></form></main>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_FORM_CONTROL_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<input>");
  assert.equal(issue.formSelector, "<form>");
  assert.equal(issue.declaredWidth, "100%");
  assert.equal(issue.horizontalPadding, "48px");
  assert.equal(issue.totalWidth, "438px");
  assert.equal(issue.viewport, "390px");

  const borderBox = JSON.parse(JSON.stringify(candidate));
  borderBox.files.find((file) => file.path === "frontend/src/App.jsx").content = borderBox.files.find((file) => file.path === "frontend/src/App.jsx").content.replace('padding:"0 24px"', 'padding:"0 24px",boxSizing:"border-box"');
  const borderBoxResult = validateCandidate(borderBox, { requirements: { devices: ["Mobile"] } });
  assert.equal(borderBoxResult.blockingIssues.some((item) => item.code === "RESPONSIVE_FORM_CONTROL_OVERFLOW"), false);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content.replace('padding:"0 16px"', 'padding:"0 16px",overflowX:"auto"');
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_FORM_CONTROL_OVERFLOW"), false);
});

test("final validation blocks an inline fixed-width table at the selected mobile viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Keep required data columns usable on mobile",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve required table content without horizontal overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><h1>Orders</h1><table style={{width:"720px"}}><thead><tr><th>Order</th><th>Customer</th><th>Status</th></tr></thead><tbody><tr><td>#1042</td><td>Long customer name</td><td>Pending</td></tr></tbody></table></main>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<table>");
  assert.match(issue.message, /720px.*390px/);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content.replace('style={{width:"720px"}}', 'style={{width:"720px",overflowX:"auto"}}');
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_HORIZONTAL_OVERFLOW"), false);
});

test("final validation blocks a clipped inline footer that hides required mobile links", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "Required footer links remain reachable",
      layoutConventions: "One shared shell",
    },
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep shared content within the viewport",
      multiColumn: "Adapt footer link groups on mobile",
      imagery: "Keep media fluid",
      mobileComposition: "Keep required footer links accessible without clipping",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <><main><h1>Restaurant</h1></main><footer style={{height:"48px",overflow:"hidden"}}><h2>Stay connected</h2><nav><a href="/menu">Menu</a><a href="/about">About</a><a href="/contact">Contact</a><a href="/privacy">Privacy</a></nav></footer></>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_CONTENT_CLIPPING");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<footer>");
  assert.equal(issue.height, "48px");
  assert.ok(issue.contentEvidence.meaningfulUnits >= 5);
  assert.ok(issue.contentEvidence.wordCount >= 6);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content.replace('overflow:"hidden"', 'overflowY:"auto"');
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_CONTENT_CLIPPING"), false);
});

test("final validation blocks a clipped inline hero that hides its primary action", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep the hero heading, description, and primary action visible on mobile",
      multiColumn: "Adapt content on mobile",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve hero content without clipping",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <div className="hero" style={{height:"140px",overflow:"hidden"}}><h1>Reserve your table</h1><p>Discover seasonal menus, thoughtful hospitality, and new events every week. Sign up to receive updates about reservations, tastings, chef stories, community dinners, special offers from our kitchen team, and seasonal celebrations for neighborhood guests.</p><button>Book now</button></div>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_CONTENT_CLIPPING");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<div>");
  assert.equal(issue.height, "140px");
  assert.ok(issue.contentEvidence.wordCount >= 35);
  assert.ok(issue.contentEvidence.meaningfulUnits >= 3);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content.replace('overflow:"hidden"', 'overflowY:"auto"');
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_CONTENT_CLIPPING"), false);
});

test("final validation blocks meaningful inline content clipped by a short fixed height", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Let content determine its height",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve all content and controls without clipping",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{height: "140px", overflow: "hidden"}}><h1>Join the club</h1><p>Discover seasonal menus, thoughtful hospitality, and new events every week. Sign up to receive updates about reservations, tastings, chef stories, community dinners, and special offers from our kitchen team.</p><button>Reserve a table</button></main>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_CONTENT_CLIPPING");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "<main>");
  assert.equal(issue.height, "140px");
  assert.ok(issue.contentEvidence.wordCount >= 35);
  assert.ok(issue.contentEvidence.meaningfulUnits >= 3);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main style={{height: "140px", overflowY: "auto"}}><h1>Scrollable board</h1><p>Long content remains available inside this intentionally bounded panel.</p><button>Continue</button></main>}';
  const accepted = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(accepted.blockingIssues.some((item) => item.code === "RESPONSIVE_CONTENT_CLIPPING"), false);
});

test("final validation blocks a responsive image whose fixed height distorts its intrinsic ratio", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Stack content within the viewport",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid and preserve its natural aspect ratio",
      mobileComposition: "Preserve readable media proportions without overflow",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><img src="/hero.jpg" alt="Dining room" width="1200" height="600" style={{width:"100%",height:"240px"}} /></main>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content += " img { max-width:100%; height:auto; }";

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_IMAGE_DISTORTION");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "img");
  assert.equal(issue.intrinsicSize, "1200x600");
  assert.equal(issue.viewport, "390px");
  assert.equal(issue.renderedHeight, "240px");
  assert.equal(issue.expectedHeight, "195px");

  const intentionalCrop = JSON.parse(JSON.stringify(candidate));
  intentionalCrop.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><img src="/hero.jpg" alt="Dining room" width="1200" height="600" style={{width:"100%",height:"240px",objectFit:"cover"}} /></main>}';
  const accepted = validateCandidate(intentionalCrop, { requirements: { devices: ["Mobile"] } });
  assert.equal(accepted.blockingIssues.some((item) => item.code === "RESPONSIVE_IMAGE_DISTORTION"), false);

  const stylesheetCrop = JSON.parse(JSON.stringify(candidate));
  stylesheetCrop.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><img className="hero-image" src="/hero.jpg" alt="Dining room" width="1200" height="600" style={{width:"100%",height:"240px"}} /></main>}';
  stylesheetCrop.files.find((file) => file.path === "frontend/src/style.css").content += " .hero-image { object-fit: cover; }";
  const stylesheetAccepted = validateCandidate(stylesheetCrop, { requirements: { devices: ["Mobile"] } });
  assert.equal(stylesheetAccepted.blockingIssues.some((item) => item.code === "RESPONSIVE_IMAGE_DISTORTION"), false);
});

test("final validation blocks a non-wrapping mobile heading whose letter spacing alone exceeds the viewport", () => {
  const candidate = generatedProject({ styled: true });
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    responsive: {
      navigation: "Keep navigation usable on narrow screens",
      hero: "Keep the heading readable on mobile",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Allow headings to wrap within the 390px viewport",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><h1 style={{fontSize:"64px",whiteSpace:"nowrap",letterSpacing:"8px"}}>NorthstarInternationalCulinaryCollectiveReservations</h1></main>}';

  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_TYPOGRAPHY_OVERFLOW");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.selector, "h1");
  assert.equal(issue.viewport, "390px");
  assert.equal(issue.tokenLength, 52);
  assert.equal(issue.letterSpacing, "8px");
  assert.equal(issue.spacingWidth, "408px");

  const wrapped = JSON.parse(JSON.stringify(candidate));
  wrapped.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><h1 style={{fontSize:"64px",letterSpacing:"8px"}}>NorthstarInternationalCulinaryCollectiveReservations</h1></main>}';
  const wrappedResult = validateCandidate(wrapped, { requirements: { devices: ["Mobile"] } });
  assert.equal(wrappedResult.blockingIssues.some((item) => item.code === "RESPONSIVE_TYPOGRAPHY_OVERFLOW"), false);

  const intentionallyScrollable = JSON.parse(JSON.stringify(candidate));
  intentionallyScrollable.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><h1 style={{fontSize:"64px",whiteSpace:"nowrap",letterSpacing:"8px",overflowX:"auto"}}>NorthstarInternationalCulinaryCollectiveReservations</h1></main>}';
  const scrollResult = validateCandidate(intentionallyScrollable, { requirements: { devices: ["Mobile"] } });
  assert.equal(scrollResult.blockingIssues.some((item) => item.code === "RESPONSIVE_TYPOGRAPHY_OVERFLOW"), false);
});

test("final validation blocks the only route navigation hidden at the selected mobile viewport", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  candidate.visualSpecification = {
    ...visualSpecificationFixture(),
    sharedShell: {
      headerOwner: "frontend/src/App.jsx",
      footerOwner: "frontend/src/App.jsx",
      navigation: "One shared navigation reaches every requested page",
      layoutConventions: "Pages render inside one shared shell",
    },
    responsive: {
      navigation: "Keep route navigation usable on narrow screens",
      hero: "Stack content",
      multiColumn: "Collapse columns",
      imagery: "Keep media fluid",
      mobileComposition: "Preserve page access",
    },
  };
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <><nav id="site-nav" className="site-nav"><a href="/">Home</a><a href="/about">About</a></nav><main><h1>Home</h1></main></>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = '.site-nav { display:flex; gap:1rem; } @media (max-width:600px) { .site-nav { display:none; } }';

  const result = validateCandidate(candidate, { requirements: { pages: ["Home", "About"], devices: ["Mobile"] } });
  const issue = result.blockingIssues.find((item) => item.code === "RESPONSIVE_NAVIGATION_INACCESSIBLE");

  assert.equal(result.valid, false);
  assert.ok(issue);
  assert.equal(issue.componentPath, "frontend/src/App.jsx");
  assert.equal(issue.selector, "#site-nav");
  assert.equal(issue.viewport, "390px");
  assert.deepEqual(issue.navigationDestinations, ["/", "/about"]);
});

test("blocking frontend dependency failures stop initial generation before finalization", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};

  try {
    for (const packageName of ["lucide-react", "unsupported-preview-package"]) {
      let calls = 0;
      global.fetch = async () => {
        calls += 1;
        const candidate = generatedProject({ styled: true });
        candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import "${packageName}"; export default function App() { return <main><h1>Restaurant</h1></main>; }`;
        return mockProviderResponse(candidate);
      };

      await assert.rejects(generateProject({
        project: { prompt: "Create a valid responsive restaurant site" },
        requirements: {},
        visualReferences: [],
        assetManifest: [],
      }), (error) => error.code === "INVALID_GENERATED_PROJECT"
        && error.issueCodes.includes(packageName === "lucide-react"
          ? "UNDECLARED_FRONTEND_DEPENDENCY"
          : "UNSUPPORTED_FRONTEND_DEPENDENCY"));
      assert.equal(calls, 1, `${packageName} must fail before any repair or finalization request`);
    }
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("frontend dependency failures remain blocking when introduced by quality repair", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(generatedProject());
    const repaired = generatedProject({ styled: true });
    repaired.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import "lucide-react"; export default function App() { return <main><h1>Restaurant</h1></main>; }';
    return mockRepairResponse(repaired);
  };

  try {
    await assert.rejects(generateProject({
      project: { prompt: "Create a valid responsive restaurant site" },
      requirements: {},
      visualReferences: [],
      assetManifest: [],
    }), (error) => error.code === "QUALITY_REPAIR_FAILED"
      && /UNDECLARED_FRONTEND_DEPENDENCY/.test(error.message));
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("complete static missing routes become initial repair targets", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <><nav><a href="/contact">Contact</a></nav><Routes><Route path="/" element={<main>Home</main>} /></Routes></>; }';
  const result = validateCandidate(candidate, { requirements: {} });

  assert.equal(result.valid, false);
  assert.ok(result.blockingIssues.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"));
  assert.equal(result.advisoryIssues.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("complete static routing resolves plain relative anchors without guessing router-relative destinations", () => {
  const missingRelativeRoute = enableSupportedRouteTree(generatedProject({ styled: true }));
  missingRelativeRoute.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <><nav><a href="about?tab=team">About</a></nav><Routes><Route path="/" element={<main>Home</main>} /></Routes></>; }';
  const missingResult = validateCandidate(missingRelativeRoute, { requirements: {} });
  const missingIssue = missingResult.blockingIssues.find((issue) => issue.code === "MISSING_INTERNAL_ROUTE");

  assert.equal(missingResult.valid, false);
  assert.ok(missingIssue);
  assert.equal(missingIssue.destination, "/about");
  assert.equal(missingIssue.path, "frontend/src/App.jsx");

  const safeDestinations = enableSupportedRouteTree(generatedProject({ styled: true }));
  safeDestinations.files.find((file) => file.path === "frontend/src/App.jsx").content = `
    import { Routes, Route, Link } from "react-router-dom";
    export default function App() {
      const dynamicDestination = "/runtime-selected";
      return <>
        <nav>
          <a href="about?tab=team">About</a>
          <a href="#team">Team section</a>
          <a href="?tab=details">Current-page query</a>
          <a href="mailto:hello@example.com">Email</a>
          <a href="tel:+123456789">Call</a>
          <a href="https://example.com/docs">External documentation</a>
          <a href={dynamicDestination}>Dynamic destination</a>
          <Link to="router-relative-child">Router-relative destination</Link>
        </nav>
        <Routes>
          <Route path="/" element={<main>Home</main>} />
          <Route path="/about" element={<main><section id="team">About</section></main>} />
        </Routes>
      </>;
    }
  `;
  const safeResult = validateCandidate(safeDestinations, { requirements: {} });

  assert.equal(safeResult.valid, true);
  assert.equal(safeResult.blockingIssues.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);
  assert.equal(safeResult.advisoryIssues.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("complete static missing routes use the existing single initial repair attempt", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const calls = [];
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const broken = enableSupportedRouteTree(generatedProject({ styled: true }));
  broken.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <><nav><a href="/contact">Contact</a></nav><Routes><Route path="/" element={<main>Home</main>} /></Routes></>; }';
  const repaired = enableSupportedRouteTree(generatedProject({ styled: true }));
  repaired.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <><nav><a href="/contact">Contact</a></nav><Routes><Route path="/" element={<main>Home</main>} /><Route path="/contact" element={<main>Contact</main>} /></Routes></>; }';
  global.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return calls.length === 1
      ? mockProviderResponse(broken)
      : mockProviderResponse({
        files: [repaired.files.find((file) => file.path === "frontend/src/App.jsx")]
          .map(({ path, content }) => ({ path, content })),
      });
  };

  try {
    const result = await generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: {},
      visualReferences: [],
      assetManifest: [],
    });
    assert.equal(calls.length, 2);
    assert.equal(validateFrontendQuality(result.generatedFiles).some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("incomplete route evidence remains advisory and does not trigger repair", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { const route = "/contact"; return <><nav><a href="/contact">Contact</a></nav><Routes><Route path="/" element={<main>Home</main>} /><Route path={route} element={<main>Contact</main>} /></Routes></>; }';
  const result = validateCandidate(candidate, { requirements: {} });
  const issue = result.advisoryIssues.find((item) => item.code === "MISSING_INTERNAL_ROUTE");

  assert.equal(result.valid, true);
  assert.ok(issue);
  assert.equal(issue.routeCompleteness, "inconclusive");
  assert.equal(result.blockingIssues.some((item) => item.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("incomplete static route elements cannot promote missing destinations to repair", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <><nav><a href="/other">Other</a></nav><Routes><Route path="/" element={<main>Home</main>} /><Route path="/contact" element={null} /></Routes></>; }';
  const result = validateCandidate(candidate, { requirements: {} });
  const issue = result.advisoryIssues.find((item) => item.code === "MISSING_INTERNAL_ROUTE");

  assert.equal(result.valid, true);
  assert.ok(issue);
  assert.equal(issue.destination, "/other");
  assert.equal(issue.routeCompleteness, "inconclusive");
  assert.equal(result.blockingIssues.some((item) => item.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("requested pages reject empty native and fragment route elements while accepting meaningful composition", () => {
  const routeCases = [
    {
      name: "empty native element",
      element: "<div />",
    },
    {
      name: "empty fragment",
      element: "<></>",
    },
    {
      name: "nested empty native element",
      element: "<div><span /></div>",
    },
  ];

  for (const validationOptions of [{ initialWholeProject: true }, {}]) {
    for (const routeCase of routeCases) {
      const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
      candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `import { Routes, Route } from "react-router-dom"; export default function App() { return <Routes><Route path="/events" element={${routeCase.element}} /></Routes>; }`;
      const result = validateCandidate(candidate, { requirements: { pages: ["Events"] } }, validationOptions);
      const issue = result.blockingIssues.find((item) => item.code === "REQUESTED_PAGE_DESTINATION_MISSING");

      assert.equal(result.valid, false, `${routeCase.name} (${validationOptions.initialWholeProject ? "whole" : "staged"})`);
      assert.ok(issue, `${routeCase.name} (${validationOptions.initialWholeProject ? "whole" : "staged"})`);
      assert.deepEqual(issue.pages, ["Events"], `${routeCase.name} (${validationOptions.initialWholeProject ? "whole" : "staged"})`);
    }
  }

  const meaningfulNative = enableSupportedRouteTree(generatedProject({ styled: true }));
  meaningfulNative.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <Routes><Route path="/events" element={<main><section><h1>Events</h1></section></main>} /></Routes>; }';
  const meaningfulNativeResult = validateCandidate(meaningfulNative, { requirements: { pages: ["Events"] } }, { initialWholeProject: true });
  assert.equal(meaningfulNativeResult.blockingIssues.some((item) => item.code === "REQUESTED_PAGE_DESTINATION_MISSING"), false);

  const componentRoute = enableSupportedRouteTree(generatedProject({ styled: true }));
  componentRoute.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; import Events from "./pages/Events.jsx"; export default function App() { return <Routes><Route path="/events" element={<Events />} /></Routes>; }';
  componentRoute.files.push({ path: "frontend/src/pages/Events.jsx", language: "jsx", content: "export default function Events() { return <main><h1>Events</h1></main>; }" });
  const componentResult = validateCandidate(componentRoute, { requirements: { pages: ["Events"] } }, { initialWholeProject: true });
  assert.equal(componentResult.blockingIssues.some((item) => item.code === "REQUESTED_PAGE_DESTINATION_MISSING"), false);
});

test("initial multi-page candidates require strict composition evidence while follow-ups retain optional analysis", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = "export default function App() { return <main><h1>Home</h1><section><h2>About</h2></section></main>; }";
  const context = { requirements: { pages: ["Home", "About"] } };

  for (const path of ["legacy staged", "integrated staged", "whole-project"]) {
    const result = validateCandidate(candidate, context, { isFollowUp: false, initialWholeProject: true });
    const issue = result.blockingIssues.find((item) => item.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");
    assert.ok(issue, `${path} initial validation must fail closed for ambiguous page composition`);
    assert.deepEqual(issue.pages, ["Home", "About"], `${path} reports every unproven requested page`);
  }

  const followUp = validateCandidate(candidate, { ...context, existingGeneratedFiles: candidate.files }, { isFollowUp: true });
  assert.equal(followUp.blockingIssues.some((item) => item.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"), false);
});

test("initial route repair eligibility remains disabled for follow-up validation", () => {
  const candidate = enableSupportedRouteTree(generatedProject({ styled: true }));
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import { Routes, Route } from "react-router-dom"; export default function App() { return <><nav><a href="/contact">Contact</a></nav><Routes><Route path="/" element={<main>Home</main>} /></Routes></>; }';
  const result = validateCandidate(candidate, { requirements: {}, existingGeneratedFiles: candidate.files }, { isFollowUp: true });
  const issue = result.advisoryIssues.find((item) => item.code === "MISSING_INTERNAL_ROUTE");

  assert.equal(result.valid, true);
  assert.ok(issue);
  assert.equal(result.blockingIssues.some((item) => item.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("form quality warnings remain advisory and do not invalidate a candidate", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App() { return <><form><input /></form><main><h1>Restaurant</h1></main></>; }';
  const result = validateCandidate(candidate, { requirements: {} });

  assert.equal(result.valid, true);
  assert.equal(result.blockingIssues.some((issue) => issue.code === "FORM_QUALITY_WARNING"), false);
  assert.ok(result.advisoryIssues.some((issue) => issue.code === "FORM_QUALITY_WARNING"));
});

test("responsive and visual consistency warnings remain advisory", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App() { return <main><div className="page">Cards</div></main>; }';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = ".page { display:grid; grid-template-columns:repeat(3, 1fr); } .card { padding:1rem; } .card { padding:2rem; }";
  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });

  assert.equal(result.valid, true);
  assert.equal(result.blockingIssues.some((issue) => ["RESPONSIVE_LAYOUT_WARNING", "VISUAL_CONSISTENCY_WARNING"].includes(issue.code)), false);
  assert.ok(result.advisoryIssues.some((issue) => issue.code === "RESPONSIVE_LAYOUT_WARNING"));
  assert.ok(result.advisoryIssues.some((issue) => issue.code === "VISUAL_CONSISTENCY_WARNING"));
});

test("image, navigation, and component-integration findings remain advisory", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `export default function App() { return <>
    <nav className="desktop-nav"><ul><li><a href="/">Home</a></li></ul></nav>
    <nav className="mobile-nav"><ul><li><a href="/">Home</a></li></ul></nav>
    <main><img className="portfolio-card" src="https://example.com/work.jpg" /></main>
  </>; }`;
  const result = validateCandidate(candidate, { requirements: {} });

  assert.equal(result.valid, true);
  const codes = result.advisoryIssues.map((issue) => issue.code);
  assert.ok(codes.includes("IMAGE_IMPLEMENTATION_WARNING"));
  assert.ok(codes.includes("NAVIGATION_COMPOSITION_WARNING"));
  assert.ok(codes.includes("COMPONENT_STYLE_COVERAGE_WARNING"));
  assert.equal(result.blockingIssues.some((issue) => codes.includes(issue.code)), false);
});

test("nonfunctional controls block final validation while accessibility and motion findings remain advisory", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = '<main><nav><a>Home</a><a href="#">About</a></nav><button>Save</button><button /></main>';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content += " .hero { animation: fade-in 600ms ease; }";
  const result = validateCandidate(candidate, { requirements: {} });

  assert.equal(result.valid, false);
  assert.ok(result.blockingIssues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"));
  assert.ok(result.advisoryIssues.some((issue) => issue.code === "ACCESSIBLE_CONTROL_WARNING"));
  assert.ok(result.advisoryIssues.some((issue) => issue.code === "MOTION_ACCESSIBILITY_WARNING"));
  assert.equal(result.advisoryIssues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"), false);

  const workingInteraction = generatedProject({ styled: true });
  workingInteraction.files.find((file) => file.path === "frontend/src/App.jsx").content = `
    import { useState } from "react";
    export default function App() {
      const [saved, setSaved] = useState(false);
      return <main>
        <a href="https://example.com/docs">Documentation</a>
        <button type="button" onClick={() => setSaved(true)}>Save changes</button>
        {saved ? <p role="status">Saved</p> : null}
      </main>;
    }
  `;
  const workingResult = validateCandidate(workingInteraction, { requirements: { features: ["Save changes"] } });

  assert.equal(workingResult.valid, true);
  assert.equal(workingResult.blockingIssues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"), false);
});

test("final validation blocks objectively empty inline button handlers without rejecting legitimate activation paths", () => {
  const emptyHandlers = [
    "onClick={() => {}}",
    "onClick={function () {}}",
    "onClick={() => null}",
    "onClick={() => { return false; }}",
    "onClick={() => void 0}",
    "onClick={null}",
    "onClick={false}",
    "onClick",
  ];

  for (const handler of emptyHandlers) {
    const candidate = generatedProject({ styled: true });
    candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `export default function App() {
      return <main><button type="button" ${handler}>Save changes</button></main>;
    }`;
    const result = validateCandidate(candidate, { requirements: { features: ["Save changes"] } });

    assert.equal(result.valid, false, handler);
    assert.ok(result.blockingIssues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"
      && issue.path === "frontend/src/App.jsx"
      && /objectively empty inline onClick handler/.test(issue.message)), handler);
  }

  const legitimate = generatedProject({ styled: true });
  legitimate.files.find((file) => file.path === "frontend/src/App.jsx").content = `
    import { useState } from "react";
    export default function App() {
      const [saved, setSaved] = useState(false);
      const submit = (event) => { event.preventDefault(); setSaved(true); };
      return <main>
        <a href="https://example.com/docs">Documentation</a>
        <button type="button" onClick={() => setSaved(true)}>Save changes</button>
        <div onClick={() => setSaved(true)}><button type="button" onClick={() => {}}>Delegated save</button></div>
        <form onSubmit={submit}>
          <label htmlFor="email">Email</label>
          <input id="email" required style={{ padding: "0.75rem" }} />
          <button onClick={() => {}} style={{ padding: "0.75rem" }}>Submit</button>
        </form>
        <button type="button" disabled onClick={() => {}}>Unavailable</button>
        {saved ? <p role="status">Saved</p> : null}
      </main>;
    }
  `;
  const legitimateResult = validateCandidate(legitimate, { requirements: { features: ["Save changes"] } });

  assert.equal(legitimateResult.valid, true);
  assert.equal(legitimateResult.blockingIssues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"), false);
});

test("an empty frontend-only form submission handler cannot satisfy a required form feature", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a frontend-only client-side contact form for a static website." },
    requirements: {
      projectType: "Website",
      targetAudience: "Visitors",
      pages: ["Contact"],
      features: ["Contact form"],
      devices: ["Desktop"],
    },
  });
  assert.equal(generationPlanRequiresBackend(generationPlan), false);

  const candidate = generatedProject({ styled: true });
  candidate.project.stack = ["React", "Vite"];
  candidate.project.entrypoints = { frontend: "frontend/src/main.jsx" };
  candidate.files = candidate.files.filter((file) => !file.path.startsWith("backend/"));
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `
    export default function App() {
      return <main><form onSubmit={() => {}}>
        <label htmlFor="email">Email</label>
        <input id="email" style={{ padding: "0.75rem" }} />
        <button type="submit" style={{ padding: "0.75rem" }}>Send</button>
      </form></main>;
    }
  `;

  const validation = validateCandidate(candidate, { requirements: {}, generationPlan });
  appendFeatureObligationEvidence(validation, {
    generationPlan,
    collectEvidence: () => acceptedFeatureEvidence(generationPlan),
  });

  assert.equal(validation.valid, false);
  assert.ok(validation.blockingIssues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"
    && /objectively empty onSubmit handler/.test(issue.message)));
});

test("external image attribution findings remain advisory and user uploads need no external credit", () => {
  const candidate = generatedProject({ styled: true });
  const imageUrl = "https://images.unsplash.com/photo-123?ixid=abc";
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = `<main><img src="${imageUrl}" alt="Creative studio" /></main>`;
  const externalAsset = {
    assetId: "unsplash-photo-123",
    source: "unsplash",
    trustedReference: imageUrl,
    sourcePageUrl: "https://unsplash.com/photos/photo-123?utm_source=devpilot_ai&utm_medium=referral",
    photographerName: "A Photographer",
    attributionUrl: "https://unsplash.com/@photographer?utm_source=devpilot_ai&utm_medium=referral",
    attributionText: "Photo by A Photographer on Unsplash",
  };
  const result = validateCandidate(candidate, { requirements: {}, assetManifest: [externalAsset] });
  assert.equal(result.valid, true);
  assert.equal(result.blockingIssues.some((issue) => issue.code === "EXTERNAL_IMAGE_ATTRIBUTION_WARNING"), false);
  assert.ok(result.advisoryIssues.some((issue) => issue.code === "EXTERNAL_IMAGE_ATTRIBUTION_WARNING"));

  const upload = validateCandidate(candidate, { requirements: {}, assetManifest: [{ ...externalAsset, assetId: "upload-123", source: "cloudinary" }] });
  assert.equal(upload.advisoryIssues.some((issue) => issue.code === "EXTERNAL_IMAGE_ATTRIBUTION_WARNING"), false);
});

test("repairCandidateOnce skips advisory-only findings and preserves its input on provider failure", async () => {
  const candidate = generatedProject({ styled: true });
  const original = JSON.stringify(candidate);
  const providerPayload = { model: "gpt-4.1-mini", messages: createProviderMessages({}) };
  const advisoryOnly = await repairCandidateOnce(candidate, {
    blockingIssues: [],
    advisoryIssues: [{ code: "INSPIRATION_FIDELITY_MISMATCH" }],
  }, {}, { providerPayload, apiKey: "test-key", generationId: "repair-advisory-only", deadlineAt: Date.now() + 10000 });
  assert.strictEqual(advisoryOnly, candidate);

  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error("simulated provider failure"); };
  try {
    await assert.rejects(repairCandidateOnce(candidate, {
      blockingIssues: [{ category: "quality", code: "UNSTYLED_NAVIGATION", message: "Fix navigation styles." }],
      advisoryIssues: [],
    }, {}, { providerPayload, apiKey: "test-key", generationId: "repair-failure-preservation", deadlineAt: Date.now() + 100000 }), /provider|repair/i);
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(JSON.stringify(candidate), original);
});

test("responsive device contract contains exactly the selected targets", () => {
  const desktop = buildResponsiveDeviceContract({ requirements: { devices: ["Desktop"] } });
  assert.match(desktop, /Selected target devices: Desktop/);
  assert.match(desktop, /1440px/);
  assert.doesNotMatch(desktop, /768px|390px/);

  const tabletMobile = buildResponsiveDeviceContract({ requirements: { devices: ["Tablet", "Mobile"] } });
  assert.match(tabletMobile, /Selected target devices: Tablet, Mobile/);
  assert.match(tabletMobile, /768px/);
  assert.match(tabletMobile, /390px/);
  assert.doesNotMatch(tabletMobile, /1440px/);

  const all = buildResponsiveDeviceContract({ requirements: { devices: ["Desktop", "Tablet", "Mobile"] } });
  assert.match(all, /1440px/);
  assert.match(all, /768px/);
  assert.match(all, /390px/);

  const empty = buildResponsiveDeviceContract({ requirements: { devices: [] } });
  const missing = buildResponsiveDeviceContract({});
  assert.match(empty, /Selected target devices: none specified/);
  assert.match(missing, /No device-specific viewport requirement/);
});

test("initial and follow-up provider messages carry the responsive device contract", () => {
  const messages = createProviderMessages({
    project: { prompt: "Build a portfolio" },
    requirements: { devices: ["Mobile"] },
  });
  const serialized = JSON.stringify(messages);
  assert.match(serialized, /RESPONSIVE DEVICE CONTRACT/);
  assert.match(serialized, /390px/);
  assert.doesNotMatch(serialized, /1440px|768px/);
  assert.match(serialized, /Do not invent additional device targets/);
});

test("provider messages preserve selected primary and secondary color requirements", () => {
  const context = {
    requirements: {
      designPreferences: ["Primary Color: Slate (#334155)", "Secondary Color: Rose (#E11D48)"],
    },
  };
  const contract = buildColorRequirementContract(context);
  const serialized = JSON.stringify(createProviderMessages(context));

  assert.match(contract, /Primary Color: Slate \(#334155\)/);
  assert.match(contract, /Secondary Color: Rose \(#E11D48\)/);
  assert.match(serialized, /COLOR REQUIREMENT CONTRACT/);
  assert.match(serialized, /must form the site's visual color system/);
  assert.match(serialized, /Do not substitute unrelated accent hues/);
  assert.match(serialized, /default blue accent when blue was not requested/);
  assert.match(serialized, /Neutral white, black, gray/);
});

test("missing color preferences produce safe color instructions without inventing selections", () => {
  const contract = buildColorRequirementContract({ requirements: {} });

  assert.match(contract, /No explicit primary or secondary color preference was provided/);
  assert.doesNotMatch(contract, /Primary Color: Slate|Secondary Color: Rose/);
});

test("provider messages carry category-aware visual composition and interaction guidance", () => {
  const serialized = JSON.stringify(createProviderMessages({
    project: { prompt: "Create a video editor portfolio" },
    requirements: { pages: ["Home", "Work", "About"], devices: ["Desktop", "Mobile"] },
  }));

  assert.match(serialized, /CATEGORY-AWARE VISUAL PLANNING/);
  assert.match(serialized, /Creative portfolio, video editor, photographer, or agency/);
  assert.match(serialized, /real project\/showreel media when trusted content assets exist/);
  assert.match(serialized, /COMPOSITION QUALITY/);
  assert.match(serialized, /varied scale, aspect ratios, metadata/);
  assert.match(serialized, /SHARED SHELL AND COMPOSITION CONTRACT/);
  assert.match(serialized, /one primary site navigation structure/);
  assert.match(serialized, /INTERACTION AND MOTION CONTRACT/);
  assert.match(serialized, /prefers-reduced-motion fallback/);
  assert.match(serialized, /every visible navigation link must have a meaningful route/);
  assert.match(serialized, /honest submission feedback/);
  assert.match(serialized, /keyboard and touch usable/);
});

test("provider messages require attribution for sourced images without requiring it for uploads", () => {
  const serialized = JSON.stringify(createProviderMessages({
    assetManifest: [{
      assetId: "unsplash-photo-123",
      source: "unsplash",
      trustedReference: "https://images.unsplash.com/photo-123?ixid=abc",
      sourcePageUrl: "https://unsplash.com/photos/photo-123?utm_source=devpilot_ai&utm_medium=referral",
      photographerName: "A Photographer",
      attributionUrl: "https://unsplash.com/@photographer?utm_source=devpilot_ai&utm_medium=referral",
    }],
  }));
  assert.match(serialized, /source=unsplash/);
  assert.match(serialized, /visible.*credit|readable.*credit/i);
  assert.match(serialized, /do not add.*user-uploaded/i);
});

test("one targeted repair fixes objective unstyled navigation while preserving the complete output", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const calls = [];
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return calls.length === 1 ? mockProviderResponse(generatedProject()) : mockRepairResponse(generatedProject({ styled: true }));
  };

  try {
    const result = await generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home"] },
      visualReferences: [],
      assetManifest: [],
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].max_completion_tokens, 32768);
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/src/style.css").content.includes("@media"), true);
    assert.deepEqual(validateFrontendQuality(result.generatedFiles), []);
    assert.match(calls[1].messages.at(-1).content, /smallest changes/i);
    assert.equal(calls[1].messages.at(-2).role, "assistant");
    assert.deepEqual(Object.keys(JSON.parse(calls[1].messages.at(-2).content)), ["files"]);
    assert.equal(calls[1].messages.at(-1).content.includes("Return JSON only with this exact patch shape"), true);
    assert.equal(calls[1].response_format.type, "json_schema");
    assert.equal(calls[1].response_format.json_schema.name, "devpilot_quality_repair_patch");
    assert.equal(calls[1].response_format.json_schema.strict, true);
    assert.equal(calls[1].response_format.json_schema.schema.additionalProperties, false);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("quality repair accepts a fenced JSON patch and still runs normal validation", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async (_url, options) => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(generatedProject());
    const repaired = generatedProject({ styled: true });
    const patch = {
      files: repaired.files
        .filter((file) => ["frontend/src/main.jsx", "frontend/src/App.jsx", "frontend/src/style.css"].includes(file.path))
        .map(({ path, content }) => ({ path, content })),
    };
    const content = `\u0060\u0060\u0060json\n${JSON.stringify(patch)}\n\u0060\u0060\u0060`;
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content } }] }) };
  };
  try {
    const result = await generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home"] },
      visualReferences: [],
      assetManifest: [],
    });
    assert.equal(calls, 2);
    assert.deepEqual(validateFrontendQuality(result.generatedFiles), []);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("quality repair accepts text-part content arrays for responsive image fixes", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App() { return <><nav><ul><li><a href="/">Menu</a></li></ul></nav><main><img className="hero-image" src="/profile.png" alt="Profile" /><h1>Restaurant</h1></main></>; }';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = "nav { display:flex; gap:1rem; flex-wrap:wrap; } .hero-image { width:800px; } a { color:#222; text-decoration:none; }";
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(candidate);
    const repaired = {
      files: [
        { path: "frontend/src/App.jsx", content: candidate.files.find((file) => file.path === "frontend/src/App.jsx").content },
        { path: "frontend/src/style.css", content: "nav { display:flex; gap:1rem; flex-wrap:wrap; } nav ul { list-style:none; margin:0; padding:0; } .hero-image { width:100%; max-width:100%; height:auto; } a { color:#222; text-decoration:none; }" },
      ],
    };
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: [{ type: "text", text: JSON.stringify(repaired) }] } }] }) };
  };
  try {
    const initialIssues = validateFrontendQuality(candidate.files, { devices: ["Mobile"] });
    assert.ok(initialIssues.some((issue) => issue.code === "RESPONSIVE_IMAGE_OVERFLOW"));
    const result = await generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home"], devices: ["Mobile"] },
      visualReferences: [],
      assetManifest: [],
    });
    assert.equal(calls, 2);
    assert.deepEqual(validateFrontendQuality(result.generatedFiles, { devices: ["Mobile"] }), []);
    assert.equal(validateGeneratedProject({ schemaVersion: 1, project: candidate.project, files: result.generatedFiles }).valid, true);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("malformed repair JSON remains rejected with shape-only diagnostics", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const previousError = console.error;
  const logs = [];
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.error = (...args) => logs.push(args.join(" "));
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(generatedProject());
    const content = "```json\n{\"files\":[\n```";
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content } }] }) };
  };
  try {
    let propagatedError;
    await assert.rejects(generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home"] },
      visualReferences: [],
      assetManifest: [],
    }), (error) => {
      propagatedError = error;
      return error.code === "QUALITY_REPAIR_PROVIDER_FAILED" && error.providerErrorCategory === "invalid_json";
    });
    const diagnostic = logs.find((line) => line.includes("provider-response-parse"));
    assert.match(diagnostic, /responseShape/);
    assert.match(diagnostic, /fencedJson/);
    assert.match(diagnostic, /"parsingStage":"json-parse"/);
    assert.match(diagnostic, /"parserError":\{"name":"SyntaxError","position":/);
    assert.doesNotMatch(diagnostic, /frontend\/src\/|files/);
    const loggedDiagnostic = JSON.parse(diagnostic.slice(diagnostic.indexOf("{")));
    assert.deepEqual(propagatedError.providerParseDiagnostics, {
      parsingStage: loggedDiagnostic.parsingStage,
      finishReason: loggedDiagnostic.finishReason,
      refusalIndicator: loggedDiagnostic.refusalIndicator,
      responseShape: loggedDiagnostic.responseShape,
      parserError: loggedDiagnostic.parserError,
    });
    assert.doesNotMatch(JSON.stringify(propagatedError.providerParseDiagnostics), /data:image|redacted|frontend\/src/);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("unsupported repair content arrays remain rejected with sanitized extraction diagnostics", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const previousError = console.error;
  const logs = [];
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.error = (...args) => logs.push(args.join(" "));
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(generatedProject());
    return {
      ok: true,
      json: async () => ({
        choices: [{
          finish_reason: "stop",
          message: {
            content: [
              { type: "text", text: '{"files":[]}' },
              { type: "image_url", image_url: { url: "data:image/png;base64,redacted" } },
            ],
          },
        }],
      }),
    };
  };
  try {
    await assert.rejects(generateProject({
      project: { prompt: "Create a polished responsive restaurant site" },
      requirements: { pages: ["Home"] },
      visualReferences: [],
      assetManifest: [],
    }), (error) => error.code === "QUALITY_REPAIR_PROVIDER_FAILED" && error.providerErrorCategory === "missing_content");
    const diagnostic = logs.find((line) => line.includes("provider-response-parse"));
    assert.ok(diagnostic);
    assert.match(diagnostic, /"parsingStage":"content-normalization"/);
    assert.match(diagnostic, /"isArray":true/);
    assert.match(diagnostic, /"contentLength":2/);
    assert.match(diagnostic, /"arrayItemTypes"/);
    assert.match(diagnostic, /"arrayItemKeys"/);
    assert.match(diagnostic, /"finishReason":"stop"/);
    assert.match(diagnostic, /"refusalIndicator":false/);
    assert.doesNotMatch(diagnostic, /data:image|redacted|files":\[\]/);
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("failed repair is bounded to one attempt and returns actionable diagnostics", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(generatedProject());
    const repair = generatedProject();
    repair.files.find((file) => file.path === "frontend/src/main.jsx").content += "\n";
    return mockRepairResponse(repair);
  };

  try {
    await assert.rejects(generateProject({
      project: { prompt: "Create a responsive restaurant site" },
      requirements: {},
      visualReferences: [],
      assetManifest: [],
    }), (error) => error.code === "QUALITY_REPAIR_FAILED" && /after one targeted repair attempt/i.test(error.message) && /navigation/i.test(error.message));
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("a missing imported stylesheet is restored before provider repair from existing project styles", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const candidate = generatedProject();
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import App from "./App.jsx"; import "./index.css"; createRoot(document.getElementById("root")).render(<App />);';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = "nav { display:flex; } nav ul { list-style:none; margin:0; padding:0; }";
  global.fetch = async () => { calls += 1; return mockProviderResponse(candidate); };
  try {
    const result = await generateProject({ project: { prompt: "A responsive restaurant site" }, requirements: {}, visualReferences: [], assetManifest: [] });
    const generatedCss = result.generatedFiles.find((file) => file.path === "frontend/src/index.css");
    assert.equal(calls, 1);
    assert.match(generatedCss.content, /@import ["']\.\/style\.css["']/);
    assert.deepEqual(validateFrontendQuality(result.generatedFiles), []);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("recovered stylesheet survives targeted quality repair and final generation output", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const candidate = generatedProject();
  candidate.files.find((file) => file.path === "frontend/src/main.jsx").content = 'import App from "./App.jsx"; import "./index.css"; createRoot(document.getElementById("root")).render(<App />);';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = "nav { display:flex; } nav ul { list-style:none; margin:0; padding:0; }";
  const app = candidate.files.find((file) => file.path === "frontend/src/App.jsx");
  app.content = app.content.replace("<nav>", '<nav className="flex">');
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(candidate);
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ files: [{ path: "frontend/src/App.jsx", content: app.content.replace(' className="flex"', "") }] }) } }] }) };
  };
  try {
    const result = await generateProject({ project: { prompt: "A responsive restaurant site" }, requirements: {}, visualReferences: [], assetManifest: [] });
    assert.equal(calls, 2);
    assert.ok(result.generatedFiles.some((file) => file.path === "frontend/src/index.css"));
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/src/App.jsx").content.includes('className="flex"'), false);
    assert.deepEqual(validateFrontendQuality(result.generatedFiles), []);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("normal generation adds a concise README only when absent and preserves an existing README", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const noReadme = generatedProject({ styled: true });
  noReadme.files = noReadme.files.filter((file) => file.path !== "README.md");
  global.fetch = async () => mockProviderResponse(noReadme);
  try {
    const result = await generateProject({ project: { prompt: "A responsive restaurant site" }, requirements: {}, visualReferences: [], assetManifest: [] });
    const readme = result.generatedFiles.find((file) => file.path === "README.md");
    assert.equal(readme.language, "markdown");
    assert.match(readme.content, /# Restaurant/);
    assert.match(readme.content, /A responsive restaurant website/);
    assert.match(readme.content, /frontend\/src\/App\.jsx/);
    assert.match(readme.content, /React/);

    const existing = generatedProject({ styled: true });
    const originalContent = existing.files.find((file) => file.path === "README.md").content;
    global.fetch = async () => mockProviderResponse(existing);
    const preserved = await generateProject({ project: { prompt: "A responsive restaurant site" }, requirements: {}, visualReferences: [], assetManifest: [] });
    assert.equal(preserved.generatedFiles.find((file) => file.path === "README.md").content, originalContent);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("missing required files are recovered or fail through the staged path", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const candidate = generatedProject({ styled: true });
  candidate.files = candidate.files.filter((file) => !["README.md", "backend/src/app.js"].includes(file.path));
  global.fetch = async () => mockProviderResponse(candidate);
  try {
    await assert.rejects(generateProject({ project: { prompt: "A responsive restaurant site" }, visualReferences: [], assetManifest: [] }),
      (error) => error.code === "GENERATION_MANIFEST_INVALID");
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("repair provider failure is distinct from repair validation and preserves initial rule findings", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const previousError = console.error;
  const logs = [];
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.error = (...args) => logs.push(args.join(" "));
  global.fetch = async () => {
    calls += 1;
    return calls === 1 ? mockProviderResponse(generatedProject()) : { ok: false, status: 503 };
  };

  try {
    await assert.rejects(generateProject({
      project: { prompt: "Create a responsive restaurant site" },
      requirements: {}, visualReferences: [], assetManifest: [],
    }, { generationId: "gen-repair-test" }), (error) => error.code === "QUALITY_REPAIR_PROVIDER_FAILED"
      && error.generationId === "gen-repair-test"
      && error.phase === "quality-repair"
      && error.providerErrorCategory === "server_error"
      && /UNSTYLED_NAVIGATION/.test(error.message)
      && /repair-provider-http/.test(error.message)
      && /HTTP 503/.test(error.message));
    assert.equal(calls, 2);
    assert.match(logs.join("\n"), /initialIssueCodes.*UNSTYLED_NAVIGATION/);
    assert.match(logs.join("\n"), /upstreamStatus.*503/);
    assert.doesNotMatch(logs.join("\n"), /test-only|Authorization|Bearer/);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("repair output that remains invalid reports both original and remaining quality rules", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return mockProviderResponse(generatedProject());
    const repair = generatedProject();
    repair.files.find((file) => file.path === "frontend/src/main.jsx").content += "\n";
    return mockRepairResponse(repair);
  };
  try {
    await assert.rejects(generateProject({
      project: { prompt: "Create a responsive restaurant site" },
      requirements: {}, visualReferences: [], assetManifest: [],
    }), (error) => error.code === "QUALITY_REPAIR_FAILED"
      && /initial frontend quality checks failed \(1\)/i.test(error.message)
      && /UNSTYLED_NAVIGATION/.test(error.message)
      && /repair-quality-check/.test(error.message)
      && /REPAIR_QUALITY_NOT_PASSED/.test(error.message)
      && /repair validation findings \(1\): UNSTYLED_NAVIGATION/i.test(error.message));
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("repair request retains original multimodal prompt and reference parts", () => {
  const original = { model: "gpt-4.1-mini", messages: [{ role: "system", content: "Rules" }, { role: "user", content: [{ type: "text", text: "Original requirements" }, { type: "image_url", image_url: { url: "data:image/png;base64,cmVm" } }] }] };
  const repair = makeQualityRepairPayload(original, generatedProject(), [{ code: "UNRESOLVED_LOCAL_IMPORT", path: "frontend/src/main.jsx", specifier: "./index.css", message: "Add the required stylesheet." }], {
    visualReferences: [{ assetId: "ref-1", role: "visual-inspiration", purpose: "background", placement: "hero", placementDetails: "right side", customPurpose: "", instructions: "Keep the subject visible" }],
  });

  assert.equal(repair.messages[1].content.some((part) => part.type === "image_url"), false);
  assert.match(repair.messages.at(-1).content, /UNRESOLVED_LOCAL_IMPORT/);
  assert.match(repair.messages.at(-1).content, /smallest changes/);
  assert.match(repair.messages.at(-1).content, /frontend\/src\/main\.jsx/);
  assert.match(repair.messages.at(-1).content, /Saved design profile configuration/);
  assert.match(repair.messages.at(-1).content, /"placement":"hero"/);
  const contractText = JSON.stringify(PROJECT_PROFILE_CONTRACT);
  assert.ok(createProviderMessages({})[1].content[0].text.includes(contractText));
  assert.ok(repair.messages.at(-1).content.includes(contractText));
  assert.equal(JSON.parse(repair.messages.at(-2).content).files.length < generatedProject().files.length, true);

  const fidelityRepair = makeQualityRepairPayload(original, generatedProject(), [{ code: "INSPIRATION_FIDELITY_MISMATCH", message: "Reconcile the typography." }]);
  assert.equal(fidelityRepair.messages[1].content[1].image_url.url, "data:image/png;base64,cmVm");
});

test("quality repair removes Luna and Sol sampling parameters and keeps medium reasoning", () => {
  const repair = makeQualityRepairPayload(
    { model: "gpt-6-luna", temperature: 0.2, top_p: 0.9, max_completion_tokens: 32768, messages: createProviderMessages({}) },
    generatedProject(),
    [{ code: "UNRESOLVED_LOCAL_IMPORT", path: "frontend/src/main.jsx", message: "Add the required stylesheet." }],
  );
  assert.equal(repair.reasoning_effort, "medium");
  assert.equal(Object.prototype.hasOwnProperty.call(repair, "temperature"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(repair, "top_p"), false);
  assert.equal(repair.max_completion_tokens, 32768);
  const solRepair = makeQualityRepairPayload(
    { model: "gpt-6.1-sol", temperature: 0.2, top_p: 0.9, max_completion_tokens: 32768, messages: createProviderMessages({}) },
    generatedProject(),
    [{ code: "UNRESOLVED_LOCAL_IMPORT", path: "frontend/src/main.jsx", message: "Add the required stylesheet." }],
  );
  assert.equal(solRepair.reasoning_effort, "medium");
  assert.equal(Object.prototype.hasOwnProperty.call(solRepair, "temperature"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(solRepair, "top_p"), false);
  assert.equal(solRepair.max_completion_tokens, 32768);
});

test("quality repair receives valid visual planning guidance without authorizing metadata changes", () => {
  const original = { model: "gpt-4.1-mini", messages: createProviderMessages({ requirements: { pages: ["Home"] } }) };
  const candidate = { ...generatedProject(), visualSpecification: visualSpecificationFixture() };
  const repair = makeQualityRepairPayload(original, candidate, [{
    code: "UNSTYLED_NAVIGATION",
    path: "frontend/src/App.jsx",
    message: "Style the generated navigation.",
  }], { requirements: { pages: ["Home"] } });
  const repairText = repair.messages.at(-1).content;
  assert.match(repairText, /Structured visual specification \(authoritative planning guidance; do not return or modify it\)/);
  assert.match(repairText, /Warm editorial dining experience/);
  assert.match(repairText, /Do not include unchanged files, explanations, project metadata, or visualSpecification/);
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(repair.messages.at(-2).content), "visualSpecification"), false);
});

test("generation instructions match the supported prop-types preview dependency", () => {
  const serialized = JSON.stringify(createProviderMessages({}));
  assert.match(serialized, /prop-types/);
});

test("provider context metadata follows the authoritative frontend-only or backend-required plan", () => {
  const frontendPlan = buildGenerationPlan({
    project: { prompt: "Build a frontend-only campus site with client-side search. No backend or database." },
    requirements: {
      projectType: "Education",
      targetAudience: "University students",
      designPreferences: ["Modern", "Primary Color: Blue", "Secondary Color: Slate"],
      pages: ["Dashboard", "Events", "Resources"],
      features: ["Search"],
      devices: ["Desktop", "Mobile"],
      notes: "Frontend-only; no backend, database, authentication, APIs, or external integrations.",
    },
    assetManifest: [],
    attachments: [],
  });
  assert.equal(generationPlanRequiresBackend(frontendPlan), false);
  const frontendMessages = createProviderMessages({
    project: { prompt: "Build a frontend-only campus site." },
    requirements: { pages: ["Dashboard"] },
    generationPlan: frontendPlan,
    generation: { target: "frontend-web-application", frontend: "react-vite", outputSchemaVersion: 1 },
  });
  const frontendSerialized = JSON.stringify(frontendMessages);
  assert.doesNotMatch(frontendSerialized, /"backend":"node-express"|"database":"mongodb"|"backend":"backend\/src\/server\.js"/i);
  assert.match(frontendMessages[0].content, /validated project profile is frontend-only/i);
  assert.match(frontendMessages[1].content[0].text, /BACKEND CONTRACT: The validated generation plan requires no backend capability/i);
  assert.doesNotMatch(frontendMessages[1].content[0].text, /BACKEND CONTRACT: The validated generation plan requires backend capability/i);
  assert.match(frontendSerialized, /Generate a frontend-only project/i);

  const backendPlan = buildGenerationPlan({
    project: { prompt: "Build an account portal with authentication and persistent user accounts." },
    requirements: {
      projectType: "SaaS",
      targetAudience: "Account holders",
      designPreferences: ["Modern", "Primary Color: Blue", "Secondary Color: Slate"],
      pages: ["Home", "Contact"],
      features: ["Authentication"],
      devices: ["Desktop"],
      notes: "Users must sign in and persist account data.",
    },
    assetManifest: [],
    attachments: [],
  });
  assert.equal(generationPlanRequiresBackend(backendPlan), true);
  const backendMessages = createProviderMessages({
    project: { prompt: "Build an account portal." },
    requirements: { pages: ["Home"] },
    generationPlan: backendPlan,
    generation: { target: "mern-web-application", frontend: "react-vite", backend: "node-express", database: "mongodb", outputSchemaVersion: 1 },
  });
  const backendSerialized = JSON.stringify(backendMessages);
  assert.match(backendSerialized, /Node\.js|Express|MongoDB|backend\/src\/server\.js/);
  assert.match(backendMessages[0].content, /validated project profile is backend-required/i);
});

test("required route-analysis failure reaches blocking candidate acceptance while follow-up analysis stays optional", () => {
  const candidate = generatedProject({ styled: true });
  const routeCompletenessAnalyzer = () => { throw new Error("simulated route analyzer failure"); };
  const initial = validateCandidate(candidate, {
    requirements: { pages: ["Home"] },
    existingGeneratedFiles: [],
  }, {
    initialWholeProject: true,
    routeCompletenessAnalyzer,
  });
  assert.equal(initial.valid, false);
  assert.ok(initial.blockingIssues.some((issue) => issue.code === "ROUTE_COMPLETENESS_ANALYSIS_INCONCLUSIVE" && issue.category === "quality"));

  const followUp = validateCandidate(candidate, {
    requirements: { pages: ["Home"] },
    existingGeneratedFiles: candidate.files,
  }, {
    isFollowUp: true,
    routeCompletenessAnalyzer,
  });
  assert.equal(followUp.blockingIssues.some((issue) => issue.code === "ROUTE_COMPLETENESS_ANALYSIS_INCONCLUSIVE"), false);
});

test("responsive quality findings are passed to the existing bounded repair request", () => {
  const original = { model: "gpt-4.1-mini", messages: createProviderMessages({ requirements: { devices: ["Mobile"] } }) };
  const repair = makeQualityRepairPayload(original, generatedProject(), [
    { code: "RESPONSIVE_HORIZONTAL_OVERFLOW", message: "Fixed sizing exceeds the selected mobile viewport." },
    { code: "RESPONSIVE_NAVIGATION_OVERFLOW", message: "Navigation needs a mobile wrap or collapse rule." },
    { code: "RESPONSIVE_TYPOGRAPHY_OVERFLOW", message: "Non-wrapping heading exceeds the selected mobile viewport." },
    { code: "RESPONSIVE_GRID_OVERFLOW", message: "Fixed grid tracks exceed the selected mobile viewport." },
    { code: "RESPONSIVE_FLEX_OVERFLOW", message: "Fixed flex children exceed the selected mobile viewport." },
    { code: "RESPONSIVE_POSITIONING_OVERLAP", message: "Fixed header covers the first heading at the selected mobile viewport." },
    { code: "RESPONSIVE_FORM_CONTROL_OVERFLOW", message: "Full-width form control exceeds the selected mobile viewport." },
  ], { requirements: { devices: ["Mobile"] } });
  const repairText = repair.messages.at(-1).content;
  assert.match(repairText, /RESPONSIVE_HORIZONTAL_OVERFLOW/);
  assert.match(repairText, /RESPONSIVE_NAVIGATION_OVERFLOW/);
  assert.match(repairText, /RESPONSIVE_TYPOGRAPHY_OVERFLOW/);
  assert.match(repairText, /RESPONSIVE_GRID_OVERFLOW/);
  assert.match(repairText, /RESPONSIVE_FLEX_OVERFLOW/);
  assert.match(repairText, /RESPONSIVE_POSITIONING_OVERLAP/);
  assert.match(repairText, /RESPONSIVE_FORM_CONTROL_OVERFLOW/);
  assert.match(repairText, /selected mobile viewport/);
});

test("navigation overflow repair targets its component stylesheets and constrains the strict patch schema", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.push(
    { path: "frontend/src/components/Header.jsx", language: "jsx", content: 'import "../styles/header.css"; export default function Header(){return <nav><a href="/">Home</a><a href="/about">About</a></nav>}' },
    { path: "frontend/src/styles/header.css", language: "css", content: "nav { display:flex; flex-wrap:nowrap; }" },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: "export default function About(){return <main>About</main>}" },
  );
  const issue = {
    code: "RESPONSIVE_NAVIGATION_OVERFLOW",
    path: "frontend/src/components/Header.jsx",
    componentPath: "frontend/src/components/Header.jsx",
    selector: "nav",
    message: "Navigation needs a bounded mobile strategy.",
  };

  const relevant = getRepairRelevantFiles(candidate, [issue]).map((file) => file.path);
  assert.deepEqual(relevant, [
    "frontend/src/components/Header.jsx",
    "frontend/src/styles/header.css",
  ]);

  const inferred = getRepairRelevantFiles(candidate, [{
    code: "RESPONSIVE_NAVIGATION_OVERFLOW",
    selector: "nav",
    message: "Navigation needs a bounded mobile strategy.",
  }]).map((file) => file.path);
  assert.deepEqual(inferred, [
    "frontend/src/styles/header.css",
    "frontend/src/App.jsx",
    "frontend/src/style.css",
    "frontend/src/components/Header.jsx",
  ]);

  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: createProviderMessages({}) }, candidate, [issue]);
  const schema = payload.response_format.json_schema.schema;
  assert.equal(payload.response_format.type, "json_schema");
  assert.equal(payload.response_format.json_schema.strict, true);
  assert.deepEqual(schema.required, ["files"]);
  assert.deepEqual(schema.properties.files.items.properties.path.enum, relevant);
  assert.equal(schema.additionalProperties, false);

  assert.throws(() => applyQualityRepairPatch(candidate, {
    files: [{ path: "backend/src/app.js", content: "module.exports = {};" }],
  }, {}, [issue]), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
});

test("flex overflow repair targets the owning navigation files and gives selector-specific mobile guidance", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.push(
    { path: "frontend/src/components/Header.jsx", language: "jsx", content: 'import "../styles.css"; export default function Header(){return <nav className="navbar-container"><div className="project-links">Home</div><div className="project-links">About</div></nav>}' },
    { path: "frontend/src/styles.css", language: "css", content: ".navbar-container { display:flex; flex-wrap:nowrap; } .project-links { flex:0 0 240px; } .navbar-nav.open { display:flex; }" },
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: "export default function About(){return <main>About</main>}" },
  );
  const issue = {
    code: "RESPONSIVE_FLEX_OVERFLOW",
    selector: ".navbar-container",
    childSelector: ".project-links",
    viewport: "390px",
    itemMinimum: "240px",
    itemCount: 2,
    requiredWidth: "496px",
    message: "Non-wrapping flex row .navbar-container exceeds the selected mobile viewport.",
  };
  const relevant = getRepairRelevantFiles(candidate, [issue]).map((file) => file.path);
  assert.deepEqual(relevant, ["frontend/src/styles.css", "frontend/src/components/Header.jsx"]);
  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: createProviderMessages({}) }, candidate, [issue], { requirements: { devices: ["Desktop", "Mobile"] } });
  const schema = payload.response_format.json_schema.schema;
  assert.deepEqual(schema.properties.files.items.properties.path.enum, relevant);
  assert.match(payload.messages.at(-1).content, /exact parent and child selectors/i);
  assert.match(payload.messages.at(-1).content, /\.navbar-container/);
  assert.match(payload.messages.at(-1).content, /flex-wrap|flex-direction/);
  assert.doesNotMatch(payload.messages.at(-1).content, /frontend\/src\/pages\/About\.jsx/);
});

test("flex overflow remains blocking until the targeted mobile repair actually resolves it", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><div className="navbar-container"><a className="project-links">One</a><a className="project-links">Two</a></div></main>}';
  const stylesheet = candidate.files.find((file) => file.path === "frontend/src/style.css");
  stylesheet.content += " .navbar-container { display:flex; flex-wrap:nowrap; gap:16px; } .project-links { flex:0 0 240px; }";
  const issue = { code: "RESPONSIVE_FLEX_OVERFLOW", selector: ".navbar-container", childSelector: ".project-links", message: "overflow" };
  const initial = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  assert.ok(initial.blockingIssues.some((item) => item.code === "RESPONSIVE_FLEX_OVERFLOW"));

  const unrelated = applyQualityRepairPatch(candidate, {
    files: [{ path: "frontend/src/App.jsx", content: 'export default function App(){return <main><p>Unrelated copy</p><div className="navbar-container"><a className="project-links">One</a><a className="project-links">Two</a></div></main>}' }],
  }, {}, [issue]);
  const unrelatedValidation = validateCandidate(unrelated, { requirements: { devices: ["Mobile"] } });
  assert.ok(unrelatedValidation.blockingIssues.some((item) => item.code === "RESPONSIVE_FLEX_OVERFLOW"));

  const repaired = applyQualityRepairPatch(candidate, {
    files: [{ path: "frontend/src/style.css", content: `${stylesheet.content} @media (max-width:600px) { .navbar-container { flex-wrap:wrap; } .project-links { flex:1 1 140px; } }` }],
  }, {}, [issue]);
  const repairedValidation = validateCandidate(repaired, { requirements: { devices: ["Mobile"] } });
  assert.equal(repairedValidation.blockingIssues.some((item) => item.code === "RESPONSIVE_FLEX_OVERFLOW"), false);
});

test("multi-file interaction repair requires every affected source file", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.push(
    { path: "frontend/src/pages/About.jsx", language: "jsx", content: "export default function About(){return <main><button>Learn more</button></main>}" },
    { path: "frontend/src/pages/Events.jsx", language: "jsx", content: "export default function Events(){return <main><button>Filter</button></main>}" },
  );
  const issues = [
    { code: "INTERACTION_FUNCTIONALITY_WARNING", path: "frontend/src/pages/About.jsx", message: "About button has no identifiable action." },
    { code: "INTERACTION_FUNCTIONALITY_WARNING", path: "frontend/src/pages/Events.jsx", message: "Events button has no identifiable action." },
  ];
  const relevantPaths = getRepairRelevantFiles(candidate, issues).map((file) => file.path);
  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: createProviderMessages({}) }, candidate, issues);
  const schema = payload.response_format.json_schema.schema;

  assert.deepEqual(relevantPaths, ["frontend/src/pages/About.jsx", "frontend/src/pages/Events.jsx"]);
  assert.equal(schema.properties.files.minItems, 2);
  assert.match(payload.messages.at(-1).content, /every affected interaction file must be repaired/i);
  assert.throws(() => applyQualityRepairPatch(candidate, {
    files: [{ path: "frontend/src/pages/About.jsx", content: "export default function About(){return <main><button onClick={handleAbout}>Learn more</button></main>}" }],
  }, {}, issues), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");

  const repaired = applyQualityRepairPatch(candidate, {
    files: [
      { path: "frontend/src/pages/About.jsx", content: "export default function About(){return <main><button onClick={handleAbout}>Learn more</button></main>}" },
      { path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main><button onClick={handleFilter}>Filter</button></main>}" },
    ],
  }, {}, issues);
  assert.notEqual(repaired.files.find((file) => file.path === "frontend/src/pages/About.jsx").content, candidate.files.find((file) => file.path === "frontend/src/pages/About.jsx").content);
  assert.notEqual(repaired.files.find((file) => file.path === "frontend/src/pages/Events.jsx").content, candidate.files.find((file) => file.path === "frontend/src/pages/Events.jsx").content);
});

test("responsive image overflow without a path gets a bounded source and stylesheet allowlist", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><img className="hero-image" src="/hero.png" /></main>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content = ".hero-image { width: 800px; }";
  const issue = { code: "RESPONSIVE_IMAGE_OVERFLOW", selector: ".hero-image", message: "Image sizing exceeds the selected mobile viewport." };
  const relevant = getRepairRelevantFiles(candidate, [issue]).map((file) => file.path);
  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: createProviderMessages({}) }, candidate, [issue]);
  const prompt = payload.messages.at(-1).content;
  assert.ok(relevant.includes("frontend/src/App.jsx"));
  assert.ok(relevant.includes("frontend/src/style.css"));
  assert.match(prompt, /frontend\/src\/App\.jsx/);
  assert.match(prompt, /frontend\/src\/style\.css/);
  assert.equal(JSON.parse(payload.messages.at(-2).content).files.some((file) => file.path.startsWith("backend/")), false);
});

test("class-based stylesheet completeness repair receives an actionable frontend allowlist", () => {
  const candidate = generatedProject();
  const issue = {
    code: "UNSTYLED_CLASS_BASED_LAYOUT",
    path: "frontend/src/App.jsx",
    affectedFiles: ["frontend/src/App.jsx"],
    message: "No reachable authored CSS.",
  };
  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: [{ role: "system", content: "Rules" }, { role: "user", content: "Context" }] }, candidate, [issue]);
  const repairText = payload.messages.at(-1).content;
  assert.match(repairText, /frontend\/src\/App\.jsx/);
  assert.match(repairText, /frontend\/src\/style\.css/);
  assert.match(repairText, /UNSTYLED_CLASS_BASED_LAYOUT/);
  assert.match(repairText, /authored stylesheet/i);
  assert.doesNotMatch(repairText, /Do not return files\./);
});

test("responsive horizontal overflow fallback is safe and repair patches cannot escape its allowlist", () => {
  const candidate = generatedProject({ styled: true });
  const issue = { code: "RESPONSIVE_HORIZONTAL_OVERFLOW", selector: ".hero-shell", message: "Fixed layout exceeds the selected mobile viewport." };
  const relevant = getRepairRelevantFiles(candidate, [issue]).map((file) => file.path);
  const allowedStylesheet = relevant.find((filePath) => filePath === "frontend/src/style.css");
  assert.ok(allowedStylesheet);
  const changed = applyQualityRepairPatch(candidate, {
    files: [{ path: allowedStylesheet, content: ".hero-shell { width: 100%; max-width: 100%; }" }],
  }, {}, [issue]);
  assert.match(changed.files.find((file) => file.path === allowedStylesheet).content, /max-width/);
  assert.equal(changed.files.find((file) => file.path === "backend/src/app.js").content, candidate.files.find((file) => file.path === "backend/src/app.js").content);
  assert.throws(() => applyQualityRepairPatch(candidate, {
    files: [{ path: "backend/src/app.js", content: "module.exports = {};" }],
  }, {}, [issue]), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
});

test("explicit responsive targets are normalized and prioritized over bounded fallback files", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.push(
    { path: "frontend/src/components/Hero.jsx", language: "jsx", content: "export default function Hero(){return <section />; }" },
    ...Array.from({ length: 14 }, (_, index) => ({
      path: `frontend/src/Extra${index}.jsx`, language: "jsx", content: `export default function Extra${index}(){return <div />; }`,
    })),
  );
  const issue = { code: "RESPONSIVE_IMAGE_OVERFLOW", path: ".\\frontend\\src\\components\\Hero.jsx", selector: "[unsupported", message: "Image exceeds the selected viewport." };
  const relevant = getRepairRelevantFiles(candidate, [issue]).map((file) => file.path);
  assert.equal(relevant[0], "frontend/src/components/Hero.jsx");
  assert.equal(relevant.length, 12);
  assert.equal(relevant.includes("backend/src/app.js"), false);

  const equivalentIssue = { ...issue, path: "./frontend/src/components/Hero.jsx" };
  assert.deepEqual(getRepairRelevantFiles(candidate, [equivalentIssue]).map((file) => file.path), relevant);
  assert.equal(getRepairRelevantFiles(candidate, [{ ...issue, path: "../backend/src/app.js" }]).some((file) => file.path === "backend/src/app.js"), false);
});

test("normalized prompt and patch paths share the same responsive allowlist", () => {
  const candidate = generatedProject({ styled: true });
  const issue = { code: "RESPONSIVE_HORIZONTAL_OVERFLOW", path: "./frontend/src/App.jsx", selector: "", message: "Layout exceeds the selected viewport." };
  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: createProviderMessages({}) }, candidate, [issue]);
  const prompt = payload.messages.at(-1).content;
  assert.match(prompt, /frontend\/src\/App\.jsx/);
  const assistantAllowlist = JSON.parse(payload.messages.at(-2).content).files.map((file) => file.path);
  assert.deepEqual(assistantAllowlist, ["frontend/src/App.jsx", "frontend/src/main.jsx", "frontend/src/style.css"]);
  const patched = applyQualityRepairPatch(candidate, {
    files: [{ path: ".\\frontend\\src\\App.jsx", content: "export default function App(){return <main />; }" }],
  }, {}, [issue]);
  assert.equal(patched.files.find((file) => file.path === "frontend/src/App.jsx").content, "export default function App(){return <main />; }");
  assert.throws(() => applyQualityRepairPatch(candidate, {
    files: [{ path: "../backend/src/app.js", content: "module.exports = {};" }],
  }, {}, [issue]), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
});

test("uncompiled utility repair receives an actionable frontend allowlist", () => {
  const candidate = generatedProject({ styled: true });
  const issue = {
    code: "UNCOMPILED_UTILITY_CLASSES",
    message: "These utility classes have no matching generated CSS rules: flex, flex-between.",
  };
  const relevant = getRepairRelevantFiles(candidate, [issue]).map((file) => file.path);
  const payload = makeQualityRepairPayload({ model: "gpt-4.1-mini", messages: createProviderMessages({}) }, candidate, [issue]);
  const prompt = payload.messages.at(-1).content;
  const assistantAllowlist = JSON.parse(payload.messages.at(-2).content).files.map((file) => file.path);

  assert.ok(relevant.length > 0);
  assert.ok(relevant.includes("frontend/src/App.jsx"));
  assert.ok(relevant.includes("frontend/src/style.css"));
  assert.ok(relevant.length <= 12);
  assert.equal(relevant.some((filePath) => filePath.startsWith("backend/")), false);
  assert.deepEqual(assistantAllowlist, relevant);
  assert.match(prompt, /replace unsupported utility-like class usage with authored CSS rules/i);
  assert.match(prompt, /frontend\/src\/style\.css/);

  const changed = applyQualityRepairPatch(candidate, {
    files: [{ path: "frontend/src/App.jsx", content: "export default function App(){return <main>Repaired</main>; }" }],
  }, {}, [issue]);
  assert.equal(changed.files.find((file) => file.path === "frontend/src/App.jsx").content, "export default function App(){return <main>Repaired</main>; }");
  assert.equal(changed.files.find((file) => file.path === "backend/src/app.js").content, candidate.files.find((file) => file.path === "backend/src/app.js").content);

  assert.throws(() => applyQualityRepairPatch(candidate, {}, {}, [issue]), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
  assert.throws(() => applyQualityRepairPatch(candidate, {
    files: [{ path: "backend/src/app.js", content: "module.exports = {};" }],
  }, {}, [issue]), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
});

test("targeted repair rejects unchanged file replacements", () => {
  const candidate = generatedProject({ styled: true });
  const issue = { code: "RESPONSIVE_IMAGE_OVERFLOW", path: "frontend/src/App.jsx", message: "Image sizing exceeds the selected viewport." };
  const original = candidate.files.find((file) => file.path === "frontend/src/App.jsx").content;
  assert.throws(() => applyQualityRepairPatch(candidate, {
    files: [{ path: "frontend/src/App.jsx", content: original }],
  }, {}, [issue]), (error) => error.code === "MALFORMED_PROVIDER_RESPONSE");
  const changed = applyQualityRepairPatch(candidate, {
    files: [
      { path: "frontend/src/App.jsx", content: original },
      { path: "frontend/src/style.css", content: ".hero-image { max-width: 100%; }" },
    ],
  }, {}, [issue]);
  assert.equal(changed.files.find((file) => file.path === "frontend/src/style.css").content, ".hero-image { max-width: 100%; }");
});

test("targeted repair may create only the explicitly missing local module", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import Missing from "./Missing.jsx"; export default function App(){return <><nav><a>Home</a></nav><Missing /></>; }';
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return calls === 1 ? mockProviderResponse(candidate) : mockProviderResponse({ files: [
      { path: "frontend/src/App.jsx", content: candidate.files.find((file) => file.path === "frontend/src/App.jsx").content },
      { path: "frontend/src/Missing.jsx", content: "export default function Missing(){ return <p>Missing module</p>; }" },
    ] });
  };
  try {
    const result = await generateProject({ project: { prompt: "Create a responsive restaurant site" }, requirements: {}, visualReferences: [], assetManifest: [] });
    assert.equal(calls, 2);
    assert.ok(result.generatedFiles.some((file) => file.path === "frontend/src/Missing.jsx"));
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("targeted repair rejects arbitrary new file paths", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'import Missing from "./Missing.jsx"; export default function App(){return <Missing />; }';
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return calls === 1 ? mockProviderResponse(candidate) : mockProviderResponse({ files: [{ path: "frontend/src/Unrelated.jsx", content: "export default () => <p>no</p>;" }] });
  };
  try {
    await assert.rejects(generateProject({ project: { prompt: "Create a responsive restaurant site" }, requirements: {}, visualReferences: [], assetManifest: [] }), (error) => error.code === "QUALITY_REPAIR_PROVIDER_FAILED");
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("saved design profile configuration is canonicalized before exact profile validation", () => {
  const context = { visualReferences: [{ assetId: "ref-1", role: "visual-inspiration", purpose: "palette", placement: "hero", placementDetails: "right aligned", customPurpose: "", instructions: "Keep subject visible" }] };
  const providerProfile = { referenceId: "ref-1", purpose: "style", placement: "center", placementDetails: "", customPurpose: "", instructions: "", contrast: "high", typography: "serif", navigation: "top", composition: "balanced", spacing: "wide", components: "cards", imageTreatment: "cropped", mood: "calm", palette: ["#fff"], distinctiveFeatures: ["lines"] };
  assert.equal(validateDesignProfiles(context, [providerProfile]).some((issue) => issue.code === "PROFILE_CONFIGURATION_MISMATCH"), true);
  const normalized = normalizeManifestDesignProfiles(context, [providerProfile]);
  assert.deepEqual(validateDesignProfiles(context, normalized), []);
  assert.equal(normalized[0].typography, "serif");
});

test("truncated targeted repair is reported as incomplete and never treated as a successful project", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const previousError = console.error;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.error = () => {};
  global.fetch = async () => {
    calls += 1;
    return calls === 1 ? mockProviderResponse(generatedProject())
      : { ok: true, json: async () => ({ choices: [{ finish_reason: "length", message: { content: "{\\\"files\\\":[" } }] }) };
  };
  try {
    await assert.rejects(generateProject({ project: { prompt: "Build a responsive site" }, visualReferences: [], assetManifest: [] }),
      (error) => error.code === "QUALITY_REPAIR_PROVIDER_FAILED" && error.providerErrorCategory === "token_limit" && error.phase === "quality-repair");
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
    console.error = previousError;
  }
});

test("transient provider failure retries once then accepts a valid project", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async () => {
    calls += 1;
    return calls === 1 ? { ok: false, status: 429, headers: { get: (name) => name === "retry-after-ms" ? "0" : null }, json: async () => ({ error: { type: "rate_limit_error" } }) }
      : mockProviderResponse(generatedProject({ styled: true }));
  };
  try {
    const result = await generateProject({ project: { prompt: "Build a responsive site" }, visualReferences: [], assetManifest: [] }, { generationId: "gen-retry" });
    assert.equal(calls, 2);
    assert.equal(result.generatedFiles.length, generatedProject({ styled: true }).files.length);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("token-truncated full output switches to a bounded manifest request without replaying the full prompt", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const sentPayloads = [];
  let calls = 0;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async (_url, options) => {
    calls += 1;
    sentPayloads.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "length", message: { content: "{\"files\":[" } }] }) };
  };
  try {
    await assert.rejects(generateProject({ project: { prompt: "Build a large app" } }, { generationId: "gen-truncated" }), (error) =>
      error.code === "INCOMPLETE_PROVIDER_RESPONSE" && error.providerErrorCategory === "token_limit" && error.generationId === "gen-truncated");
    assert.equal(sentPayloads[0].max_completion_tokens, 32768);
    assert.equal(sentPayloads[1].max_completion_tokens, STAGED_MANIFEST_OUTPUT_TOKENS);
    assert.match(sentPayloads[1].messages[0].content, /Stage A manifest response only/);
    assert.equal(calls, 2);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("follow-up partial file output is merged before canonical validation", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousModel = process.env.OPENAI_MODEL;
  const previousFetch = global.fetch;
  const previousInfo = console.info;
  const existing = generatedProject({ styled: true });
  process.env.OPENAI_API_KEY = "test-only";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  global.fetch = async () => mockProviderResponse({
    visualSpecification: visualSpecificationFixture(),
    files: [{
      path: "frontend/src/App.jsx",
      language: "jsx",
      content: 'export default function App() { return <><nav><a href="/">Updated home</a></nav><main><h1>Updated project</h1></main></>; }',
    }],
  });
  try {
    const result = await generateProject({
      project: { name: "Existing project", prompt: "Build a responsive site" },
      requirements: { pages: ["Home"] },
      existingGeneratedFiles: existing.files,
      visualReferences: [],
      assetManifest: [],
    }, { generationId: "follow-up-merge", isFollowUp: true });
    assert.equal(result.generatedFiles.length, existing.files.length);
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/src/App.jsx").content.includes("Updated project"), true);
    assert.equal(result.generatedFiles.find((file) => file.path === "frontend/package.json").content, existing.files.find((file) => file.path === "frontend/package.json").content);
    assert.equal(result.generatedFiles.find((file) => file.path === "backend/package.json").content, existing.files.find((file) => file.path === "backend/package.json").content);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousModel === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previousModel;
    global.fetch = previousFetch;
    console.info = previousInfo;
  }
});

test("follow-up merging rejects malformed or unsafe file updates", () => {
  const existing = generatedProject({ styled: true }).files;
  assert.throws(() => mergeFollowUpFileUpdates({ files: [null] }, {
    project: { name: "Existing project" }, existingGeneratedFiles: existing,
  }), (error) => error.code === "INVALID_FOLLOW_UP_RESPONSE");
  assert.throws(() => mergeFollowUpFileUpdates({ files: [{ path: "../secret.js", language: "javascript", content: "x" }] }, {
    project: { name: "Existing project" }, existingGeneratedFiles: existing,
  }), (error) => error.code === "INVALID_FOLLOW_UP_RESPONSE");
  assert.throws(() => mergeFollowUpFileUpdates({ files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "x" }, { path: "frontend/src/App.jsx", language: "jsx", content: "y" }] }, {
    project: { name: "Existing project" }, existingGeneratedFiles: existing,
  }), (error) => error.code === "INVALID_FOLLOW_UP_RESPONSE");
  const incompleteMerged = mergeFollowUpFileUpdates({ files: [{ path: "frontend/src/App.jsx", language: "jsx", content: "changed" }] }, {
    project: { name: "Existing project" }, existingGeneratedFiles: existing.filter((file) => file.path !== "backend/src/app.js"),
  });
  assert.equal(validateGeneratedProject(incompleteMerged).valid, false);
});

test("unrelated fixed-width elements across separate rows cannot cause a navigation overflow", () => {
  const candidate = generatedProject({ styled: true });
  candidate.files.find((file) => file.path === "frontend/src/App.jsx").content = 'export default function App(){return <main><nav className="row"><a className="tab">One</a></nav><nav className="row"><a className="tab">Two</a></nav><footer><a className="tab">Three</a></footer></main>}';
  candidate.files.find((file) => file.path === "frontend/src/style.css").content += " .row {display:flex;gap:16px} .tab{min-width:240px}";
  const result = validateCandidate(candidate, { requirements: { devices: ["Mobile"] } });
  assert.equal(result.blockingIssues.some((issue) => issue.code === "RESPONSIVE_FLEX_OVERFLOW"), false);
});
