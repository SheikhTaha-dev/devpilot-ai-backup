const assert = require("node:assert/strict");
const test = require("node:test");
const {
  collectFrontendRenderedCompositionEvidence,
  validateFrontendQuality,
} = require("../src/generation/validators/frontendQualityValidator");
const { repairMissingStylesheets } = require("../src/generation/repairs/missingStylesheets");

function frontendFiles({ app = "<main><h1>Welcome</h1></main>", css = "", appImports = "", main = 'import App from "./App.jsx"; import "./base.css"; createRoot(root).render(<App />);' } = {}) {
  return [
    { path: "frontend/src/main.jsx", content: main },
    { path: "frontend/src/App.jsx", content: `${appImports}\n${app}` },
    { path: "frontend/src/base.css", content: css },
  ];
}

function sharedShellFiles({ page = "<section><h1>Home</h1></section>", pageImports = "", app = null, header = null, footer = null } = {}) {
  const appSource = app || `import Header from "./components/Header.jsx"; import Footer from "./components/Footer.jsx"; import Home from "./pages/Home.jsx"; export default function App() { return <><Header /><main><Routes><Route path="/" element={<Home />} /></Routes></main><Footer /></>; }`;
  return [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./base.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: appSource },
    { path: "frontend/src/components/Header.jsx", content: header || 'export default function Header() { return <header><nav><a href="/">Home</a></nav></header>; }' },
    { path: "frontend/src/components/Footer.jsx", content: footer || 'export default function Footer() { return <footer>Footer</footer>; }' },
    { path: "frontend/src/pages/Home.jsx", content: `${pageImports}\nexport default function Home() { return ${page}; }` },
    { path: "frontend/src/base.css", content: "header { display:block; } nav { display:flex; } footer { display:block; } main { display:block; }" },
  ];
}

function requestedPageFiles({ app, extraFiles = [] }) {
  return [
    { path: "frontend/src/main.jsx", content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
    { path: "frontend/src/App.jsx", content: `import { Routes, Route } from "react-router-dom"; ${app}` },
    { path: "frontend/src/base.css", content: "main { display:block; }" },
    ...extraFiles,
  ];
}

function requestedPageCompletionIssues(files, requestedPages, frontendEntrypoint = "frontend/src/main.jsx") {
  return validateFrontendQuality(files, { requestedPages, frontendEntrypoint })
    .filter((issue) => issue.code === "REQUESTED_PAGE_DESTINATION_MISSING");
}

test("rendered composition evidence reports the canonical root and directly rendered components", () => {
  const files = [
    {
      path: "frontend/src/main.jsx",
      content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import Unused from "./Unused.jsx"; createRoot(document.getElementById("root")).render(<App />);',
    },
    {
      path: "frontend/src/App.jsx",
      content: 'import Dashboard from "./Dashboard.jsx"; export default function App(){return <main><Dashboard /></main>}',
    },
    { path: "frontend/src/Dashboard.jsx", content: "export default function Dashboard(){return <section>Dashboard</section>}" },
    { path: "frontend/src/Unused.jsx", content: "export default function Unused(){return <aside>Unused</aside>}" },
  ];

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.frontendEntrypoint, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.ambiguities, []);
  assert.deepEqual(evidence.files, [
    "frontend/src/App.jsx",
    "frontend/src/Dashboard.jsx",
    "frontend/src/main.jsx",
  ]);
  assert.deepEqual(evidence.components, [
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
    { name: "Dashboard", renderedName: "Dashboard", componentName: "Dashboard", identityStatus: "resolved", filePath: "frontend/src/Dashboard.jsx" },
  ]);
});

test("rendered composition evidence resolves fragments and supported named and default imports", () => {
  const files = [
    {
      path: "frontend/src/main.jsx",
      content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);',
    },
    {
      path: "frontend/src/App.jsx",
      content: 'import { Header as SiteHeader } from "./Header.jsx"; import ContentPanel from "./Content.jsx"; import AnonymousCard from "./Anonymous.jsx"; export default function App(){return <><SiteHeader /><ContentPanel /><AnonymousCard /></>}',
    },
    { path: "frontend/src/Header.jsx", content: "export function Header(){return <header>Header</header>}" },
    { path: "frontend/src/Content.jsx", content: "const Content=()=> <main>Content</main>; export default Content;" },
    { path: "frontend/src/Anonymous.jsx", content: "export default () => <aside>Anonymous</aside>;" },
  ];

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.components, [
    { name: "AnonymousCard", renderedName: "AnonymousCard", componentName: null, identityStatus: "uncertain", filePath: "frontend/src/Anonymous.jsx" },
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
    { name: "ContentPanel", renderedName: "ContentPanel", componentName: "Content", identityStatus: "resolved", filePath: "frontend/src/Content.jsx" },
    { name: "SiteHeader", renderedName: "SiteHeader", componentName: "Header", identityStatus: "resolved", filePath: "frontend/src/Header.jsx" },
  ]);
  assert.deepEqual(evidence.files, [
    "frontend/src/Anonymous.jsx",
    "frontend/src/App.jsx",
    "frontend/src/Content.jsx",
    "frontend/src/Header.jsx",
    "frontend/src/main.jsx",
  ]);
});

test("rendered composition evidence reports unsupported conditional composition without inventing components", () => {
  const files = [
    {
      path: "frontend/src/main.jsx",
      content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);',
    },
    {
      path: "frontend/src/App.jsx",
      content: 'import Dashboard from "./Dashboard.jsx"; export default function App(){return <>{enabled && <Dashboard />}</>}',
    },
    { path: "frontend/src/Dashboard.jsx", content: "export default function Dashboard(){return <main>Dashboard</main>}" },
  ];

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, false);
  assert.deepEqual(evidence.files, ["frontend/src/App.jsx", "frontend/src/main.jsx"]);
  assert.deepEqual(evidence.components, [
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
  ]);
  assert.ok(evidence.ambiguities.some((item) => item.code === "UNSUPPORTED_JSX_EXPRESSION"
    && item.filePath === "frontend/src/App.jsx"
    && item.componentName === "App"));
});

test("route element components contribute passive evidence without changing requested-page acceptance", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<><Events /></>} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.components, [
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
    { name: "Events", renderedName: "Events", componentName: "Events", identityStatus: "resolved", filePath: "frontend/src/pages/Events.jsx" },
  ]);
  assert.equal(evidence.routes[0].pageStatus, "unresolved");
  assert.deepEqual(requestedPageCompletionIssues(files, ["Events"]), []);
});

test("rendered composition evidence follows components inside a native route wrapper", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<div><Events /></div>} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.components, [
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
    { name: "Events", renderedName: "Events", componentName: "Events", identityStatus: "resolved", filePath: "frontend/src/pages/Events.jsx" },
  ]);
  assert.deepEqual(requestedPageCompletionIssues(files, ["Events"]), []);
});

test("rendered composition evidence follows nested native wrappers and fragments", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; import Resources from "./pages/Resources.jsx"; export default function App(){return <Routes><Route path="/events" element={<section><div><><Events /><Resources /></></div></section>} /></Routes>}',
    extraFiles: [
      { path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" },
      { path: "frontend/src/pages/Resources.jsx", content: "export default function Resources(){return <aside>Resources</aside>}" },
    ],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.components, [
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
    { name: "Events", renderedName: "Events", componentName: "Events", identityStatus: "resolved", filePath: "frontend/src/pages/Events.jsx" },
    { name: "Resources", renderedName: "Resources", componentName: "Resources", identityStatus: "resolved", filePath: "frontend/src/pages/Resources.jsx" },
  ]);
});

test("rendered route evidence preserves every statically resolved component and explicit page provenance", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; import Calendar from "./components/Calendar.jsx"; import Dashboard from "./pages/Dashboard.jsx"; export default function App(){return <Routes><Route path="/events" element={<div><Events /><Calendar /></div>} /><Route path="/dashboard" element={<section><Dashboard /></section>} /></Routes>}',
    extraFiles: [
      { path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" },
      { path: "frontend/src/components/Calendar.jsx", content: "export default function Calendar(){return <aside>Calendar</aside>}" },
      { path: "frontend/src/pages/Dashboard.jsx", content: "export default function Dashboard(){return <main>Dashboard</main>}" },
    ],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx", {
    pageOwnership: [
      { path: "frontend/src/pages/Events.jsx", role: "page", pages: ["Events"] },
      { path: "frontend/src/components/Calendar.jsx", role: "shared", pages: ["Events"] },
      { path: "frontend/src/pages/Dashboard.jsx", role: "page", pages: ["Dashboard"] },
    ],
    pageDefinitions: [
      { id: "page-events", name: "Events" },
      { id: "page-dashboard", name: "Dashboard" },
    ],
  });

  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.routes.map((route) => ({
    route: route.route,
    pageIds: route.pageIds,
    rendered: route.renderedComponents.map((component) => component.componentName),
    files: route.renderedComponents.map((component) => component.filePath),
  })), [
    { route: "/events", pageIds: ["page-events"], rendered: ["Events", "Calendar"], files: ["frontend/src/pages/Events.jsx", "frontend/src/components/Calendar.jsx"] },
    { route: "/dashboard", pageIds: ["page-dashboard"], rendered: ["Dashboard"], files: ["frontend/src/pages/Dashboard.jsx"] },
  ]);
  assert.deepEqual(evidence.pageAssociations, [
    {
      pageId: "page-events",
      pageName: "Events",
      filePaths: ["frontend/src/pages/Events.jsx"],
      confidence: "proven",
      components: [{ name: "Events", renderedName: "Events", componentName: "Events", identityStatus: "resolved", filePath: "frontend/src/pages/Events.jsx" }],
    },
    {
      pageId: "page-dashboard",
      pageName: "Dashboard",
      filePaths: ["frontend/src/pages/Dashboard.jsx"],
      confidence: "proven",
      components: [{ name: "Dashboard", renderedName: "Dashboard", componentName: "Dashboard", identityStatus: "resolved", filePath: "frontend/src/pages/Dashboard.jsx" }],
    },
  ]);
  assert.equal(evidence.ownership.status, "proven");
});

test("unsupported route composition stays unresolved and whole-project evidence does not invent page ownership", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={enabled ? <Events /> : <main />} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, false);
  assert.equal(evidence.ownership.status, "unresolved");
  assert.equal(evidence.ownership.source, "no-authoritative-page-ownership");
  assert.deepEqual(evidence.pageAssociations, []);
  assert.ok(evidence.ambiguities.some((item) => item.code === "UNSUPPORTED_ROUTE_COMPOSITION"));
});

test("conditional JSX inside a native route wrapper remains resolvable", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<div>{enabled && <Events />}</div>} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.files, ["frontend/src/App.jsx", "frontend/src/main.jsx", "frontend/src/pages/Events.jsx"]);
  assert.deepEqual(evidence.components, [
    { name: "App", renderedName: "App", componentName: "App", identityStatus: "resolved", filePath: "frontend/src/App.jsx" },
    { name: "Events", renderedName: "Events", componentName: "Events", identityStatus: "resolved", filePath: "frontend/src/pages/Events.jsx" },
  ]);
  assert.deepEqual(evidence.ambiguities, []);
  assert.deepEqual(requestedPageCompletionIssues(files, ["Events"]), []);
});

test("conditional branches and mapped JSX inside native route wrappers are resolved without evaluating expressions", () => {
  const files = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; import Empty from "./pages/Empty.jsx"; export default function App(){return <Routes><Route path="/events" element={<section>{ready ? <Events /> : <Empty />}</section>} /></Routes>}',
    extraFiles: [
      { path: "frontend/src/pages/Events.jsx", content: 'import EventCard from "../EventCard.jsx"; export default function Events(){return <main>{items.filter(Boolean).map((item) => <EventCard item={item} />)}</main>}' },
      { path: "frontend/src/pages/Empty.jsx", content: "export default function Empty(){return <aside>Empty</aside>}" },
      { path: "frontend/src/EventCard.jsx", content: "export default function EventCard(){return <article>Event</article>}" },
    ],
  });

  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.ambiguities, []);
  assert.deepEqual(evidence.components.map((component) => component.componentName).sort(), ["App", "Empty", "EventCard", "Events"]);
  assert.deepEqual(requestedPageCompletionIssues(files, ["Events"]), []);
});

test("nested supported JSX expressions remain resolvable while opaque native children stay inconclusive", () => {
  const nestedFiles = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<div>{items.map((item) => <section>{item.visible && <Events />}</section>)}</div>} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });
  const nestedEvidence = collectFrontendRenderedCompositionEvidence(nestedFiles, "frontend/src/main.jsx");
  assert.equal(nestedEvidence.complete, true);
  assert.deepEqual(nestedEvidence.ambiguities, []);

  const opaqueFiles = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<div>{renderBody}</div>} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });
  const opaqueEvidence = collectFrontendRenderedCompositionEvidence(opaqueFiles, "frontend/src/main.jsx");
  assert.equal(opaqueEvidence.complete, false);
  assert.ok(opaqueEvidence.ambiguities.some((item) => item.code === "UNSUPPORTED_NATIVE_ELEMENT_CHILD"
    && item.filePath === "frontend/src/App.jsx"));
});

test("initial multi-page validation accepts a supported composition without route declarations when page ownership proves every page", () => {
  const files = [
    { path: "frontend/src/main.jsx", content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'import Home from "./pages/Home.jsx"; import Events from "./pages/Events.jsx"; export default function App(){return <main><Home /><Events /></main>}' },
    { path: "frontend/src/pages/Home.jsx", content: "export default function Home(){return <section><h1>Home</h1></section>}" },
    { path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <section><h1>Events</h1></section>}" },
    { path: "frontend/src/base.css", content: "main { display:block; }" },
  ];
  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx", {
    pageOwnership: [
      { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
      { path: "frontend/src/pages/Events.jsx", role: "page", pages: ["Events"] },
    ],
    pageDefinitions: [{ id: "page-home", name: "Home" }, { id: "page-events", name: "Events" }],
  });

  const issues = validateFrontendQuality(files, {
    requestedPages: ["Home", "Events"],
    frontendEntrypoint: "frontend/src/main.jsx",
    requireRequestedPageEvidence: true,
    renderedCompositionEvidence: evidence,
  });

  assert.equal(evidence.complete, true);
  assert.equal(evidence.ownership.status, "proven");
  assert.deepEqual(evidence.pageAssociations.map((page) => page.pageName), ["Home", "Events"]);
  assert.equal(issues.some((issue) => issue.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"), false);
});

test("initial multi-page validation fails closed when route or rendered page evidence is missing", () => {
  const files = frontendFiles({
    main: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./base.css"; createRoot(document.getElementById("root")).render(<App />);',
    app: "export default function App(){return <main><h1>Home</h1></main>}",
    css: "main { display:block; }",
  });
  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  const issues = validateFrontendQuality(files, {
    requestedPages: ["Home", "Events"],
    frontendEntrypoint: "frontend/src/main.jsx",
    requireRequestedPageEvidence: true,
    renderedCompositionEvidence: evidence,
  });
  const issue = issues.find((item) => item.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");

  assert.ok(issue);
  assert.deepEqual(issue.pages, ["Home", "Events"]);
  assert.equal(issue.routeCompleteness, "inconclusive");
});

test("initial multi-page validation fails closed for ambiguous composition evidence", () => {
  const files = frontendFiles({
    main: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./base.css"; createRoot(document.getElementById("root")).render(<App />);',
    appImports: 'import Events from "./Events.jsx";',
    app: "export default function App(){return <main><h1>Home</h1>{enabled && <Events />}</main>}",
    css: "main { display:block; }",
  });
  files.push({ path: "frontend/src/Events.jsx", content: "export default function Events(){return <section>Events</section>}" });
  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  const issues = validateFrontendQuality(files, {
    requestedPages: ["Home", "Events"],
    frontendEntrypoint: "frontend/src/main.jsx",
    requireRequestedPageEvidence: true,
    renderedCompositionEvidence: evidence,
  });

  assert.equal(evidence.complete, false);
  assert.ok(issues.some((issue) => issue.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"));
});

test("initial multi-page validation identifies a missing page in otherwise proven composition", () => {
  const files = frontendFiles({
    main: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./base.css"; createRoot(document.getElementById("root")).render(<App />);',
    appImports: 'import Home from "./Home.jsx";',
    app: "export default function App(){return <main><Home /></main>}",
    css: "main { display:block; }",
  });
  files.push({ path: "frontend/src/Home.jsx", content: "export default function Home(){return <section>Home</section>}" });
  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx", {
    pageOwnership: [{ path: "frontend/src/Home.jsx", role: "page", pages: ["Home"] }],
    pageDefinitions: [{ id: "page-home", name: "Home" }, { id: "page-events", name: "Events" }],
  });
  const issues = validateFrontendQuality(files, {
    requestedPages: ["Home", "Events"],
    frontendEntrypoint: "frontend/src/main.jsx",
    requireRequestedPageEvidence: true,
    renderedCompositionEvidence: evidence,
  });
  const issue = issues.find((item) => item.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");

  assert.ok(issue);
  assert.deepEqual(issue.pages, ["Events"]);
});

test("single-page initial validation does not require route or ownership evidence", () => {
  const files = frontendFiles({ css: "main { display:block; }" });
  const evidence = collectFrontendRenderedCompositionEvidence(files, "frontend/src/main.jsx");
  const issues = validateFrontendQuality(files, {
    requestedPages: ["Home"],
    frontendEntrypoint: "frontend/src/main.jsx",
    requireRequestedPageEvidence: true,
    renderedCompositionEvidence: evidence,
  });

  assert.equal(issues.some((issue) => issue.code === "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE"), false);
});

test("detects App-owned Header and Footer mounted again by a routed page", () => {
  const files = sharedShellFiles({
    pageImports: 'import Header from "../components/Header.jsx"; import Footer from "../components/Footer.jsx";',
    page: "<><Header /><main><h1>Home</h1></main><Footer /></>",
  });
  const issues = validateFrontendQuality(files);
  assert.ok(issues.some((issue) => issue.code === "DUPLICATE_SHARED_HEADER"));
  assert.ok(issues.some((issue) => issue.code === "DUPLICATE_SHARED_FOOTER"));
  assert.ok(issues.some((issue) => issue.code === "NESTED_PAGE_MAIN_LANDMARK" && issue.path === "frontend/src/pages/Home.jsx"));
});

test("detects a nested main landmark introduced by a rendered shared child", () => {
  const files = sharedShellFiles({
    pageImports: 'import PageContent from "../components/PageContent.jsx";',
    page: "<PageContent />",
  });
  files.push({
    path: "frontend/src/components/PageContent.jsx",
    content: "export default function PageContent() { return <main><h1>Home</h1></main>; }",
  });

  const issues = validateFrontendQuality(files);
  const issue = issues.find((item) => item.code === "NESTED_PAGE_MAIN_LANDMARK");
  assert.ok(issue);
  assert.equal(issue.path, "frontend/src/components/PageContent.jsx");
  assert.deepEqual(issue.affectedFiles, [
    "frontend/src/pages/Home.jsx",
    "frontend/src/components/PageContent.jsx",
  ]);

  const repaired = files.map((file) => ({ ...file }));
  repaired.find((file) => file.path === "frontend/src/components/PageContent.jsx").content = "export default function PageContent() { return <section><h1>Home</h1></section>; }";
  assert.equal(validateFrontendQuality(repaired).some((item) => item.code === "NESTED_PAGE_MAIN_LANDMARK"), false);
});

test("does not flag responsive variants inside one shared Header or an unused shell component", () => {
  const files = sharedShellFiles({
    header: 'export default function Header() { return <header><button type="button">Menu</button><nav><a href="/">Home</a></nav></header>; }',
  });
  files.push({ path: "frontend/src/components/UnusedHeader.jsx", content: 'export default function Header() { return <header><nav>Unused</nav></header>; }' });
  files.push({ path: "frontend/src/components/UnusedFooter.jsx", content: 'export default function Footer() { return <footer>Unused</footer>; }' });
  const issues = validateFrontendQuality(files);
  assert.equal(issues.some((issue) => issue.code === "DUPLICATE_SHARED_HEADER"), false);
  assert.equal(issues.some((issue) => issue.code === "DUPLICATE_SHARED_FOOTER"), false);
});

test("resolves aliased shared-shell imports and reports their duplicate ownership", () => {
  const files = sharedShellFiles({
    app: 'import { default as SiteHeader } from "./components/Header.jsx"; import SiteFooter from "./components/Footer.jsx"; import Home from "./pages/Home.jsx"; export default function App() { return <><SiteHeader /><Routes><Route path="/" element={<Home />} /></Routes><SiteFooter /></>; }',
    pageImports: 'import SiteHeader from "../components/Header.jsx"; import SiteFooter from "../components/Footer.jsx";',
    page: "<><SiteHeader /><section><h1>Home</h1></section><SiteFooter /></>",
  });
  const issues = validateFrontendQuality(files);
  assert.ok(issues.some((issue) => issue.code === "DUPLICATE_SHARED_HEADER"));
  assert.ok(issues.some((issue) => issue.code === "DUPLICATE_SHARED_FOOTER"));
});

test("does not block composition when no clear application-shell ownership can be established", () => {
  const files = frontendFiles({
    appImports: 'import Header from "./components/Header.jsx"; import Home from "./pages/Home.jsx";',
    app: "export default function App() { return <Home />; }",
  });
  files.push({ path: "frontend/src/components/Header.jsx", content: 'export default function Header() { return <header><nav>Header</nav></header>; }' });
  files.push({ path: "frontend/src/pages/Home.jsx", content: 'import Header from "../components/Header.jsx"; export default function Home() { return <><Header /><section>Home</section></>; }' });
  const issues = validateFrontendQuality(files);
  assert.equal(issues.some((issue) => issue.code.startsWith("DUPLICATE_SHARED_")), false);
});

test("does not treat unrelated components named Header or Footer as shared shell owners", () => {
  const files = sharedShellFiles({
    header: 'export default function Header() { return <span>Local header content</span>; }',
    footer: 'export default function Footer() { return <span>Local footer content</span>; }',
    pageImports: 'import Header from "../components/Header.jsx"; import Footer from "../components/Footer.jsx";',
    page: "<><Header /><section>Home</section><Footer /></>",
  });
  const issues = validateFrontendQuality(files);
  assert.equal(issues.some((issue) => issue.code === "DUPLICATE_SHARED_HEADER"), false);
  assert.equal(issues.some((issue) => issue.code === "DUPLICATE_SHARED_FOOTER"), false);
});

test("shared-navigation contract rejects repeated site navigation in routed pages without rejecting shared or contextual navigation", () => {
  const repeated = [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./base.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'import Home from "./pages/Home.jsx"; import About from "./pages/About.jsx"; export default function App(){return <Routes><Route path="/" element={<Home />} /><Route path="/about" element={<About />} /></Routes>}' },
    { path: "frontend/src/pages/Home.jsx", content: 'export default function Home(){return <><nav className="home-nav"><a href="/">Home</a><a href="/about">About</a></nav><main>Home</main></>}' },
    { path: "frontend/src/pages/About.jsx", content: 'export default function About(){return <><nav className="about-nav"><a href="/">Home</a><a href="/about">About</a></nav><main>About</main></>}' },
    { path: "frontend/src/base.css", content: ".home-nav{display:flex;background:#111}.about-nav{display:flex;background:#fff}" },
  ];
  const sharedShell = { navigation: "One shared site navigation owned by the application shell" };
  const repeatedIssues = validateFrontendQuality(repeated, { sharedShell });
  const issue = repeatedIssues.find((item) => item.code === "DUPLICATE_PAGE_NAVIGATION");

  assert.ok(issue);
  assert.deepEqual(issue.routePageFiles, ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx"]);
  assert.deepEqual(issue.affectedFiles, ["frontend/src/pages/Home.jsx", "frontend/src/pages/About.jsx", "frontend/src/App.jsx"]);
  assert.deepEqual(issue.navigationDestinations, ["/", "/about"]);
  assert.equal(validateFrontendQuality(repeated).some((item) => item.code === "DUPLICATE_PAGE_NAVIGATION"), false);

  const shared = repeated.map((file) => ({ ...file }));
  shared.push({ path: "frontend/src/components/Header.jsx", content: 'export default function Header(){return <nav><a href="/">Home</a><a href="/about">About</a></nav>}' });
  shared.find((file) => file.path === "frontend/src/pages/Home.jsx").content = 'import Header from "../components/Header.jsx"; export default function Home(){return <><Header /><main>Home</main></>}';
  shared.find((file) => file.path === "frontend/src/pages/About.jsx").content = 'import Header from "../components/Header.jsx"; export default function About(){return <><Header /><main>About</main></>}';
  assert.equal(validateFrontendQuality(shared, { sharedShell }).some((item) => item.code === "DUPLICATE_PAGE_NAVIGATION"), false);

  const contextual = repeated.map((file) => ({ ...file }));
  contextual.find((file) => file.path === "frontend/src/pages/Home.jsx").content = 'export default function Home(){return <><nav><a href="/">Overview</a><a href="/news">News</a></nav><main>Home</main></>}';
  contextual.find((file) => file.path === "frontend/src/pages/About.jsx").content = 'export default function About(){return <><nav><a href="/about">About</a><a href="/team">Team</a></nav><main>About</main></>}';
  assert.equal(validateFrontendQuality(contextual, { sharedShell }).some((item) => item.code === "DUPLICATE_PAGE_NAVIGATION"), false);

  const breadcrumbs = repeated.map((file) => ({ ...file }));
  breadcrumbs.find((file) => file.path === "frontend/src/pages/Home.jsx").content = 'export default function Home(){return <><nav aria-label="Breadcrumb"><a href="/">Home</a><a href="/about">About</a></nav><main>Home</main></>}';
  breadcrumbs.find((file) => file.path === "frontend/src/pages/About.jsx").content = 'export default function About(){return <><nav aria-label="Breadcrumb"><a href="/">Home</a><a href="/about">About</a></nav><main>About</main></>}';
  assert.equal(validateFrontendQuality(breadcrumbs, { sharedShell }).some((item) => item.code === "DUPLICATE_PAGE_NAVIGATION"), false);
});

test("quality validator flags browser-default navigation without reachable styles", () => {
  const issues = validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; createRoot(root).render(<App />);',
    app: "<nav><ul><li><a href='/'>Home</a></li></ul></nav>",
    css: "",
  }));

  assert.ok(issues.some((issue) => issue.code === "UNSTYLED_NAVIGATION"));
});

test("a font import alone does not count as styled navigation", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<nav><ul><li><a href='/'>Home</a></li></ul></nav>",
    css: "@import url('https://fonts.googleapis.com/css2?family=Inter');",
  }));

  assert.ok(issues.some((issue) => issue.code === "UNSTYLED_NAVIGATION"));
});

test("reachable authored CSS with responsive navigation passes quality checks", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<nav className="siteNav"><a href="/">Home</a></nav>',
    css: ".siteNav { display:flex; gap:1rem; } @media (max-width: 40rem) { .siteNav { flex-wrap:wrap; } }",
  }));

  assert.deepEqual(issues, []);
});

test("class-based layouts without reachable authored CSS are rejected with an actionable file", () => {
  const issues = validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; createRoot(root).render(<App />);',
    app: '<main className="pageShell"><h1>Welcome</h1></main>',
    css: ".pageShell { color: #111; }",
  }));

  const issue = issues.find((item) => item.code === "UNSTYLED_CLASS_BASED_LAYOUT");
  assert.equal(issue.path, "frontend/src/App.jsx");
  assert.deepEqual(issue.affectedFiles, ["frontend/src/App.jsx"]);
});

test("inline styles and recognized CSS-in-JS styling are not falsely rejected as class-based CSS gaps", () => {
  const inlineIssues = validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; createRoot(root).render(<App />);',
    app: '<main className="pageShell" style={{ display: "grid" }}><h1>Welcome</h1></main>',
    css: ".unused { color: #111; }",
  }));
  assert.equal(inlineIssues.some((item) => item.code === "UNSTYLED_CLASS_BASED_LAYOUT"), false);

  const cssInJsIssues = validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; createRoot(root).render(<App />);',
    app: 'import styled from "styled-components"; const Shell = styled.main`display: grid;`; export default function App(){ return <><nav className="siteNav"><a href="/">Home</a></nav><Shell className="pageShell"><h1>Welcome</h1></Shell></>; }',
    css: ".unused { color: #111; }",
  }));
  assert.equal(cssInJsIssues.some((item) => item.code === "UNSTYLED_CLASS_BASED_LAYOUT"), false);
});

test("matching React Router destinations pass route completeness checks", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<nav><a href="/contact/">Contact</a></nav><Routes><Route path="/contact" element={<main />} /></Routes>',
    css: "nav { display:flex; }",
  }));

  assert.equal(issues.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("requested pages accept direct imported and local route components with concrete elements", () => {
  const imported = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<Events />} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main><h1>Events</h1></main>}" }],
  });
  assert.deepEqual(requestedPageCompletionIssues(imported, ["Events"]), []);

  const local = requestedPageFiles({
    app: 'function Events(){return <main><h1>Events</h1></main>} export default function App(){return <Routes><Route path="/events" element={<Events />} /></Routes>}',
  });
  assert.deepEqual(requestedPageCompletionIssues(local, ["Events"]), []);
});

test("requested pages accept concrete inline JSX route elements", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" element={<main><h1>Events</h1></main>} /></Routes>}',
  });
  assert.deepEqual(requestedPageCompletionIssues(files, ["Events"]), []);
});

test("requested pages reject a supported static route with no element and identify its declaration", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" /></Routes>}',
  });
  const [issue] = requestedPageCompletionIssues(files, ["Events"]);
  assert.ok(issue);
  assert.equal(issue.path, "frontend/src/App.jsx");
  assert.deepEqual(issue.affectedFiles, ["frontend/src/App.jsx"]);
  assert.deepEqual(issue.routeImplementations, [{
    page: "Events",
    routePath: "/events",
    declarationFile: "frontend/src/App.jsx",
    elementName: null,
    reason: "missing-element",
  }]);
});

test("requested pages reject a supported static route with element null", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" element={null} /></Routes>}',
  });
  const [issue] = requestedPageCompletionIssues(files, ["Events"]);
  assert.ok(issue);
  assert.equal(issue.routeImplementations[0].reason, "null-element");
  assert.match(issue.message, /concrete resolvable route element/i);
});

test("requested pages reject an unresolved direct route component when the route tree is otherwise supported", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" element={<Events />} /></Routes>}',
  });
  const [issue] = requestedPageCompletionIssues(files, ["Events"]);
  assert.ok(issue);
  assert.deepEqual(issue.routeImplementations, [{
    page: "Events",
    routePath: "/events",
    declarationFile: "frontend/src/App.jsx",
    elementName: "Events",
    reason: "unresolved-element",
  }]);
});

test("requested-page element verification keeps dynamic and unsupported route trees inconclusive", () => {
  const mapped = requestedPageFiles({
    app: 'const pages=[{path:"/events",element:<main>Events</main>}]; export default function App(){return <Routes>{pages.map((page)=><Route key={page.path} path={page.path} element={page.element} />)}</Routes>}',
  });
  assert.deepEqual(requestedPageCompletionIssues(mapped, ["Events"]), []);

  const routeObjects = requestedPageFiles({
    app: 'const router=createBrowserRouter([{path:"/events",element:<main>Events</main>}]); export default function App(){return <RouterProvider router={router} />}',
  });
  assert.deepEqual(requestedPageCompletionIssues(routeObjects, ["Events"]), []);
});

test("an unrelated JSX route outside the rendered composition does not satisfy a requested page", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/" element={<main>Home</main>} /></Routes>}',
    extraFiles: [{
      path: "frontend/src/UnusedRoutes.jsx",
      content: 'export default function UnusedRoutes(){return <Routes><Route path="/events" element={<main>Events</main>} /></Routes>}',
    }],
  });
  const [issue] = requestedPageCompletionIssues(files, ["Home", "Events"]);
  assert.ok(issue);
  assert.deepEqual(issue.pages, ["Events"]);
  assert.equal(issue.affectedFiles.includes("frontend/src/UnusedRoutes.jsx"), false);
});

test("requested-page analysis follows only JSX returned through the supported React root", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){const unused=<Routes><Route path="/events" element={<main>Events</main>} /></Routes>; return <Routes><Route path="/" element={<main>Home</main>} /></Routes>}',
  });
  const [issue] = requestedPageCompletionIssues(files, ["Home", "Events"]);
  assert.ok(issue);
  assert.deepEqual(issue.pages, ["Events"]);
});

test("an unrelated render method cannot establish requested-page reachability", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/" element={<main>Home</main>} /></Routes>}',
    extraFiles: [{
      path: "frontend/src/DeadRoutes.jsx",
      content: 'import { Routes, Route } from "react-router-dom"; export default function DeadRoutes(){return <Routes><Route path="/events" element={<main>Events</main>} /></Routes>}',
    }],
  });
  files[0].content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import DeadRoutes from "./DeadRoutes.jsx"; renderer.render(<DeadRoutes />); createRoot(document.getElementById("root")).render(<App />);';
  const [issue] = requestedPageCompletionIssues(files, ["Home", "Events"]);
  assert.ok(issue);
  assert.deepEqual(issue.pages, ["Events"]);
});

test("conditional component route hosts remain inconclusive", () => {
  const files = requestedPageFiles({
    app: 'function EventRoutes(){return <Routes><Route path="/events" element={<main>Events</main>} /></Routes>} export default function App(){return <>{enabled && <EventRoutes />}<Routes><Route path="/" element={<main>Home</main>} /></Routes></>}',
  });
  assert.deepEqual(requestedPageCompletionIssues(files, ["Home", "Events"]), []);
});

test("requested-page fragments require recursively resolvable concrete contents", () => {
  const resolved = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<><Events /></>} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" }],
  });
  assert.deepEqual(requestedPageCompletionIssues(resolved, ["Events"]), []);

  const nullFragment = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" element={<>{null}</>} /></Routes>}',
  });
  assert.ok(requestedPageCompletionIssues(nullFragment, ["Events"])[0]);

  const unresolvedFragment = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" element={<><MissingPage /></>} /></Routes>}',
  });
  const [issue] = requestedPageCompletionIssues(unresolvedFragment, ["Events"]);
  assert.ok(issue);
  assert.equal(issue.routeImplementations[0].reason, "unresolved-element");
});

test("requested-page imports must correspond to supported direct exports", () => {
  const unexportedNamed = requestedPageFiles({
    app: 'import { Events } from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<Events />} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "function Events(){return <main>Events</main>}" }],
  });
  assert.ok(requestedPageCompletionIssues(unexportedNamed, ["Events"])[0]);

  const directDefault = requestedPageFiles({
    app: 'import Events from "./pages/Events.jsx"; export default function App(){return <Routes><Route path="/events" element={<Events />} /></Routes>}',
    extraFiles: [{ path: "frontend/src/pages/Events.jsx", content: "const Events=()=> <main>Events</main>; export default Events;" }],
  });
  assert.deepEqual(requestedPageCompletionIssues(directDefault, ["Events"]), []);

  const barrel = requestedPageFiles({
    app: 'import Events from "./pages/index.jsx"; export default function App(){return <Routes><Route path="/events" element={<Events />} /></Routes>}',
    extraFiles: [
      { path: "frontend/src/pages/index.jsx", content: 'export { default } from "./Events.jsx";' },
      { path: "frontend/src/pages/Events.jsx", content: "export default function Events(){return <main>Events</main>}" },
    ],
  });
  assert.deepEqual(requestedPageCompletionIssues(barrel, ["Events"]), []);
});

test("requested-page analysis uses only the configured canonical entrypoint", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/" element={<main>Home</main>} /></Routes>}',
    extraFiles: [
      { path: "frontend/src/main.tsx", content: 'import { createRoot } from "react-dom/client"; import CompleteApp from "./CompleteApp.jsx"; createRoot(document.getElementById("root")).render(<CompleteApp />);' },
      { path: "frontend/src/CompleteApp.jsx", content: 'import { Routes, Route } from "react-router-dom"; export default function CompleteApp(){return <Routes><Route path="/" element={<main>Home</main>} /><Route path="/events" element={<main>Events</main>} /></Routes>}' },
    ],
  });
  assert.deepEqual(requestedPageCompletionIssues(files, ["Home", "Events"], "frontend/src/main.tsx"), []);
  assert.ok(requestedPageCompletionIssues(files, ["Home", "Events"], "frontend/src/main.jsx")[0]);
});

test("unsupported root and render indirection remains inconclusive", () => {
  const files = requestedPageFiles({
    app: 'export default function App(){return <Routes><Route path="/events" /></Routes>}',
  });
  files[0].content = 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; const root=createRoot(document.getElementById("root")); root.render(<App />);';
  assert.deepEqual(requestedPageCompletionIssues(files, ["Events"]), []);
});

test("supported direct ReactDOM root imports establish requested-page reachability", () => {
  for (const main of [
    'import ReactDOM from "react-dom"; import App from "./App.jsx"; ReactDOM.render(<App />, document.getElementById("root"));',
    'import * as ReactDOMClient from "react-dom/client"; import App from "./App.jsx"; ReactDOMClient.createRoot(document.getElementById("root")).render(<App />);',
  ]) {
    const files = requestedPageFiles({
      app: 'export default function App(){return <Routes><Route path="/events" /></Routes>}',
    });
    files[0].content = main;
    assert.ok(requestedPageCompletionIssues(files, ["Events"])[0]);
  }
});

test("ambiguous routing without declared routes is skipped", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<nav><a href="/contact">Contact</a></nav><main />',
    css: "nav { display:flex; }",
  }));

  assert.equal(issues.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);
});

test("properly labeled and styled forms pass form quality checks", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<form onSubmit={handleSubmit}><label htmlFor="email">Email</label><input id="email" className="field" /><button type="submit" className="submit">Send</button></form>',
    css: ".field { padding: .75rem; border: 1px solid #ccc; } .submit { background: #123456; color: white; padding: .75rem; }",
  }));
  assert.equal(issues.some((issue) => issue.code === "FORM_QUALITY_WARNING"), false);
});

test("form quality warnings identify missing labels, styling, and submit behavior", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<form><input /><textarea /></form>",
    css: "",
  }));
  assert.equal(issues.filter((issue) => issue.code === "FORM_QUALITY_WARNING").length, 5);
  assert.ok(issues.some((issue) => /no identifiable label/.test(issue.message)));
  assert.ok(issues.some((issue) => /no identifiable meaningful styling/.test(issue.message)));
  assert.ok(issues.some((issue) => /no identifiable submit mechanism/.test(issue.message)));
});

test("inline form styles and supported ARIA labeling pass without false positives", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<form onSubmit={submit}><input aria-label="Search" style={{ padding: "1rem" }} /><button type="submit" style={{ background: "black" }}>Go</button></form>',
    css: "",
  }));
  assert.equal(issues.some((issue) => issue.code === "FORM_QUALITY_WARNING"), false);
});

test("empty form submission handlers block while native actions and meaningful handlers remain supported", () => {
  const emptyHandlers = [
    "onSubmit={() => {}}",
    "onSubmit={function () {}}",
    "onSubmit={() => null}",
    "onSubmit={null}",
    "onSubmit",
  ];

  for (const handler of emptyHandlers) {
    const issues = validateFrontendQuality(frontendFiles({
      app: `<form ${handler}><label htmlFor="email">Email</label><input id="email" style={{ padding: "0.75rem" }} /><button type="submit" style={{ padding: "0.75rem" }}>Send</button></form>`,
    }));
    assert.ok(issues.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"
      && issue.path === "frontend/src/App.jsx"
      && /objectively empty onSubmit handler/.test(issue.message)), handler);
  }

  const meaningful = validateFrontendQuality(frontendFiles({
    app: '<form onSubmit={(event) => { event.preventDefault(); console.log("submitted"); }}><label htmlFor="email">Email</label><input id="email" style={{ padding: "0.75rem" }} /><button type="submit" style={{ padding: "0.75rem" }}>Send</button></form>',
  }));
  assert.equal(meaningful.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"), false);

  const nativeAction = validateFrontendQuality(frontendFiles({
    app: '<form action="/submit" method="post" onSubmit={() => {}}><label htmlFor="email">Email</label><input id="email" style={{ padding: "0.75rem" }} /><button type="submit" style={{ padding: "0.75rem" }}>Send</button></form>',
  }));
  assert.equal(nativeAction.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"), false);
});

test("ambiguous custom form controls are skipped while native form checks remain bounded", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<form><CustomDatePicker value={date} /><SubmitControl /></form>",
    css: "",
  }));
  assert.equal(issues.some((issue) => issue.code === "FORM_QUALITY_WARNING"), false);
});

test("responsive flexible layouts and adaptive grids avoid new layout warnings", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<main><div className="cards"><article>One</article><article>Two</article></div></main>',
    css: ".cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(14rem, 1fr)); width:100%; }",
  }), { devices: ["Tablet", "Mobile"] });
  assert.equal(issues.some((issue) => issue.code === "RESPONSIVE_LAYOUT_WARNING"), false);
});

test("rigid major grids and minimum-width containers produce advisory responsive warnings", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<main><div className=\"page-grid\"><article>One</article></div></main>",
    css: ".page-grid { display:grid; grid-template-columns:repeat(3, 1fr); min-width:900px; }",
  }), { devices: ["Mobile"] });
  assert.ok(issues.some((issue) => issue.code === "RESPONSIVE_LAYOUT_WARNING"));
});

test("conflicting repeated declarations and mixed token usage produce visual warnings", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<main><div className=\"card\">Card</div></main>",
    css: ":root { --dp-space: 1rem; } .card { padding:var(--dp-space); font-size:1rem; } .card { padding:2rem; font-size:1.25rem; } .title { font-size:var(--dp-space); }",
  }));
  assert.ok(issues.some((issue) => issue.code === "VISUAL_CONSISTENCY_WARNING"));
});

test("neutral hardcoded values do not conflict with design tokens", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<main><div className=\"card\">Card</div></main>",
    css: ":root { --dp-brand: #e11d48; } .card { color:var(--dp-brand); background:#fff; } .page { color:#111; background:transparent; }",
  }));
  assert.equal(issues.some((issue) => issue.code === "VISUAL_CONSISTENCY_WARNING"), false);
});

test("authoritative shared design system rejects conflicting reachable global tokens without blocking scoped variation", () => {
  const sharedDesignSystem = {
    colors: { primary: "#e11d48", secondary: "#334155", background: "#ffffff", surface: "#f8fafc" },
    typography: "One shared type system",
    spacing: "One shared spacing scale",
    layout: "Shared content widths",
  };
  const conflicting = [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./home.css"; import "./about.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'export default function App(){return <main className="page">Content</main>}' },
    { path: "frontend/src/home.css", content: ":root { --site-primary: #e11d48; } .home { color:var(--site-primary); }" },
    { path: "frontend/src/about.css", content: ":root { --site-primary: #2563eb; } .about { background-color:var(--site-primary); }" },
  ];
  const issues = validateFrontendQuality(conflicting, { sharedDesignSystem });
  const issue = issues.find((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN");

  assert.ok(issue);
  assert.equal(issue.token, "--site-primary");
  assert.deepEqual(issue.tokenCategories, ["color"]);
  assert.deepEqual(issue.affectedFiles, ["frontend/src/home.css", "frontend/src/about.css"]);
  assert.equal(validateFrontendQuality(conflicting).some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);
  assert.equal(validateFrontendQuality(conflicting, { sharedDesignSystem: {} }).some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);

  const sameValue = conflicting.map((file) => ({ ...file }));
  sameValue.find((file) => file.path === "frontend/src/about.css").content = ":root { --site-primary: #E11D48; } .about { background-color:var(--site-primary); }";
  assert.equal(validateFrontendQuality(sameValue, { sharedDesignSystem }).some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);

  const scoped = conflicting.map((file) => ({ ...file }));
  scoped.find((file) => file.path === "frontend/src/home.css").content = ".home { --site-primary:#e11d48; color:var(--site-primary); }";
  scoped.find((file) => file.path === "frontend/src/about.css").content = ".about { --site-primary:#2563eb; color:var(--site-primary); }";
  assert.equal(validateFrontendQuality(scoped, { sharedDesignSystem }).some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);

  const responsive = conflicting.map((file) => ({ ...file }));
  responsive.find((file) => file.path === "frontend/src/about.css").content = "@media (max-width:40rem) { :root { --site-primary:#2563eb; } } .about { color:var(--site-primary); }";
  assert.equal(validateFrontendQuality(responsive, { sharedDesignSystem }).some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);
});

test("authoritative shared design system rejects conflicting direct global typography declarations", () => {
  const sharedDesignSystem = {
    colors: { primary: "#e11d48", secondary: "#334155", background: "#ffffff", surface: "#f8fafc" },
    typography: "One shared type system",
    spacing: "One shared spacing scale",
    layout: "Shared content widths",
  };
  const files = [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./home.css"; import "./about.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'export default function App(){return <main className="page">Content</main>}' },
    { path: "frontend/src/home.css", content: ':root { font-family: "Inter", sans-serif; color: #172033; } .home { color: inherit; }' },
    { path: "frontend/src/about.css", content: ':root { font-family: Georgia, serif; color: #172033; } .about { color: inherit; }' },
  ];

  const issues = validateFrontendQuality(files, { sharedDesignSystem });
  const issue = issues.find((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN");

  assert.ok(issue);
  assert.equal(issue.token, "font-family");
  assert.deepEqual(issue.tokenCategories, ["typography"]);
  assert.deepEqual(issue.affectedFiles, ["frontend/src/home.css", "frontend/src/about.css"]);

  const scoped = files.map((file) => ({ ...file }));
  scoped.find((file) => file.path.endsWith("home.css")).content = ".home { font-family: \"Inter\", sans-serif; }";
  scoped.find((file) => file.path.endsWith("about.css")).content = ".about { font-family: Georgia, serif; }";
  assert.equal(validateFrontendQuality(scoped, { sharedDesignSystem }).some((item) => item.code === "CONFLICTING_GLOBAL_DESIGN_TOKEN"), false);
});

test("grid media-query coverage is matched to the specific grid", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<main><div className=\"gallery\">Gallery</div><div className=\"pricing\">Pricing</div></main>",
    css: ".gallery { display:grid; grid-template-columns:repeat(3, 1fr); } .pricing { display:grid; grid-template-columns:repeat(3, 1fr); } @media (max-width: 40rem) { .gallery { grid-template-columns:1fr; } }",
  }), { devices: ["Mobile"] });
  const warnings = issues.filter((issue) => issue.code === "RESPONSIVE_LAYOUT_WARNING");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].selector, /pricing/);
});

test("ambiguous tag-only grid relationships are skipped", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: "<main><div>Grid</div></main>",
    css: "main { display:grid; grid-template-columns:repeat(3, 1fr); } @media (max-width: 40rem) { main { grid-template-columns:1fr; } }",
  }), { devices: ["Mobile"] });
  assert.equal(issues.some((issue) => issue.code === "RESPONSIVE_LAYOUT_WARNING"), false);
});

test("missing internal destinations produce an advisory route diagnostic", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<nav><a href="/about">About</a><a href="/contact">Contact</a></nav><Routes><Route path="/" element={<main />} /><Route path="/about" element={<main />} /></Routes>',
    css: "nav { display:flex; }",
  }));
  const issue = issues.find((item) => item.code === "MISSING_INTERNAL_ROUTE");

  assert.ok(issue);
  assert.equal(issue.destination, "/contact");
  assert.equal(issue.path, "frontend/src/App.jsx");
  assert.equal(issue.routeCompleteness, "complete");
});

test("required route analysis failures are inconclusive and blocking while optional analysis remains advisory-free", () => {
  const files = frontendFiles({
    app: '<Routes><Route path="/" element={<main><h1>Home</h1></main>} /></Routes>',
    css: "nav { display:flex; }",
  });
  const analyzer = () => { throw new Error("simulated route analyzer failure"); };
  const requiredIssues = validateFrontendQuality(files, {
    frontendEntrypoint: "frontend/src/main.jsx",
    requestedPages: ["Home"],
    requireRequestedPageEvidence: true,
    routeCompletenessAnalyzer: analyzer,
  });
  const requiredIssue = requiredIssues.find((issue) => issue.code === "ROUTE_COMPLETENESS_ANALYSIS_INCONCLUSIVE");
  assert.ok(requiredIssue);
  assert.equal(requiredIssue.status, "inconclusive");
  assert.deepEqual(requiredIssue.affectedFiles, ["frontend/src/main.jsx", "frontend/src/App.jsx"]);

  const optionalIssues = validateFrontendQuality(files, {
    frontendEntrypoint: "frontend/src/main.jsx",
    routeCompletenessAnalyzer: analyzer,
  });
  assert.equal(optionalIssues.some((issue) => issue.code === "ROUTE_COMPLETENESS_ANALYSIS_INCONCLUSIVE"), false);
});

test("wildcards, dynamic routes, and non-navigation links are handled conservatively", () => {
  const dynamic = validateFrontendQuality(frontendFiles({
    app: '<nav><a href="/team/42">Team</a><a href="https://example.com">External</a><a href="mailto:test@example.com">Email</a><a href="tel:+123">Call</a><a href="#contact">Section</a></nav><Routes><Route path="/team/:id" element={<main />} /></Routes>',
    css: "nav { display:flex; }",
  }));
  assert.equal(dynamic.some((issue) => issue.code === "MISSING_INTERNAL_ROUTE"), false);

  const wildcardOnly = validateFrontendQuality(frontendFiles({
    app: '<nav><a href="/contact">Contact</a></nav><Routes><Route path="*" element={<main />} /></Routes>',
    css: "nav { display:flex; }",
  }));
  const wildcardIssue = wildcardOnly.find((issue) => issue.code === "MISSING_INTERNAL_ROUTE");
  assert.ok(wildcardIssue);
  assert.equal(wildcardIssue.routeCompleteness, "inconclusive");
});

test("missing local CSS imports are reported while existing local CSS imports resolve", () => {
  const unresolved = validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; import "./missing.css"; createRoot(root).render(<App />);',
    app: "<main><h1>Welcome</h1></main>",
    css: ".page { color:#222; }",
  }));
  assert.ok(unresolved.some((issue) => issue.code === "UNRESOLVED_LOCAL_IMPORT" && /missing\.css/.test(issue.message)));

  const resolved = validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; import "./base.css"; createRoot(root).render(<App />);',
    app: "<main><h1>Welcome</h1></main>",
    css: ".page { color:#222; }",
  }));
  assert.deepEqual(resolved, []);
});

test("main.jsx resolves an exact index.css import and case mismatches are reported for Linux builds", () => {
  const files = [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./index.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: "export default function App(){return <main />; }" },
    { path: "frontend/src/index.css", content: "body { margin:0; }" },
  ];
  assert.deepEqual(validateFrontendQuality(files), []);
  files[2].path = "frontend/src/Index.css";
  assert.ok(validateFrontendQuality(files).some((issue) => issue.code === "IMPORT_CASE_MISMATCH" && issue.actualPath.endsWith("Index.css")));
});

test("relative imports from nested generated components resolve against the importing file", () => {
  const files = [
    { path: "frontend/src/main.jsx", content: 'import App from "./pages/App.jsx"; import "./index.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/pages/App.jsx", content: 'import "../../styles/theme.css"; export default function App(){return <main />;}' },
    { path: "frontend/src/index.css", content: "body { margin:0; }" },
    { path: "frontend/styles/theme.css", content: "main { max-width:72rem; margin:auto; }" },
  ];
  assert.deepEqual(validateFrontendQuality(files), []);
});

test("missing imported stylesheets get a non-empty safe style file without replacing existing CSS", () => {
  const files = [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./index.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: "export default function App(){return <main />; }" },
    { path: "frontend/src/theme.css", content: "body { color:#121212; }" },
  ];
  const result = repairMissingStylesheets(files);
  assert.deepEqual(result.added, ["frontend/src/index.css"]);
  assert.match(result.files.at(-1).content, /@import ["']\.\/theme\.css["']/);
  assert.equal(result.files.find((file) => file.path.endsWith("theme.css")).content, files[2].content);
  assert.deepEqual(validateFrontendQuality(result.files), []);
  const existingIndex = { path: "frontend/src/index.css", language: "css", content: "body { background:#fafafa; }" };
  const alreadyPresent = [...files, existingIndex];
  assert.deepEqual(repairMissingStylesheets(alreadyPresent).added, []);
  assert.equal(alreadyPresent.find((file) => file.path.endsWith("index.css")).content, existingIndex.content);
});

test("missing imported stylesheet with no style convention gets authored baseline CSS; missing JS remains an error", () => {
  const files = [
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./index.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'import "./missing.js"; export default function App(){return <main />; }' },
  ];
  const result = repairMissingStylesheets(files, [{ palette: ["#123456", "#fafafa"] }]);
  const css = result.files.find((file) => file.path.endsWith("index.css"));
  assert.ok(css.content.length > 50);
  assert.match(css.content, /--dp-ink: #123456/);
  assert.ok(validateFrontendQuality(result.files).some((issue) => issue.code === "UNRESOLVED_LOCAL_IMPORT" && issue.specifier === "./missing.js"));
});

test("unresolved module diagnostics expose classification, candidates, and an explicit module path when safe", () => {
  const issues = validateFrontendQuality([
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: 'import Missing from "./Missing.jsx"; export default function App(){return <Missing />;}' },
  ]);
  const issue = issues.find((item) => item.code === "UNRESOLVED_LOCAL_IMPORT");
  assert.equal(issue.failure, "missing-local-file");
  assert.equal(issue.expectedPath, "frontend/src/Missing.jsx");
  assert.ok(issue.candidates.includes("frontend/src/Missing.jsx"));
});

test("responsive navigation findings identify the component, stylesheet, selector, and viewport", () => {
  const issues = validateFrontendQuality([
    { path: "frontend/src/main.jsx", content: 'import App from "./App.jsx"; import "./style.css"; createRoot(root).render(<App />);' },
    { path: "frontend/src/App.jsx", content: '<nav className="site-nav"><a>Home</a><a>About</a></nav>' },
    { path: "frontend/src/style.css", content: ".site-nav { display:flex; white-space:nowrap; }" },
  ], { devices: ["Mobile"] });
  const issue = issues.find((item) => item.code === "RESPONSIVE_NAVIGATION_OVERFLOW");
  assert.equal(issue.componentPath, "frontend/src/App.jsx");
  assert.equal(issue.stylesheetPath, "frontend/src/style.css");
  assert.match(issue.selector, /site-nav/);
  assert.deepEqual(issue.viewport, ["Mobile (390px)"]);
});

test("a media-query navigation strategy is accepted by the static validator", () => {
  const files = frontendFiles({
    app: '<nav className="site-nav"><a>Home</a><a>About</a></nav>',
    css: ".site-nav { display:flex; } @media (max-width: 40rem) { .site-nav { flex-direction:column; } }",
  });
  assert.equal(validateFrontendQuality(files, { devices: ["Mobile"] }).some((issue) => issue.code === "RESPONSIVE_NAVIGATION_OVERFLOW"), false);
});

test("uncompiled utility classes are reported unless authored rules exist", () => {
  const app = '<nav className="flex flex-between items-center gap-4"><a>Home</a></nav>';
  const unsupported = validateFrontendQuality(frontendFiles({ app, css: ".siteNav { display:flex; }" }));
  assert.ok(unsupported.some((issue) => issue.code === "UNCOMPILED_UTILITY_CLASSES"));

  const supported = validateFrontendQuality(frontendFiles({ app, css: ".flex { display:flex; } .flex-between { justify-content:space-between; } .items-center { align-items:center; } .gap-4 { gap:1rem; }" }));
  assert.deepEqual(supported, []);
});

test("Tailwind directives are rejected because preview does not run its CSS compiler", () => {
  const issues = validateFrontendQuality(frontendFiles({ css: '@import "tailwindcss";' }));
  assert.ok(issues.some((issue) => issue.code === "UNSUPPORTED_TAILWIND_PIPELINE"));
});

test("inline styled navigation and pages without navigation remain valid alternatives", () => {
  assert.deepEqual(validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; createRoot(root).render(<App />);',
    app: '<nav style={{ display: "flex" }}><a>Home</a></nav>',
    css: "",
  })).map((issue) => issue.code), []);

  assert.deepEqual(validateFrontendQuality(frontendFiles({
    main: 'import App from "./App.jsx"; createRoot(root).render(<App />);',
    app: "<main><h1>Dashboard</h1></main>",
    css: "",
  })), []);
});

test("responsive image validation recognizes descendant selectors, image classes, and inline sizing", () => {
  const descendant = frontendFiles({
    app: '<main><div className="content"><img src="hero.jpg" /></div></main>',
    css: '.content img { max-width: 100%; height: auto; }',
  });
  const classRule = frontendFiles({
    app: '<main><img className="profile" src="hero.jpg" /></main>',
    css: '.profile { max-width: 100%; height: auto; }',
  });
  const inline = frontendFiles({
    app: '<main><img style={{ maxWidth: "100%", height: "auto" }} src="hero.jpg" /></main>',
    css: "",
  });
  assert.deepEqual(validateFrontendQuality(descendant, { devices: ["Mobile"] }).filter((issue) => issue.code === "RESPONSIVE_IMAGE_OVERFLOW"), []);
  assert.deepEqual(validateFrontendQuality(classRule, { devices: ["Mobile"] }).filter((issue) => issue.code === "RESPONSIVE_IMAGE_OVERFLOW"), []);
  assert.deepEqual(validateFrontendQuality(inline, { devices: ["Mobile"] }).filter((issue) => issue.code === "RESPONSIVE_IMAGE_OVERFLOW"), []);
});

test("image implementation warnings require explicit alternative text but skip ambiguous spread props", () => {
  const missingAlt = validateFrontendQuality(frontendFiles({
    app: '<main><img className="hero-media" src="https://example.com/hero.jpg" /></main>',
    css: ".hero-media { display:block; max-width:100%; height:auto; aspect-ratio:16/9; object-fit:cover; }",
  }));
  assert.ok(missingAlt.some((issue) => issue.code === "IMAGE_IMPLEMENTATION_WARNING"
    && issue.path === "frontend/src/App.jsx"));

  const explicitAlt = validateFrontendQuality(frontendFiles({
    app: '<main><img className="hero-media" src="https://example.com/hero.jpg" alt="Editor at work in a studio" /></main>',
    css: ".hero-media { display:block; max-width:100%; height:auto; }",
  }));
  assert.equal(explicitAlt.some((issue) => issue.code === "IMAGE_IMPLEMENTATION_WARNING"), false);

  const spreadProps = validateFrontendQuality(frontendFiles({
    app: '<main><img {...trustedImageProps} /></main>',
    css: "img { display:block; max-width:100%; height:auto; }",
  }));
  assert.equal(spreadProps.some((issue) => issue.code === "IMAGE_IMPLEMENTATION_WARNING"), false);
});

test("external image attribution warnings distinguish sourced assets from user uploads", () => {
  const externalAsset = {
    assetId: "unsplash-photo-123",
    source: "unsplash",
    trustedReference: "https://images.unsplash.com/photo-123?ixid=abc",
    sourcePageUrl: "https://unsplash.com/photos/photo-123?utm_source=devpilot_ai&utm_medium=referral",
    photographerName: "A Photographer",
    attributionUrl: "https://unsplash.com/@photographer?utm_source=devpilot_ai&utm_medium=referral",
    attributionText: "Photo by A Photographer on Unsplash",
  };
  const withoutCredit = validateFrontendQuality(frontendFiles({
    app: `<main><img src="${externalAsset.trustedReference}" alt="Creative studio" /></main>`,
    css: "img { max-width:100%; height:auto; }",
  }), { assetManifest: [externalAsset] });
  assert.ok(withoutCredit.some((issue) => issue.code === "EXTERNAL_IMAGE_ATTRIBUTION_WARNING"));

  const withCredit = validateFrontendQuality(frontendFiles({
    app: `<figure><img src="${externalAsset.trustedReference}" alt="Creative studio" /><figcaption><a href="${externalAsset.sourcePageUrl}">${externalAsset.attributionText}</a></figcaption></figure>`,
    css: "img { max-width:100%; height:auto; }",
  }), { assetManifest: [externalAsset] });
  assert.equal(withCredit.some((issue) => issue.code === "EXTERNAL_IMAGE_ATTRIBUTION_WARNING"), false);

  const userUpload = validateFrontendQuality(frontendFiles({
    app: '<main><img src="https://res.cloudinary.com/demo/photo.jpg" alt="Uploaded work" /></main>',
    css: "img { max-width:100%; height:auto; }",
  }), { assetManifest: [{ ...externalAsset, assetId: "upload-123", source: "cloudinary", trustedReference: "https://res.cloudinary.com/demo/photo.jpg" }] });
  assert.equal(userUpload.some((issue) => issue.code === "EXTERNAL_IMAGE_ATTRIBUTION_WARNING"), false);
});

test("functional interaction warnings identify inert navigation, buttons, and motion without false positives for supported patterns", () => {
  const incomplete = validateFrontendQuality(frontendFiles({
    app: '<nav><a>Home</a><a href="#">About</a></nav><main><button>Save</button><button /></main>',
    css: ".hero { animation: fade-in 600ms ease; }",
  }));
  assert.ok(incomplete.some((issue) => issue.code === "INTERACTION_FUNCTIONALITY_WARNING"));
  assert.ok(incomplete.some((issue) => issue.code === "ACCESSIBLE_CONTROL_WARNING"));
  assert.ok(incomplete.some((issue) => issue.code === "MOTION_ACCESSIBILITY_WARNING"));

  const complete = validateFrontendQuality(frontendFiles({
    app: '<nav><a href="/">Home</a><a href="#about">About</a></nav><main><button type="button" onClick={handleSave}>Save</button><button aria-label="Open menu" onClick={toggleMenu} /></main>',
    css: ".hero { transition: opacity 500ms ease; } @media (prefers-reduced-motion: reduce) { .hero { transition: none; } }",
  }));
  assert.equal(complete.some((issue) => ["INTERACTION_FUNCTIONALITY_WARNING", "ACCESSIBLE_CONTROL_WARNING", "MOTION_ACCESSIBILITY_WARNING"].includes(issue.code)), false);
});

test("duplicate responsive navigation trees and browser-default list bullets are advisory", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<><nav className="desktop-nav"><ul><li><a href="/">Home</a></li></ul></nav><nav className="mobile-nav"><ul><li><a href="/">Home</a></li></ul></nav></>',
    css: ".desktop-nav { display:flex; } .mobile-nav { display:none; } @media (max-width:40rem) { .desktop-nav { display:none; } .mobile-nav { display:flex; } }",
  }));
  const warnings = issues.filter((issue) => issue.code === "NAVIGATION_COMPOSITION_WARNING");
  assert.ok(warnings.some((issue) => /Separate desktop and mobile navigation trees/.test(issue.message)));
  assert.ok(warnings.some((issue) => /browser-default bullets/.test(issue.message)));
});

test("one responsive navigation tree with a scoped list reset avoids composition warnings", () => {
  const issues = validateFrontendQuality(frontendFiles({
    app: '<nav className="site-nav"><button aria-expanded={open}>Menu</button><ul><li><a href="/">Home</a></li></ul></nav>',
    css: ".site-nav { display:flex; } .site-nav ul { list-style:none; margin:0; padding:0; } @media (max-width:40rem) { .site-nav { flex-wrap:wrap; } }",
  }));
  assert.equal(issues.some((issue) => issue.code === "NAVIGATION_COMPOSITION_WARNING"), false);
});

test("structural component class coverage identifies mismatches without guessing CSS-in-JS", () => {
  const mismatch = validateFrontendQuality(frontendFiles({
    app: '<main><section className="portfolio-gallery"><article className="project-card">Work</article></section></main>',
    css: ".unrelated { display:grid; }",
  }));
  const warning = mismatch.find((issue) => issue.code === "COMPONENT_STYLE_COVERAGE_WARNING");
  assert.deepEqual(warning.affectedClasses, ["portfolio-gallery", "project-card"]);

  const matched = validateFrontendQuality(frontendFiles({
    app: '<main><section className="portfolio-gallery"><article className="project-card">Work</article></section></main>',
    css: ".portfolio-gallery { display:grid; } .project-card { padding:1rem; }",
  }));
  assert.equal(matched.some((issue) => issue.code === "COMPONENT_STYLE_COVERAGE_WARNING"), false);

  const cssInJs = validateFrontendQuality(frontendFiles({
    app: 'import styled from "styled-components"; const Gallery = styled.section`display:grid;`; export default function App(){ return <Gallery className="portfolio-gallery" />; }',
    css: ".unrelated { color:black; }",
  }));
  assert.equal(cssInJs.some((issue) => issue.code === "COMPONENT_STYLE_COVERAGE_WARNING"), false);
});

test("responsive safeguards classify fixed widths, navigation, images, and decorative offsets", () => {
  const files = frontendFiles({
    app: '<nav className="nav-list"><a href="/">Home</a><a href="/about">About</a></nav><main><img className="hero-image" src="hero.jpg" /></main>',
    css: '.nav-list { display:flex; gap:1rem; } .hero-image-wrapper { max-width: 400px; overflow: visible; } .hero-image-bg { left: 20px; }',
  });
  const codes = validateFrontendQuality(files, { devices: ["Desktop", "Tablet", "Mobile"] }).map((issue) => issue.code);
  assert.ok(codes.includes("RESPONSIVE_NAVIGATION_OVERFLOW"));
  assert.ok(codes.includes("RESPONSIVE_IMAGE_OVERFLOW"));
  assert.ok(codes.includes("RESPONSIVE_OFFSCREEN_CONTENT"));
});

test("responsive safeguards handle selected devices exactly and ignore missing selections", () => {
  const files = frontendFiles({
    app: '<main><div className="content">Content</div></main>',
    css: '.content { width: 500px; }',
  });
  assert.ok(validateFrontendQuality(files, { devices: ["Mobile"] }).some((issue) => issue.code === "RESPONSIVE_HORIZONTAL_OVERFLOW"));
  assert.deepEqual(validateFrontendQuality(files, { devices: [] }), []);
  assert.deepEqual(validateFrontendQuality(files), []);
});

test("named React wrappers expose direct page routes without counting a wildcard as a destination", () => {
  const { collectFrontendRequestFacts, findRequestedPageCompletionIssues } = require("../src/generation/validators/frontendQualityValidator");
  const entry = "frontend/src/main.jsx";
  const files = frontendFiles({
    main: 'import { StrictMode as Strict } from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(root).render(<Strict><App /></Strict>);',
    appImports: 'import { Routes, Route } from "react-router-dom"; import Home from "./Home.jsx"; import Events from "./Events.jsx";',
    app: 'export default function App(){return <Routes><Route path="/" element={<Home/>}/><Route path="/events" element={<Events/>}/><Route path="*" element={<p>Missing</p>}/></Routes>}',
  });
  files.push({ path: "frontend/src/Home.jsx", content: "export default function Home(){return <main>Home</main>}" });
  files.push({ path: "frontend/src/Events.jsx", content: "export default function Events(){return <main>Events</main>}" });
  const check = (pages) => findRequestedPageCompletionIssues(files, pages, entry, { requirePageEvidence: true });
  assert.deepEqual(check(["Home", "Events"]), []);
  assert.equal(check(["Home", "Events", "About"])[0].code, "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");
  assert.equal(collectFrontendRequestFacts(files, entry).complete, true);
  for (const content of ['fetch("/api/events")', 'import client from "axios"', 'import "./missing.js"', 'const broken = ;']) {
    const extra = { path: "frontend/src/client.js", content };
    assert.equal(collectFrontendRequestFacts([...files, extra], entry).complete, false, content);
  }
  files[1].content = files[1].content.replace("<Events/>", "<Home/>");
  assert.equal(check(["Home", "Events"])[0].code, "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");
});

test("context forwarding and shared API calls require concrete render and transport evidence", () => {
  const { collectFrontendRequestFacts, findRequestedPageCompletionIssues } = require("../src/generation/validators/frontendQualityValidator");
  const entry = "frontend/src/main.jsx";
  const files = frontendFiles({
    main: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(root).render(<App />);',
    appImports: 'import { Routes, Route } from "react-router-dom"; import Home from "./Home.jsx"; import Events from "./Events.jsx"; import Store from "./Store.jsx";',
    app: 'export default function App(){return <Store><Routes><Route path="/" element={<Home/>}/><Route path="/events" element={<Events/>}/></Routes></Store>}',
  });
  const provider = 'import {createContext} from "react"; const C = createContext(null); export default function Store({children}) { return <C.Provider value={1}>{children}</C.Provider> }';
  const client = 'export function load(q){return fetch(`/api/items?q=${q}`)} export function save(body){return fetch("/api/orders",{method:"POST",body})}';
  files.push({ path: "frontend/src/Home.jsx", content: 'import {Link} from "react-router-dom"; import {load} from "./client.js"; export default function Home(){return <main>Home<Link to="/events">Events</Link></main>}' },
    { path: "frontend/src/Events.jsx", content: "export default function Events(){return <main>Events</main>}" },
    { path: "frontend/src/Store.jsx", content: provider },
    { path: "frontend/src/client.js", content: client });
  const pages = () => findRequestedPageCompletionIssues(files, ["Home", "Events"], entry, { requirePageEvidence: true });
  const facts = () => collectFrontendRequestFacts(files, entry);
  assert.deepEqual(pages(), []);
  assert.equal(facts().complete, true);
  assert.deepEqual(facts().requests.map(({ method, path }) => [method, path]), [["GET", "/api/items"], ["POST", "/api/orders"]]);
  for (const extra of ["fetch(url)", "window.fetch('/api/x')", "fetch('/api/x',{method:verb})", "const alias = fetch", "client.post('/api/extra')", "function shadow(fetch){return fetch('/api/extra')}", "fetch(`/api/${id}`)", "import x from 'axios'"]) {
    files.at(-1).content = client + "; " + extra;
    assert.equal(facts().complete, false, extra);
  }
  files.at(-1).content = client;
  for (const bad of [provider.replace("{children}</", "{false && children}</"), provider.replace("createContext(null)", "unknown()"), provider.replace("return <C.", "const C = fake; return <C.")]) {
    files.at(-2).content = bad;
    assert.equal(pages()[0].code, "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");
  }
});

test("fragment shells preserve distinct page imports through query-driven views and static containers", () => {
  const { findRequestedPageCompletionIssues } = require("../src/generation/validators/frontendQualityValidator");
  const files = frontendFiles({
    main: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(root).render(<App />);',
    appImports: 'import { Routes, Route } from "react-router-dom"; import Home from "./Home.jsx"; import About from "./About.jsx"; import Shell from "./Shell.jsx";',
    app: 'export default function App(){return <Shell><main><Routes><Route path="/" element={<div className="page"><Home/></div>}/><Route path="/about" element={<About/>}/><Route path="*" element={<p>Missing</p>}/></Routes></main></Shell>}',
  });
  const home = 'import {useSearchParams} from "react-router-dom"; export default function Home(){ const [p]=useSearchParams(); if(p.get("view") || p.has("q")) return <aside>Shop</aside>; return <main>Home</main> }';
  const shell = 'export default function Shell({children}){return <><header>Store</header>{children}</>}';
  files.push({ path: "frontend/src/About.jsx", content: "export default function About(){return <main>About</main>}" },
    { path: "frontend/src/Home.jsx", content: home }, { path: "frontend/src/Shell.jsx", content: shell });
  const issues = () => findRequestedPageCompletionIssues(files, ["Home", "About"], "frontend/src/main.jsx", { requirePageEvidence: true });
  assert.deepEqual(issues(), []);
  files.at(-1).content = shell.replace("{children}</", "{false && children}</");
  assert.equal(issues()[0].code, "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");
  files.at(-1).content = shell;
  files.at(-2).content = home.replace('p.get("view")', "true");
  assert.equal(issues()[0].code, "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE");
});

test("native shells and fully assigned query views prove pages without treating prose as require calls", () => {
  const { collectFrontendRequestFacts, findRequestedPageCompletionIssues } = require("../src/generation/validators/frontendQualityValidator");
  const files = frontendFiles({
    main: 'import {createRoot} from "react-dom/client";import App from "./App.jsx";createRoot(root).render(<App/>);',
    appImports: 'import {Routes, Route} from "react-router-dom";import Home from "./Home.jsx"; import Shell from "./Shell.jsx"; import About from "./About.jsx";',
    app: 'export default function App(){return <Shell><Routes><Route path="/" element={<Home/>}/><Route path="/about" element={<About/>}/><Route path="*" element={<p>Missing</p>}/></Routes></Shell>}',
  });
  const home = 'import {load} from "./api.js"; function Shop(){return <p>Shop</p>} export default function Home(){let content; if(shop) content=<Shop/>; else content=<h1>Home</h1>; return <div>{content}</div>}';
  const shell = 'import {Link} from "react-router-dom"; import {Heart} from "lucide-react"; export default function Shell({children}){return <div><Link to="/"><Heart/>Home</Link><main>{children}</main></div>}';
  files.push({ path: "frontend/src/About.jsx", content: "export default function About(){return <main>About</main>}" },
    { path: "frontend/src/Home.jsx", content: home }, { path: "frontend/src/Shell.jsx", content: shell },
    { path: "frontend/src/api.js", content: 'export const message = "Orders require a connection";export function load(){return fetch("/api/items")}' });
  const pages = () => findRequestedPageCompletionIssues(files, ["Home", "About"], "frontend/src/main.jsx", { requirePageEvidence: true });
  const facts = () => collectFrontendRequestFacts(files, "frontend/src/main.jsx");
  assert.deepEqual(pages(), []);
  assert.equal(facts().complete, true);
  assert.equal(facts().requests[0].path, "/api/items");
  const api = files.at(-1);
  const original = api.content;
  api.content = 'function opts(o){return {signal:o.signal}} export function load(o){return fetch("/api/items",{method:"GET", ...opts(o)})}';
  assert.equal(facts().complete, true);
  for (const mutation of ['method:"DELETE"', '...o', 'signal:o.signal,method:o.method']) {
    const safe = api.content;
    api.content = safe.replace("signal:o.signal", mutation);
    assert.equal(facts().complete, false);
    api.content = safe;
  }
  api.content = original + ';require("unresolved")';
  assert.equal(facts().complete, false);
  files.at(-2).content = shell.replace("<main>", "<main hidden>");
  assert.ok(pages().length);
  files.at(-2).content = shell;
  files.at(-3).content = home.replace("else content=<h1>Home</h1>;", "");
  assert.ok(pages().length);
});
