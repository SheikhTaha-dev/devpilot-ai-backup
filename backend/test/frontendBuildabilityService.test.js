const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const {
  checkFrontendBuildability,
} = require("../src/services/frontendBuildabilityService");

function baseFiles(overrides = {}, extra = []) {
  const files = [
    { path: "frontend/package.json", content: JSON.stringify({ dependencies: { react: "^18.0.0", "react-dom": "^18.0.0" } }) },
    { path: "frontend/src/main.jsx", content: 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'import "./styles.css"; import data from "@/data.json"; import logo from "./logo.svg"; export default function App(){ return <main><img src={logo} alt={data.title}/><h1>{data.title}</h1></main>; }' },
    { path: "frontend/src/styles.css", content: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap'); body { margin: 0; color: #111827; }" },
    { path: "frontend/src/data.json", content: JSON.stringify({ title: "Offline check" }) },
    { path: "frontend/src/logo.svg", content: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 4 4\"><rect width=\"4\" height=\"4\"/></svg>" },
    { path: "frontend/index.html", content: '<div id="root"></div><script type="module" src="/src/main.jsx"></script>' },
    { path: "README.md", content: "generated" },
  ];
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const [path, content] of Object.entries(overrides)) byPath.set(path, { path, content });
  return [...byPath.values(), ...extra];
}

async function rejectsWithCode(promise, code) {
  try {
    await promise;
    assert.fail(`Expected ${code}`);
  } catch (error) {
    assert.equal(error?.code, code, error?.message);
  }
}

test("compiles valid JSX, CSS, JSON, local imports and assets in memory", async () => {
  const result = await checkFrontendBuildability(baseFiles());
  assert.equal(result.entrypoint, "frontend/src/main.jsx");
  assert.ok(result.outputBytes > 0);
});

test("normalizes a prefixed virtual frontend entrypoint without changing relative imports", async () => {
  const result = await checkFrontendBuildability(baseFiles(), {
    frontendEntrypoint: "./frontend/src/main.jsx",
  });
  assert.equal(result.entrypoint, "frontend/src/main.jsx");
  assert.ok(result.outputBytes > 0);
});

test("keeps ordinary relative imports on the virtual filesystem resolver", async () => {
  const result = await checkFrontendBuildability(baseFiles({
    "frontend/src/App.jsx": 'import Card from "./components/Card.jsx"; export default function App(){ return <main><Card /></main>; }',
  }, [
    { path: "frontend/src/components/Card.jsx", content: "export default function Card(){ return <article>Card</article>; }" },
  ]));
  assert.equal(result.entrypoint, "frontend/src/main.jsx");
  assert.ok(result.outputBytes > 0);
});

test("compiles a TypeScript React entrypoint", async () => {
  const files = baseFiles({
    "frontend/src/main.jsx": "",
    "frontend/src/main.tsx": 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.tsx"; createRoot(document.getElementById("root")!).render(<App />);',
    "frontend/index.html": '<div id="root"></div><script src="/src/main.tsx" type="module"></script>',
    "frontend/src/App.jsx": "",
    "frontend/src/App.tsx": "export default function App(): JSX.Element { return <main>TypeScript</main>; }",
  });
  const result = await checkFrontendBuildability(files, { frontendEntrypoint: "frontend/src/main.tsx" });
  assert.equal(result.entrypoint, "frontend/src/main.tsx");
});

test("compiles local CSS asset references and rejects missing CSS assets", async () => {
  const valid = await checkFrontendBuildability(baseFiles({
    "frontend/src/styles.css": "body { background-image: url('./logo.svg'); }",
  }));
  assert.ok(valid.outputBytes > 0);

  await rejectsWithCode(checkFrontendBuildability(baseFiles({
    "frontend/src/styles.css": "body { background-image: url('./missing.svg'); }",
  })), "FRONTEND_BUILD_IMPORT_UNRESOLVED");
});

test("rejects invalid source and unresolved or incorrectly cased local imports", async () => {
  await rejectsWithCode(checkFrontendBuildability(baseFiles({ "frontend/src/App.jsx": "export default function App( { return <div/>; }" })), "FRONTEND_BUILD_CHECK_FAILED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({ "frontend/src/App.jsx": 'import "./Missing"; export default function App(){ return <div/>; }' })), "FRONTEND_BUILD_IMPORT_UNRESOLVED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({ "frontend/src/App.jsx": 'import "./Styles.css"; export default function App(){ return <div/>; }' })), "FRONTEND_BUILD_IMPORT_UNRESOLVED");
});

test("rejects malformed CSS and unsupported or undeclared dependencies", async () => {
  await rejectsWithCode(checkFrontendBuildability(baseFiles({ "frontend/src/styles.css": "a {" })), "FRONTEND_BUILD_CHECK_FAILED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({
    "frontend/src/App.jsx": 'import { Missing } from "./Card.jsx"; export default function App(){ return <Missing />; }',
  }, [
    { path: "frontend/src/Card.jsx", content: "export const Present = () => <article>Card</article>;" },
  ])), "FRONTEND_BUILD_CHECK_FAILED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({ "frontend/src/App.jsx": 'import unknown from "not-approved"; export default function App(){ return <div>{unknown}</div>; }' })), "FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({ "frontend/package.json": JSON.stringify({ dependencies: { react: "^18.0.0", "react-dom": "^18.0.0" } }), "frontend/src/App.jsx": 'import { format } from "date-fns"; export default function App(){ return <div>{format(new Date(), "yyyy")}</div>; }' })), "FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED");
});

test("rejects a missing configured frontend entrypoint", async () => {
  await rejectsWithCode(checkFrontendBuildability(
    baseFiles().filter((file) => file.path !== "frontend/src/main.jsx"),
    { frontendEntrypoint: "frontend/src/main.jsx" },
  ), "FRONTEND_BUILD_CHECK_FAILED");
});

test("rejects an HTML shell that omits or mislinks the generated entrypoint", async () => {
  await rejectsWithCode(checkFrontendBuildability(baseFiles({
    "frontend/index.html": '<div id="root"></div>',
  })), "FRONTEND_BUILD_ENTRYPOINT_UNREFERENCED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({
    "frontend/index.html": '<div id="root"></div><script type="module" src="/src/old.jsx"></script>',
  })), "FRONTEND_BUILD_ENTRYPOINT_UNREFERENCED");
  await rejectsWithCode(checkFrontendBuildability(baseFiles({
    "frontend/index.html": '<!-- <script type="module" src="/src/main.jsx"></script> --><div id="root"></div>',
  })), "FRONTEND_BUILD_ENTRYPOINT_UNREFERENCED");
});

test("does not execute generated application code and accepts backend-required file sets after contract validation", async () => {
  const files = baseFiles({ "frontend/src/App.jsx": 'throw new Error("must not execute"); export default function App(){ return <div/>; }' }, [
    { path: "backend/package.json", content: "{}" },
    { path: "backend/src/app.js", content: "module.exports = {};" },
    { path: "backend/src/server.js", content: "require('./app');" },
  ]);
  const result = await checkFrontendBuildability(files);
  assert.ok(result.outputBytes > 0);
});

test("enforces bounded timeout and output limits", async () => {
  await rejectsWithCode(checkFrontendBuildability(baseFiles(), { timeoutMs: 1 }), "FRONTEND_BUILD_TIMEOUT");
  await rejectsWithCode(checkFrontendBuildability(baseFiles(), { maxOutputBytes: 1 }), "FRONTEND_BUILD_OUTPUT_TOO_LARGE");
});

function fakeWorkerFactory(workers, exitCode = null) {
  return () => {
    const worker = new EventEmitter();
    worker.terminate = () => Promise.resolve();
    workers.push(worker);
    if (exitCode !== null) setImmediate(() => worker.emit("exit", exitCode));
    return worker;
  };
}

test("clean and non-zero worker exits reject safely and release each concurrency slot exactly once", async () => {
  const workers = [];
  const workerFactory = fakeWorkerFactory(workers);
  const first = checkFrontendBuildability(baseFiles(), { workerFactory });
  const second = checkFrontendBuildability(baseFiles(), { workerFactory });
  await rejectsWithCode(checkFrontendBuildability(baseFiles(), { workerFactory }), "FRONTEND_BUILD_CHECK_UNAVAILABLE");
  workers[0].emit("exit", 0);
  workers[0].emit("error", new Error("late error"));
  workers[1].emit("exit", 0);
  await rejectsWithCode(first, "FRONTEND_BUILD_CHECK_UNAVAILABLE");
  await rejectsWithCode(second, "FRONTEND_BUILD_CHECK_UNAVAILABLE");

  await rejectsWithCode(checkFrontendBuildability(baseFiles(), { workerFactory: fakeWorkerFactory([], 1) }), "FRONTEND_BUILD_CHECK_UNAVAILABLE");
});


test("empty CSS background URLs are repaired without masking missing modules or assets", async () => {
  const { repairEmptyCssReferences } = require("../src/generation/repairs/missingStylesheets");
  const css = "frontend/src/styles.css";
  const files = baseFiles({ [css]: 'a{background-image:url("")} b{background:url( )} c{content:"url()"}' });
  await assert.rejects(checkFrontendBuildability(files), /Empty url-token/);
  const repaired = repairEmptyCssReferences(files);
  assert.equal(repaired.find((file) => file.path === css).content, 'a{background-image:none} b{background:none} c{content:"url()"}');
  await checkFrontendBuildability(repaired);
  const missing = baseFiles({ [css]: 'a{background:url("./absent.svg")}' });
  assert.equal(repairEmptyCssReferences(missing), missing);
  await rejectsWithCode(checkFrontendBuildability(missing), "FRONTEND_BUILD_IMPORT_UNRESOLVED");
  const js = baseFiles({ "frontend/src/main.jsx": 'import "";' });
  await assert.rejects(checkFrontendBuildability(repairEmptyCssReferences(js)), /Empty import-statement/);
});

test("empty stylesheet imports are removed without rewriting real imports or strings", async () => {
  const { repairEmptyCssReferences } = require("../src/generation/repairs/missingStylesheets");
  const css = "frontend/src/styles.css";
  const keep = `@import "./palette.css"; a::before{content:'@import "";'}`;
  const files = baseFiles({ [css]: `@import url(''); @import ""; @import url(); ${keep}`, "frontend/src/palette.css": "body{color:red}" });
  await assert.rejects(checkFrontendBuildability(files), /Empty import-rule/);
  const repaired = repairEmptyCssReferences(files);
  assert.equal(repaired.find((file) => file.path === css).content.trim(), keep);
  await checkFrontendBuildability(repaired);
  const missing = baseFiles({ [css]: '@import "./missing.css";' });
  assert.equal(repairEmptyCssReferences(missing), missing);
  await rejectsWithCode(checkFrontendBuildability(missing), "FRONTEND_BUILD_IMPORT_UNRESOLVED");
});
