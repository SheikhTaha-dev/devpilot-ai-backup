const assert = require("node:assert/strict");
const test = require("node:test");
const { validateFrontendDependencies } = require("../src/generation/validators/frontendDependencyValidator");
const { validateCandidate } = require("../src/services/projectGenerationService");

function files({ packageJson = '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}', source = 'import "lucide-react"; export default function App() { return <div />; }' } = {}) {
  return [
    { path: "frontend/package.json", language: "json", content: packageJson },
    { path: "frontend/src/App.jsx", language: "jsx", content: source },
  ];
}

test("declared lucide-react package imports are accepted", () => {
  const result = validateFrontendDependencies(files({ packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","lucide-react":"^0.468.0"}}' }));
  assert.deepEqual(result, []);
});

test("declared prop-types package imports are accepted", () => {
  const result = validateFrontendDependencies(files({
    packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","prop-types":"15.8.1"}}',
    source: 'import PropTypes from "prop-types"; export default function App(){ return <div />; }',
  }));
  assert.deepEqual(result, []);
});

test("peerDependencies do not bypass the frontend runtime dependency allowlist", () => {
  const result = validateFrontendDependencies(files({
    packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"},"peerDependencies":{"prop-types":"15.8.1"}}',
    source: 'import PropTypes from "prop-types"; export default function App(){ return <div />; }',
  }));
  assert.equal(result[0].code, "UNDECLARED_FRONTEND_DEPENDENCY");
  assert.equal(result[0].packageName, "prop-types");
});

test("a package declared in dependencies remains accepted even when peerDependencies are present", () => {
  const result = validateFrontendDependencies(files({
    packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","prop-types":"15.8.1"},"peerDependencies":{"prop-types":"15.8.1"}}',
    source: 'import PropTypes from "prop-types"; export default function App(){ return <div />; }',
  }));
  assert.deepEqual(result, []);
});

test("missing and dev-only packages are rejected with file and location metadata", () => {
  const missing = validateFrontendDependencies(files());
  assert.equal(missing[0].code, "UNDECLARED_FRONTEND_DEPENDENCY");
  assert.equal(missing[0].file, "frontend/src/App.jsx");
  assert.equal(missing[0].packageName, "lucide-react");
  assert.equal(typeof missing[0].line, "number");

  const devOnly = validateFrontendDependencies(files({ packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"},"devDependencies":{"lucide-react":"^0.468.0"}}' }));
  assert.equal(devOnly[0].code, "UNDECLARED_FRONTEND_DEPENDENCY");
});

test("package subpaths and scoped packages use their package roots", () => {
  const result = validateFrontendDependencies(files({
    packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","lucide-react":"^0.468.0","@radix-ui/react-dialog":"^1.1.0"}}',
    source: 'import "lucide-react/dist/icons"; import "@radix-ui/react-dialog"; export default function App() { return <div />; }',
  }));
  assert.deepEqual(result, []);
});

test("re-exports and static dynamic imports use the same package declaration rule", () => {
  const result = validateFrontendDependencies(files({
    packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","lucide-react":"^0.468.0"}}',
    source: 'export { Menu } from "lucide-react"; const load = () => import("lucide-react/dist/icons"); export default function App() { return <div />; }',
  }));
  assert.deepEqual(result, []);
});

test("relative, alias, CSS, asset, URL, and builtin imports are not package dependencies", () => {
  const result = validateFrontendDependencies(files({ source: 'import "./theme.css"; import "@/icons/logo.svg"; import "https://example.test/module.js"; import "node:path"; export default function App() { return <img src="./logo.svg" />; }' }));
  assert.deepEqual(result, []);
});

test("CSS-like tokens in JSX are rejected while quoted inline styles and CSS files remain valid", () => {
  for (const source of [
    'const style = { color: #1d4ed8 }; export default function App(){ return <main />; }',
    'const style = { padding: 24px, fontSize: 1.5rem }; export default function App(){ return <main />; }',
  ]) {
    const issues = validateFrontendDependencies(files({ source }));
    assert.equal(issues[0].code, "FRONTEND_IMPORT_PARSE_FAILED");
    assert.equal(issues[0].file, "frontend/src/App.jsx");
    assert.equal(typeof issues[0].line, "number");
    assert.equal(typeof issues[0].column, "number");
  }

  const valid = validateFrontendDependencies([
    ...files({ source: 'export default function App(){ return <main style={{ color: "#1d4ed8", padding: "24px", fontSize: "1.5rem", minHeight: "100vh" }} />; }' }),
    { path: "frontend/src/style.css", language: "css", content: ".card { color: #1d4ed8; padding: 24px; font-size: 1.5rem; min-height: 100vh; }" },
  ]);
  assert.deepEqual(valid, []);
});

test("unsupported packages remain blocking through validateCandidate", () => {
  const candidate = {
    schemaVersion: 1,
    project: { name: "Site", summary: "A site", stack: ["React", "Vite", "Node.js", "Express", "MongoDB"], entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" } },
    files: [
      ...files({ packageJson: '{"name":"site","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","some-package":"^1.0.0"}}', source: 'import "some-package"; export default function App() { return <div />; }' }),
      { path: "frontend/index.html", language: "html", content: '<div id="root"></div>' },
      { path: "frontend/src/main.jsx", language: "jsx", content: 'import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
      { path: "backend/package.json", language: "json", content: '{"name":"api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}' },
      { path: "backend/src/server.js", language: "javascript", content: "const app = require('./app');" },
      { path: "backend/src/app.js", language: "javascript", content: "module.exports = {};" },
      { path: "README.md", language: "markdown", content: "# Site" },
      { path: ".gitignore", language: "text", content: "node_modules" },
      { path: ".env.example", language: "text", content: "MONGODB_URI=your_mongodb_uri_here" },
    ],
  };
  const result = validateCandidate(candidate, { requirements: {} });
  assert.ok(result.blockingIssues.some((issue) => issue.code === "UNSUPPORTED_FRONTEND_DEPENDENCY"), JSON.stringify(result.blockingIssues));
});

test("Vite build imports require declared tooling and stay outside the runtime allowlist", () => {
  const source = 'import { defineConfig } from "vite"; import react from "@vitejs/plugin-react";';
  const candidate = files({ source, packageJson: JSON.stringify({
    devDependencies: { vite: "^6.0.0", "@vitejs/plugin-react": "^4.0.0" },
  }) });
  assert.equal(validateFrontendDependencies(candidate).length, 2);
  candidate[1].path = "frontend/vite.config.js";
  assert.deepEqual(validateFrontendDependencies(candidate), []);
  candidate[0].content = "{}";
  assert.equal(validateFrontendDependencies(candidate).length, 2);
});
