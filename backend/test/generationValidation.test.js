const assert = require("assert");

const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");
const { validateCandidate } = require("../src/services/projectGenerationService");
const { validateGeneratedPath } = require("../src/generation/validators/pathValidator");
const { buildGenerationPlan } = require("../src/generation/planning/generationPlan");

const validFrontendPackage = JSON.stringify({
  name: "generated-frontend",
  version: "1.0.0",
  private: true,
  scripts: {
    dev: "vite",
    build: "vite build",
    preview: "vite preview",
  },
  dependencies: {
    react: "^19.0.0",
    "react-dom": "^19.0.0",
  },
  devDependencies: {
    vite: "^8.0.0",
  },
});

const validBackendPackage = JSON.stringify({
  name: "generated-backend",
  version: "1.0.0",
  scripts: {
    dev: "nodemon src/server.js",
    start: "node src/server.js",
  },
  dependencies: {
    express: "^5.0.0",
    mongoose: "^8.0.0",
  },
});

function makeValidProject({ typescript = false } = {}) {
  const frontendMain = typescript ? "frontend/src/main.tsx" : "frontend/src/main.jsx";
  const frontendApp = typescript ? "frontend/src/App.tsx" : "frontend/src/App.jsx";
  const backendServer = typescript ? "backend/src/server.ts" : "backend/src/server.js";
  const backendApp = typescript ? "backend/src/app.ts" : "backend/src/app.js";
  const frontendLanguage = typescript ? "tsx" : "jsx";
  const backendLanguage = typescript ? "typescript" : "javascript";

  return {
    schemaVersion: 1,
    project: {
      name: "Example App",
      summary: "A validated MERN project fixture.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: {
        frontend: frontendMain,
        backend: backendServer,
      },
    },
    files: [
      { path: "frontend/package.json", language: "json", content: validFrontendPackage },
      { path: "frontend/index.html", language: "html", content: "<!doctype html><html><body><div id=\"root\"></div></body></html>" },
      { path: frontendMain, language: frontendLanguage, content: "import App from './App';\nexport default App;" },
      { path: frontendApp, language: frontendLanguage, content: "export default function App() { return <main>Example</main>; }" },
      { path: "backend/package.json", language: "json", content: validBackendPackage },
      { path: backendServer, language: backendLanguage, content: "const app = require('./app');\napp.listen(3000);" },
      { path: backendApp, language: backendLanguage, content: "const express = require('express');\nmodule.exports = express();" },
      { path: "README.md", language: "markdown", content: "# Example App\n" },
      { path: ".gitignore", language: "text", content: "node_modules\n" },
      { path: ".env.example", language: "text", content: "MONGODB_URI=your_mongodb_uri_here\n" },
    ],
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeGenerationPlan(features = []) {
  return buildGenerationPlan({
    project: { name: "Example App", summary: "A validated project fixture." },
    requirements: {
      projectType: "Business",
      targetAudience: "Customers",
      pages: ["Home"],
      features,
      devices: ["Desktop"],
    },
  });
}

function makeFrontendOnlyProject() {
  const project = clone(makeValidProject());
  project.project.stack = ["React", "Vite"];
  project.project.entrypoints = { frontend: "frontend/src/main.jsx" };
  project.files = project.files.filter((file) => !file.path.startsWith("backend/"));
  return project;
}

function expectValid(name, fixture) {
  const result = validateGeneratedProject(fixture);
  assert.strictEqual(result.valid, true, `${name}: ${JSON.stringify(result.errors)}`);
}

function expectInvalid(name, fixture, expectedCode) {
  const result = validateGeneratedProject(fixture);
  assert.strictEqual(result.valid, false, `${name}: fixture unexpectedly passed`);
  assert.ok(result.errors.some((item) => item.code === expectedCode), `${name}: expected ${expectedCode}, got ${JSON.stringify(result.errors)}`);
}

const tests = [
  ["minimal valid MERN project", () => expectValid("minimal valid MERN project", makeValidProject())],
  ["frontend-only project without backend files", () => {
    const project = makeFrontendOnlyProject();
    const generationPlan = makeGenerationPlan();
    const result = validateGeneratedProject(project, { generationPlan });
    assert.strictEqual(result.valid, true, JSON.stringify(result.errors));
  }],
  ["frontend-only initial output rejects unexpected backend scope", () => {
    const project = makeFrontendOnlyProject();
    project.files.push(
      { path: "backend/package.json", language: "json", content: validBackendPackage },
      { path: "backend/src/server.js", language: "javascript", content: "const app = require('./app');\napp.listen(3000);" },
      { path: "backend/src/app.js", language: "javascript", content: "const express = require('express');\nmodule.exports = express();" },
    );
    project.project.stack = ["React", "Vite", "Node.js", "Express", "MongoDB"];
    project.project.entrypoints.backend = "backend/src/server.js";
    const result = validateCandidate(project, { generationPlan: makeGenerationPlan() }, { isFollowUp: false });
    assert.strictEqual(result.valid, false);
    assert.ok(result.blockingIssues.some((item) => item.code === "UNEXPECTED_BACKEND_SCOPE"), JSON.stringify(result.blockingIssues));
  }],
  ["frontend-only follow-up preserves optional existing backend files", () => {
    const project = makeFrontendOnlyProject();
    project.files.push(
      { path: "backend/package.json", language: "json", content: validBackendPackage },
      { path: "backend/src/server.js", language: "javascript", content: "const app = require('./app');\napp.listen(3000);" },
      { path: "backend/src/app.js", language: "javascript", content: "const express = require('express');\nmodule.exports = express();" },
    );
    const result = validateGeneratedProject(project, { generationPlan: makeGenerationPlan() });
    assert.strictEqual(result.valid, true, JSON.stringify(result.errors));
  }],
  ["backend-required project still requires backend files", () => {
    const generationPlan = makeGenerationPlan(["Authentication"]);
    const validResult = validateGeneratedProject(makeValidProject(), { generationPlan });
    assert.strictEqual(validResult.valid, true, JSON.stringify(validResult.errors));
    const missingBackend = makeValidProject();
    missingBackend.files = missingBackend.files.filter((file) => file.path !== "backend/src/app.js");
    const invalidResult = validateGeneratedProject(missingBackend, { generationPlan });
    assert.strictEqual(invalidResult.valid, false);
    assert.ok(invalidResult.errors.some((item) => item.code === "MISSING_REQUIRED_FILE"), JSON.stringify(invalidResult.errors));
  }],
  ["root package.json path", () => assert.deepStrictEqual(validateGeneratedPath("package.json"), { valid: true, normalizedPath: "package.json" })],
  ["root vite.config.js path", () => assert.deepStrictEqual(validateGeneratedPath("vite.config.js"), { valid: true, normalizedPath: "vite.config.js" })],
  ["valid TypeScript variant", () => expectValid("valid TypeScript variant", makeValidProject({ typescript: true }))],
  ["missing schemaVersion", () => { const x = makeValidProject(); delete x.schemaVersion; expectInvalid("missing schemaVersion", x, "INVALID_SCHEMA_VERSION"); }],
  ["wrong schemaVersion", () => { const x = makeValidProject(); x.schemaVersion = 2; expectInvalid("wrong schemaVersion", x, "INVALID_SCHEMA_VERSION"); }],
  ["missing files", () => { const x = makeValidProject(); delete x.files; expectInvalid("missing files", x, "INVALID_FILES"); }],
  ["empty files array", () => { const x = makeValidProject(); x.files = []; expectInvalid("empty files array", x, "INVALID_FILES"); }],
  ["too many files", () => { const x = makeValidProject(); for (let i = 0; i < 71; i += 1) x.files.push({ path: `frontend/src/Extra${i}.jsx`, language: "jsx", content: "export default {};" }); expectInvalid("too many files", x, "FILE_COUNT_EXCEEDED"); }],
  ["file over 128 KB", () => { const x = makeValidProject(); x.files[3].content = "x".repeat(128 * 1024 + 1); expectInvalid("file over 128 KB", x, "FILE_SIZE_EXCEEDED"); }],
  ["total output over 3 MB", () => { const x = makeValidProject(); for (let i = 0; i < 26; i += 1) x.files.push({ path: `frontend/src/Large${i}.jsx`, language: "jsx", content: "x".repeat(120 * 1024) }); expectInvalid("total output over 3 MB", x, "TOTAL_SIZE_EXCEEDED"); }],
  ["duplicate paths", () => { const x = makeValidProject(); x.files.push({ ...x.files[3] }); expectInvalid("duplicate paths", x, "DUPLICATE_PATH"); }],
  ["case-insensitive duplicate paths", () => {
    const x = makeValidProject();
    x.files.push({ ...x.files[3], path: "frontend/src/app.jsx" });
    expectInvalid("case-insensitive duplicate paths", x, "DUPLICATE_PATH");
  }],
  ["case-insensitive duplicate paths are consistent across project types", () => {
    const frontendOnly = makeFrontendOnlyProject();
    frontendOnly.files.push({
      ...frontendOnly.files.find((file) => file.path === "frontend/src/App.jsx"),
      path: "frontend/src/app.jsx",
    });
    const frontendResult = validateGeneratedProject(frontendOnly, { generationPlan: makeGenerationPlan() });
    assert.strictEqual(frontendResult.valid, false);
    assert.ok(frontendResult.errors.some((item) => item.code === "DUPLICATE_PATH"), JSON.stringify(frontendResult.errors));

    const backendRequired = makeValidProject();
    backendRequired.files.push({
      ...backendRequired.files.find((file) => file.path === "backend/src/app.js"),
      path: "backend/src/App.js",
    });
    const backendResult = validateGeneratedProject(backendRequired, { generationPlan: makeGenerationPlan(["Authentication"]) });
    assert.strictEqual(backendResult.valid, false);
    assert.ok(backendResult.errors.some((item) => item.code === "DUPLICATE_PATH"), JSON.stringify(backendResult.errors));
  }],
  ["unique paths remain valid for frontend-only and backend-required projects", () => {
    const frontendOnly = makeFrontendOnlyProject();
    frontendOnly.files.push({ path: "frontend/src/Unique.jsx", language: "jsx", content: "export default function Unique() { return null; }" });
    const frontendResult = validateGeneratedProject(frontendOnly, { generationPlan: makeGenerationPlan() });
    assert.strictEqual(frontendResult.valid, true, JSON.stringify(frontendResult.errors));

    const backendRequired = makeValidProject();
    backendRequired.files.push({ path: "backend/src/unique.js", language: "javascript", content: "module.exports = {};" });
    expectValid("unique backend-required path", backendRequired);
  }],
  ["traversal path", () => { const x = makeValidProject(); x.files[3].path = "../server.js"; expectInvalid("traversal path", x, "PATH_TRAVERSAL"); }],
  ["absolute POSIX path", () => { const x = makeValidProject(); x.files[3].path = "/etc/passwd"; expectInvalid("absolute POSIX path", x, "INVALID_PATH"); }],
  ["Windows drive path", () => { const x = makeValidProject(); x.files[3].path = "C:\\secret.txt"; expectInvalid("Windows drive path", x, "INVALID_PATH"); }],
  ["backslash path", () => { const x = makeValidProject(); x.files[3].path = "frontend\\src\\App.jsx"; expectInvalid("backslash path", x, "INVALID_PATH"); }],
  ["URL-like path", () => { const x = makeValidProject(); x.files[3].path = "https://example.com/file.js"; expectInvalid("URL-like path", x, "INVALID_PATH"); }],
  ["percent-encoded traversal", () => { const x = makeValidProject(); x.files[3].path = "frontend/%2e%2e/secret.js"; expectInvalid("percent-encoded traversal", x, "INVALID_PATH"); }],
  ["invalid language", () => { const x = makeValidProject(); x.files[3].language = "wasm"; expectInvalid("invalid language", x, "INVALID_LANGUAGE"); }],
  ["extension/language mismatch", () => { const x = makeValidProject(); x.files[3].language = "javascript"; expectInvalid("extension/language mismatch", x, "LANGUAGE_EXTENSION_MISMATCH"); }],
  ["invalid package JSON", () => { const x = makeValidProject(); x.files[0].content = "{invalid"; expectInvalid("invalid package JSON", x, "INVALID_PACKAGE_JSON"); }],
  ["concrete package version", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.version = "1.0.0"; x.files[0].content = JSON.stringify(pkg); expectValid("concrete package version", x); }],
  ["range package version rejected", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.version = "^1.0.0"; x.files[0].content = JSON.stringify(pkg); expectInvalid("range package version rejected", x, "INVALID_PACKAGE_VERSION"); }],
  ["wildcard package version rejected", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.version = "*"; x.files[0].content = JSON.stringify(pkg); expectInvalid("wildcard package version rejected", x, "INVALID_PACKAGE_VERSION"); }],
  ["dependency semver range", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.dependencies.react = "^19.0.0"; x.files[0].content = JSON.stringify(pkg); expectValid("dependency semver range", x); }],
  ["valid backend TypeScript source", () => { const x = makeValidProject({ typescript: true }); expectValid("valid backend TypeScript source", x); }],
  ["valid modern CSS and CSS module", () => { const x = makeValidProject(); x.files.push({ path: "frontend/src/index.css", language: "css", content: ":root { --brand: oklch(60% 0.2 250); } @layer components { .card { color: var(--brand); } }" }, { path: "frontend/src/Card.module.css", language: "css", content: ".root { color: var(--brand); }" }); expectValid("valid modern CSS and CSS module", x); }],
  ["malformed CSS is rejected", () => { const x = makeValidProject(); x.files.push({ path: "frontend/src/index.css", language: "css", content: ".card { color #fff;" }); expectInvalid("malformed CSS is rejected", x, "CSS_SYNTAX_INVALID"); }],
  ["malformed backend source", () => { const x = makeValidProject(); x.files[6].content = "module.exports = {;"; expectInvalid("malformed backend source", x, "BACKEND_SOURCE_PARSE_FAILED"); }],
  ["unsafe file dependency", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.dependencies.local = "file:../local"; x.files[0].content = JSON.stringify(pkg); expectInvalid("unsafe file dependency", x, "UNSAFE_DEPENDENCY_SOURCE"); }],
  ["unsafe git dependency", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.dependencies.remote = "git+https://github.com/example/repo.git"; x.files[0].content = JSON.stringify(pkg); expectInvalid("unsafe git dependency", x, "UNSAFE_DEPENDENCY_SOURCE"); }],
  ["unsafe HTTP dependency", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.dependencies.remote = "https://example.com/pkg.tgz"; x.files[0].content = JSON.stringify(pkg); expectInvalid("unsafe HTTP dependency", x, "UNSAFE_DEPENDENCY_SOURCE"); }],
  ["lifecycle npm script", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.scripts.postinstall = "node setup.js"; x.files[0].content = JSON.stringify(pkg); expectInvalid("lifecycle npm script", x, "UNSAFE_SCRIPT_NAME"); }],
  ["dangerous shell npm script", () => { const x = makeValidProject(); const pkg = JSON.parse(x.files[0].content); pkg.scripts.build = "vite build && curl https://example.com"; x.files[0].content = JSON.stringify(pkg); expectInvalid("dangerous shell npm script", x, "UNSAFE_SCRIPT_COMMAND"); }],
  ["generated .env", () => { const x = makeValidProject(); x.files.push({ path: "frontend/.env", language: "text", content: "SECRET=value" }); expectInvalid("generated .env", x, "SENSITIVE_FILE"); }],
  ["safe .env.example placeholders", () => { const x = makeValidProject(); x.files[9].content = ["OPENAI_API_KEY=your_api_key_here", "JWT_SECRET=replace_with_your_secret", "API_KEY=YOUR_API_KEY", "MONGODB_URI=your_mongodb_uri", "MONGODB_URI=mongodb://localhost:27017/example", "JWT_SECRET=<your-secret>", "JWT_SECRET=${YOUR_SECRET}"].join("\n"); expectValid("safe .env.example placeholders", x); }],
  ["safe application-specific MongoDB and hyphenated placeholders", () => {
    const x = makeValidProject();
    x.files[9].content = [
      "MONGODB_URI=mongodb://localhost:27017/campus-events-hub",
      "MONGO_URI=mongodb://127.0.0.1:27017/university_hub?replicaSet=rs0&retryWrites=true",
      "JWT_SECRET=your-secret-key",
      "OPENAI_API_KEY=replace-with-your-openai-key",
    ].join("\n");
    expectValid("safe application-specific MongoDB and hyphenated placeholders", x);
  }],
  ["safe credential placeholders in ordinary source remain valid", () => {
    const x = makeValidProject();
    x.files[6].content = "const JWT_SECRET = 'your-secret-key';\nconst mongoUri = 'mongodb://localhost:27017/campus-events-hub';";
    expectValid("safe credential placeholders in ordinary source", x);
  }],
  ["backend app environment references remain valid", () => {
    const x = makeValidProject();
    x.files[6].content = [
      "const mongoUri = process.env.MONGODB_URI;",
      "const jwtSecret = process.env.JWT_SECRET;",
      "const apiKey = process.env.API_KEY;",
      "module.exports = { mongoUri, jwtSecret, apiKey };",
    ].join("\n");
    expectValid("backend app environment references", x);
  }],
  ["Express request-derived auth token is not a hardcoded credential", () => {
    const x = makeValidProject();
    x.files[6].content = [
      "const express = require('express');",
      "const app = express();",
      "app.use((req, res, next) => {",
      "  const authToken = req.headers.authorization;",
      "  req.authToken = authToken;",
      "  next();",
      "});",
      "module.exports = app;",
    ].join("\n");
    expectValid("Express request-derived auth token", x);
  }],
  ["request-derived session and access tokens remain valid", () => {
    const x = makeValidProject();
    x.files[6].content = [
      "const sessionToken = request.cookies.sessionToken;",
      "const accessToken = req.get('authorization');",
      "module.exports = { sessionToken, accessToken };",
    ].join("\n");
    expectValid("request-derived session and access tokens", x);
  }],
  ["hardcoded backend app credentials remain rejected", () => {
    for (const assignment of [
      "const JWT_SECRET = 'live-jwt-secret';",
      "const MONGODB_URI = 'mongodb://user:password@db.example.invalid/app';",
      "const API_KEY = 'live-api-key';",
      "const AUTH_TOKEN = 'live-auth-token';",
      "const sessionToken = 'live-session-token';",
      "config.authToken = 'live-member-token';",
    ]) {
      const x = makeValidProject();
      x.files[6].content = assignment;
      expectInvalid(`hardcoded backend app credential: ${assignment.split(" ")[1]}`, x, "SENSITIVE_CONTENT");
    }
  }],
  ["credential-like prose and labels are not assignments", () => {
    const x = makeValidProject();
    x.files[6].content = [
      "const label = 'Authorization token';",
      "// AUTH_TOKEN is supplied by the request at runtime.",
      "module.exports = { label };",
    ].join("\n");
    expectValid("credential-like prose and labels", x);
  }],
  ["safe documentation configuration examples remain valid", () => {
    const x = makeValidProject();
    x.files[7].content = [
      "# Configuration",
      "JWT_SECRET=<your-jwt-secret>",
      "Use process.env.MONGODB_URI for the runtime database connection.",
    ].join("\n");
    expectValid("safe documentation configuration examples", x);
  }],
  ["real API key in .env.example", () => { const x = makeValidProject(); x.files[9].content = "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456"; expectInvalid("real API key in .env.example", x, "SENSITIVE_CONTENT"); }],
  ["real credential assignment in .env.example", () => { const x = makeValidProject(); x.files[9].content = "JWT_SECRET=production-secret-value"; expectInvalid("real credential assignment in .env.example", x, "SENSITIVE_CONTENT"); }],
  ["credentialed MongoDB URI in .env.example", () => { const x = makeValidProject(); x.files[9].content = "MONGO_URI=mongodb://example-user:example-password@db.example.invalid/app"; expectInvalid("credentialed MongoDB URI in .env.example", x, "SENSITIVE_CONTENT"); }],
  ["credentialed MongoDB URI under an ordinary backend app variable", () => {
    const x = makeValidProject();
    x.files[6].content = 'const connection = "mongodb://synthetic-user:synthetic-password@db.example.invalid/app";';
    const result = validateGeneratedProject(x);
    const issue = result.errors.find((item) => item.code === "SENSITIVE_CONTENT");
    assert.equal(issue?.file, "backend/src/app.js");
    assert.equal(issue?.detectionRule, "credentialed-mongodb-uri");
    assert.doesNotMatch(JSON.stringify(issue), /synthetic-password/);
  }],
  ["local MongoDB URI with password query is rejected", () => { const x = makeValidProject(); x.files[9].content = "MONGO_URI=mongodb://localhost:27017/app?password=not-a-placeholder"; expectInvalid("local MongoDB URI with password query is rejected", x, "SENSITIVE_CONTENT"); }],
  ["local MongoDB URI with token query is rejected", () => { const x = makeValidProject(); x.files[9].content = "MONGO_URI=mongodb://localhost:27017/app?access-token=not-a-placeholder"; expectInvalid("local MongoDB URI with token query is rejected", x, "SENSITIVE_CONTENT"); }],
  ["sensitive credential diagnostics identify file, rule and line without content", () => {
    const x = makeValidProject();
    x.files[9].content = "# safe example\nJWT_SECRET=production-secret-value";
    const result = validateGeneratedProject(x);
    const issue = result.errors.find((item) => item.code === "SENSITIVE_CONTENT");
    assert.ok(issue);
    assert.equal(issue.file, ".env.example");
    assert.equal(issue.line, 2);
    assert.equal(issue.detectionRule, "credential-assignment");
    assert.doesNotMatch(JSON.stringify(issue), /production-secret-value/);
  }],
  ["private key in .env.example", () => { const x = makeValidProject(); x.files[9].content = "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----"; expectInvalid("private key in .env.example", x, "SENSITIVE_CONTENT"); }],
  ["DSA private key content", () => { const x = makeValidProject(); x.files[3].content = "-----BEGIN DSA PRIVATE KEY-----\nsecret\n-----END DSA PRIVATE KEY-----"; expectInvalid("DSA private key content", x, "SENSITIVE_CONTENT"); }],
  ["encrypted private key content", () => { const x = makeValidProject(); x.files[3].content = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nsecret\n-----END ENCRYPTED PRIVATE KEY-----"; expectInvalid("encrypted private key content", x, "SENSITIVE_CONTENT"); }],
  ["private key content", () => { const x = makeValidProject(); x.files[3].content = "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----"; expectInvalid("private key content", x, "SENSITIVE_CONTENT"); }],
  ["obvious API secret", () => { const x = makeValidProject(); x.files[3].content = 'const OPENAI_API_KEY = "sk-abcdefghijklmnopqrstuvwxyz123456";'; expectInvalid("obvious API secret", x, "SENSITIVE_CONTENT"); }],
  ["ordinary token variables and CSS design tokens remain valid", () => {
    const x = makeValidProject();
    x.files[3].content = "export default function App() { const token = 'dark'; return <main>Example</main>; }";
    x.files.push({ path: "frontend/src/index.css", language: "css", content: ":root { --token: dark; --brand-token: solid; }" });
    expectValid("ordinary token variables and CSS design tokens remain valid", x);
  }],
  ["authentication token assignment remains sensitive", () => { const x = makeValidProject(); x.files[3].content = "const AUTH_TOKEN = 'live-auth-token'; export default function App() { return <main>Example</main>; }"; expectInvalid("authentication token assignment remains sensitive", x, "SENSITIVE_CONTENT"); }],
  ["OPENAI environment reference", () => { const x = makeValidProject(); x.files[5].content = "const apiKey = process.env.OPENAI_API_KEY;"; expectValid("OPENAI environment reference", x); }],
  ["ANTHROPIC environment reference", () => { const x = makeValidProject(); x.files[5].content = "const apiKey = process.env.ANTHROPIC_API_KEY;"; expectValid("ANTHROPIC environment reference", x); }],
  ["JWT environment reference", () => { const x = makeValidProject(); x.files[5].content = "const jwtSecret = process.env.JWT_SECRET;"; expectValid("JWT environment reference", x); }],
  ["MongoDB contract descriptions are not literal credentials", () => {
    const x = makeValidProject();
    x.files[6].content = "export const contract = { serverEnvironment: { MONGODB_URI: 'Optional MongoDB connection URI; an unset or example value is not a connected database.' } };";
    expectValid("MongoDB environment description", x);
  }],
  ["MongoDB descriptions cannot hide credentials", () => {
    for (const value of ["Optional", "Optional MongoDB URI: mongodb://user:pass@host/db", "Optional MongoDB URI" + "' + 'private", "live-db-password"]) {
      const x = makeValidProject();
      x.files[6].content = "const config = { MONGODB_URI: '" + value + "' };";
      expectInvalid("unsafe MongoDB value", x, "SENSITIVE_CONTENT");
    }
  }],
  ["MongoDB environment reference", () => { const x = makeValidProject(); x.files[5].content = "const mongoUri = process.env.MONGODB_URI;"; expectValid("MongoDB environment reference", x); }],
  ["database environment reference", () => { const x = makeValidProject(); x.files[5].content = "const databaseUrl = process.env.DATABASE_URL;"; expectValid("database environment reference", x); }],
  ["environment reference assigned to matching constant", () => { const x = makeValidProject(); x.files[5].content = "const MONGODB_URI = process.env.MONGODB_URI;"; expectValid("environment reference assigned to matching constant", x); }],
  ["gitignore markdown language rejected", () => { const x = makeValidProject(); x.files[8].language = "markdown"; expectInvalid("gitignore markdown language rejected", x, "LANGUAGE_EXTENSION_MISMATCH"); }],
  ["env example markdown language rejected", () => { const x = makeValidProject(); x.files[9].language = "markdown"; expectInvalid("env example markdown language rejected", x, "LANGUAGE_EXTENSION_MISMATCH"); }],
  ["missing required frontend file", () => { const x = makeValidProject(); x.files = x.files.filter((file) => file.path !== "frontend/src/App.jsx"); expectInvalid("missing required frontend file", x, "MISSING_REQUIRED_FILE"); }],
  ["missing required backend file", () => { const x = makeValidProject(); x.files = x.files.filter((file) => file.path !== "backend/src/app.js"); expectInvalid("missing required backend file", x, "MISSING_REQUIRED_FILE"); }],
  ["incorrectly cased required paths", () => { const x = makeValidProject(); x.files.find((file) => file.path === "backend/package.json").path = "backend/Package.json"; x.files.find((file) => file.path === ".gitignore").path = ".GITIGNORE"; x.files.find((file) => file.path === ".env.example").path = ".env.Example"; expectInvalid("incorrectly cased required paths", x, "MISSING_REQUIRED_FILE"); }],
  ["entrypoint referencing missing file", () => { const x = makeValidProject(); x.project.entrypoints.frontend = "frontend/src/DoesNotExist.jsx"; expectInvalid("entrypoint referencing missing file", x, "MISSING_ENTRYPOINT_FILE"); }],
  ["missing required stack technology", () => { const x = makeValidProject(); x.project.stack = ["react", "vite", "node", "express"]; expectInvalid("missing required stack technology", x, "MISSING_STACK_TECHNOLOGY"); }],
];

let failures = 0;

tests.forEach(([name, test]) => {
  try {
    test();
    console.log(`[PASS] ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`[FAIL] ${name}`);
    console.error(error.message);
  }
});

if (failures > 0) {
  console.error(`Generation validation tests failed: ${failures}`);
  process.exitCode = 1;
} else {
  console.log(`Generation validation tests passed: ${tests.length}`);
}
