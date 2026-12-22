const test = require("node:test");
const assert = require("node:assert/strict");

const {
  aggregateBackendImplementationContracts,
  buildProviderImplementationContractSchema,
  collectBackendRouteFacts,
  evaluateBackendCapabilityEvidence,
  normalizeBackendImplementationContract,
  verifyBackendImplementationContract,
} = require("../src/generation/contracts/backendImplementationContract");
const { buildGenerationPlan, generationPlanRequiresBackend } = require("../src/generation/planning/generationPlan");

test("a guarded MongoDB environment variable proves the planned persistence capability", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a portfolio with MongoDB data persistence." },
    requirements: { projectType: "Portfolio", targetAudience: "Design clients", pages: ["Home"], features: [], devices: ["Desktop", "Mobile"] },
    showcaseMode: true,
  });
  assert.equal(generationPlanRequiresBackend(generationPlan), true);
  const files = [{ path: "backend/src/server.js", content: 'const mongoose = require("mongoose"); if (!process.env.MONGO_URI) throw new Error("MONGO_URI required"); mongoose.connect(process.env.MONGO_URI);' }];
  const passed = evaluateBackendCapabilityEvidence({ generationPlan, files, backendEntrypoint: "backend/src/server.js" });
  assert.equal(passed.valid, true);
  const unguarded = evaluateBackendCapabilityEvidence({ generationPlan, files: [{ ...files[0], content: 'const mongoose = require("mongoose"); mongoose.connect(process.env.MONGO_URI);' }], backendEntrypoint: "backend/src/server.js" });
  assert.equal(unguarded.valid, false);
  const guardOnly = evaluateBackendCapabilityEvidence({ generationPlan, files: [{ ...files[0], content: 'if (!process.env.MONGO_URI) throw new Error("MONGO_URI required");' }], backendEntrypoint: "backend/src/server.js" });
  assert.equal(guardOnly.valid, false);
});

function emptyContract(overrides = {}) {
  return {
    version: 1,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
    ...overrides,
  };
}

function publicEndpoint(overrides = {}) {
  return {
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
    ...overrides,
  };
}

test("collects direct Express application routes from the canonical backend entrypoint", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "import express from 'express'; const app = express(); app.get('/api/health', handler); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, true);
  assert.equal(result.absenceComplete, true);
  assert.deepEqual(result.ambiguities, []);
  assert.deepEqual(result.absenceDiagnostics, []);
  assert.deepEqual(result.routes, [{
    method: "GET",
    path: "/api/health",
    routeFile: "backend/src/server.js",
    mountFiles: [],
    status: "implemented",
  }]);
});

test("collects direct Express Router routes only through a proven local mount", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "import express from 'express'; const app = express(); const router = express.Router(); router.post('/bookings', handler); app.use('/api', router); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, true);
  assert.equal(result.absenceComplete, true);
  assert.deepEqual(result.routes, [{
    method: "POST",
    path: "/api/bookings",
    routeFile: "backend/src/server.js",
    mountFiles: ["backend/src/server.js"],
    status: "implemented",
  }]);
});

test("composes direct ESM router imports with literal mount prefixes", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "import { app } from './app.js'; app.listen(3000);",
      },
      {
        path: "backend/src/app.js",
        content: "import express from 'express'; import { bookingRouter } from './routes/bookings.js'; export const app = express(); app.use('/api', bookingRouter);",
      },
      {
        path: "backend/src/routes/bookings.js",
        content: "import express from 'express'; export const bookingRouter = express.Router(); bookingRouter.post('/bookings', createBooking);",
      },
    ],
  });

  assert.equal(result.complete, true);
  assert.equal(result.absenceComplete, true);
  assert.deepEqual(result.routes, [{
    method: "POST",
    path: "/api/bookings",
    routeFile: "backend/src/routes/bookings.js",
    mountFiles: ["backend/src/app.js"],
    status: "implemented",
  }]);
});

test("composes direct CommonJS router imports with literal mount prefixes", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "const app = require('./app'); app.listen(3000);",
      },
      {
        path: "backend/src/app.js",
        content: "const express = require('express'); const bookingRouter = require('./routes/bookings'); const app = express(); app.use('/api', bookingRouter); module.exports = app;",
      },
      {
        path: "backend/src/routes/bookings.js",
        content: "const express = require('express'); const router = express.Router(); router.patch('/bookings/:id', updateBooking); module.exports = router;",
      },
    ],
  });

  assert.equal(result.complete, true);
  assert.equal(result.absenceComplete, true);
  assert.deepEqual(result.routes, [{
    method: "PATCH",
    path: "/api/bookings/:id",
    routeFile: "backend/src/routes/bookings.js",
    mountFiles: ["backend/src/app.js"],
    status: "implemented",
  }]);
});

test("preserves the complete mount-chain provenance for nested routers", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      { path: "backend/src/server.js", content: "const app = require('./app'); app.listen(3000);" },
      { path: "backend/src/app.js", content: "const express = require('express'); const api = require('./routes/api'); const app = express(); app.use('/api', api); module.exports = app;" },
      { path: "backend/src/routes/api.js", content: "const express = require('express'); const bookings = require('./bookings'); const router = express.Router(); router.use('/bookings', bookings); module.exports = router;" },
      { path: "backend/src/routes/bookings.js", content: "const express = require('express'); const router = express.Router(); router.delete('/:id', removeBooking); module.exports = router;" },
    ],
  });

  assert.equal(result.complete, true);
  assert.deepEqual(result.routes, [{
    method: "DELETE",
    path: "/api/bookings/:id",
    routeFile: "backend/src/routes/bookings.js",
    mountFiles: ["backend/src/app.js", "backend/src/routes/api.js"],
    status: "implemented",
  }]);
});

test("bounds cyclic router mounts while preserving independently proven routes", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); const first = express.Router(); const second = express.Router(); app.get('/api/known', handler); first.get('/first', handler); first.use('/second', second); second.use('/first', first); app.use('/cycle', first); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, false);
  assert.equal(result.absenceComplete, false);
  assert.deepEqual(result.routes.map((route) => `${route.method} ${route.path}`), [
    "GET /api/known",
    "GET /cycle/first",
  ]);
  assert.ok(result.ambiguities.some((item) => item.reason === "router_mount_cycle"));
});

test("keeps proven routes but makes value-bearing CommonJS imports absence-unsafe", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "const express = require('express'); const app = express(); module.exports = app; const registration = require('./register'); app.get('/api/known', handler); app.listen(3000);",
      },
      {
        path: "backend/src/register.js",
        content: "const app = require('./server'); app.post('/api/hidden', handler); module.exports = true;",
      },
    ],
  });

  assert.equal(result.complete, true);
  assert.equal(result.absenceComplete, false);
  assert.deepEqual(result.routes.map((route) => `${route.method} ${route.path}`), ["GET /api/known"]);
  assert.ok(result.absenceDiagnostics.some((item) => item.filePath === "backend/src/server.js"
    && item.specifier === "./register"
    && item.binding === "registration"
    && item.reason === "unverified_executable_local_import"));
});

test("marks value-bearing and side-effect local ESM imports absence-unsafe", () => {
  const valueBearing = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "import express from 'express'; import registration from './register.js'; const app = express(); app.get('/api/known', handler); app.listen(3000);",
      },
      { path: "backend/src/register.js", content: "globalThis.app?.post('/api/hidden', handler); export default true;" },
    ],
  });
  assert.equal(valueBearing.complete, true);
  assert.equal(valueBearing.absenceComplete, false);
  assert.ok(valueBearing.absenceDiagnostics.some((item) => item.filePath === "backend/src/server.js"
    && item.specifier === "./register.js"
    && item.binding === "registration"
    && item.reason === "unverified_executable_local_import"));

  const sideEffect = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "import express from 'express'; import './register.js'; const app = express(); app.get('/api/known', handler); app.listen(3000);",
      },
      { path: "backend/src/register.js", content: "globalThis.app?.post('/api/hidden', handler);" },
    ],
  });
  assert.equal(sideEffect.complete, false);
  assert.equal(sideEffect.absenceComplete, false);
  assert.ok(sideEffect.absenceDiagnostics.some((item) => item.filePath === "backend/src/server.js"
    && item.specifier === "./register.js"
    && item.reason === "unsupported_side_effect_import"));
});

test("does not make external package imports absence-unsafe", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "import express from 'express'; import cors from 'cors'; const app = express(); app.get('/api/known', handler); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, true);
  assert.equal(result.absenceComplete, true);
  assert.deepEqual(result.absenceDiagnostics, []);
  assert.deepEqual(result.routes.map((route) => `${route.method} ${route.path}`), ["GET /api/known"]);
});

test("does not include an unmounted router file", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      { path: "backend/src/server.js", content: "const express = require('express'); const app = express(); app.get('/api/health', handler); app.listen(3000);" },
      { path: "backend/src/routes/admin.js", content: "const express = require('express'); const router = express.Router(); router.delete('/admin', handler); module.exports = router;" },
    ],
  });

  assert.equal(result.complete, true);
  assert.deepEqual(result.routes.map((route) => route.path), ["/api/health"]);
});

test("reports dynamic and conditional router mounts as ambiguous", () => {
  const dynamic = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); const router = express.Router(); const prefix = '/api'; router.get('/items', handler); app.use(prefix, router); app.listen(3000);",
    }],
  });
  assert.equal(dynamic.complete, false);
  assert.equal(dynamic.routes.length, 0);
  assert.ok(dynamic.ambiguities.some((item) => item.reason === "dynamic_router_mount"
    && item.ownerBinding === "app"
    && item.mountPrefix === null));

  const conditional = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); const router = express.Router(); router.get('/items', handler); if (enabled) app.use('/api', router); app.listen(3000);",
    }],
  });
  assert.equal(conditional.complete, false);
  assert.equal(conditional.routes.length, 0);
  assert.ok(conditional.ambiguities.some((item) => item.reason === "conditional_router_mount"
    && item.ownerBinding === "app"
    && item.mountPrefix === null));
});

test("reports unsupported route indirection instead of treating route coverage as complete", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); app.route('/api/items').get(listItems); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, false);
  assert.equal(result.routes.length, 0);
  assert.ok(result.ambiguities.some((item) => item.reason === "unsupported_router_indirection"));
});

test("reports unsupported registration helpers that receive app or router bindings", () => {
  const appResult = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); function registerRoutes(target) { target.get('/api/hidden', handler); } registerRoutes(app); app.get('/api/known', handler); app.listen(3000);",
    }],
  });
  assert.equal(appResult.complete, false);
  assert.deepEqual(appResult.routes.map((route) => route.path), ["/api/known"]);
  assert.ok(appResult.ambiguities.some((item) => item.reason === "unsupported_route_registration_call"
    && item.ownerBinding === "app"));

  const routerResult = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); const router = express.Router(); function registerRoutes(target) { target.get('/hidden', handler); } registerRoutes(router); app.use('/api', router); app.listen(3000);",
    }],
  });
  assert.equal(routerResult.complete, false);
  assert.ok(routerResult.ambiguities.some((item) => item.reason === "unsupported_route_registration_call"
    && item.ownerBinding === "router"));

  const unrelatedCall = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); formatPayload(data); app.get('/api/known', handler); app.listen(3000);",
    }],
  });
  assert.equal(unrelatedCall.complete, true);
  assert.deepEqual(unrelatedCall.ambiguities, []);
});

test("reports reachable dynamic local imports as unsupported composition", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "const express = require('express'); const app = express(); import('./registerRoutes.js'); app.get('/api/known', handler); app.listen(3000);",
      },
      { path: "backend/src/registerRoutes.js", content: "registerRoutes(globalThis.app);" },
    ],
  });

  assert.equal(result.complete, false);
  assert.deepEqual(result.routes.map((route) => route.path), ["/api/known"]);
  assert.ok(result.ambiguities.some((item) => item.reason === "unsupported_dynamic_local_import"
    && item.specifier === "./registerRoutes.js"));
});

test("propagates reachable executable local re-export ambiguity", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      {
        path: "backend/src/server.js",
        content: "import express from 'express'; export * from './registerRoutes.js'; const app = express(); app.get('/api/known', handler); app.listen(3000);",
      },
      { path: "backend/src/registerRoutes.js", content: "registerRoutes(globalThis.app);" },
    ],
  });

  assert.equal(result.complete, false);
  assert.deepEqual(result.routes.map((route) => route.path), ["/api/known"]);
  assert.ok(result.ambiguities.some((item) => item.reason === "unsupported_reexport"
    && item.specifier === "./registerRoutes.js"));
});

test("does not prove routes through unresolved or ambiguous exports", () => {
  const unresolved = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      { path: "backend/src/server.js", content: "import app from './app.js'; app.listen(3000);" },
      { path: "backend/src/app.js", content: "import express from 'express'; import bookingRouter from './routes/bookings.js'; const app = express(); app.use('/api', bookingRouter); export default app;" },
      { path: "backend/src/routes/bookings.js", content: "import express from 'express'; const router = express.Router(); router.get('/bookings', handler); export { router };" },
    ],
  });
  assert.equal(unresolved.complete, false);
  assert.equal(unresolved.routes.length, 0);
  assert.ok(unresolved.ambiguities.some((item) => item.reason === "unresolved_router_export"));

  const ambiguous = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [
      { path: "backend/src/server.js", content: "const app = require('./app'); app.listen(3000);" },
      { path: "backend/src/app.js", content: "const express = require('express'); const router = require('./routes'); const app = express(); app.use('/api', router); module.exports = app;" },
      { path: "backend/src/routes.js", content: "const express = require('express'); const first = express.Router(); const second = express.Router(); first.get('/first', handler); second.get('/second', handler); module.exports = first; module.exports = second;" },
    ],
  });
  assert.equal(ambiguous.complete, false);
  assert.equal(ambiguous.routes.length, 0);
  assert.ok(ambiguous.ambiguities.some((item) => item.reason === "ambiguous_router_export"));
});

test("retains proven route facts when another mount is ambiguous", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); const stable = express.Router(); const uncertain = express.Router(); const prefix = '/other'; stable.get('/items', handler); uncertain.get('/other', handler); app.use('/api', stable); app.use(prefix, uncertain); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, false);
  assert.deepEqual(result.routes.map((route) => `${route.method} ${route.path}`), ["GET /api/items"]);
  assert.ok(result.ambiguities.some((item) => item.reason === "dynamic_router_mount"));
});

test("preserves literal owner and prefix evidence for an unresolved mount", () => {
  const result = collectBackendRouteFacts({
    backendEntrypoint: "backend/src/server.js",
    files: [{
      path: "backend/src/server.js",
      content: "const express = require('express'); const app = express(); app.get('/api/known', handler); app.use('/admin', unknownRouter); app.listen(3000);",
    }],
  });

  assert.equal(result.complete, false);
  assert.deepEqual(result.routes.map((route) => `${route.method} ${route.path}`), ["GET /api/known"]);
  assert.ok(result.ambiguities.some((item) => item.reason === "unresolved_router_binding"
    && item.binding === "unknownRouter"
    && item.ownerBinding === "app"
    && item.mountPrefix === "/admin"));
});

test("normalizes a bounded implementation contract without mutating it", () => {
  const source = emptyContract({ endpoints: [publicEndpoint()] });
  const before = JSON.parse(JSON.stringify(source));
  const result = normalizeBackendImplementationContract(source);
  assert.equal(result.present, true);
  assert.ok(result.contract);
  assert.deepEqual(result.contract, source);
  assert.deepEqual(source, before);
});

test("rejects malformed, unsafe, and secret-bearing declarations", () => {
  const malformed = normalizeBackendImplementationContract(emptyContract({
    endpoints: [publicEndpoint({ backendFiles: ["frontend/src/App.jsx"] })],
  }));
  assert.equal(malformed.contract, null);
  assert.ok(malformed.diagnostics.some((item) => item.code === "INVALID_INTEGRATION_FILE_REFERENCE"));

  const secret = normalizeBackendImplementationContract(emptyContract({
    unresolved: [{ id: "database", reason: "MONGO_URI=mongodb://user:password@example.test/db" }],
  }));
  assert.equal(secret.contract, null);
  assert.ok(secret.diagnostics.some((item) => item.code === "INTEGRATION_SECRET_VALUE_FORBIDDEN"));
  assert.doesNotMatch(JSON.stringify(secret.diagnostics), /password@example/);
});

test("verifies only supported static public routes, models, and server environment access", () => {
  const contract = emptyContract({
    endpoints: [publicEndpoint()],
    models: [{ id: "Contact", fields: [] }],
    environment: { frontend: [], server: [{ name: "MONGO_URI", required: true }] },
  });
  const result = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/routes/contact.js", "backend/src/models/contact.js", "backend/src/config.js"],
    files: [
      { path: "backend/src/routes/contact.js", content: "const express = require('express'); const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));" },
      { path: "backend/src/models/contact.js", content: "const mongoose = require('mongoose'); module.exports = mongoose.model('Contact', {});" },
      { path: "backend/src/config.js", content: "const uri = process.env.MONGO_URI; if (!process.env.MONGO_URI) throw new Error('MONGO_URI required'); module.exports = uri;" },
    ],
  });
  assert.equal(result.valid, true);
  assert.equal(result.status, "verified");
  assert.equal(result.contract.endpoints.length, 1);
  assert.equal(result.contract.models.length, 1);
  assert.deepEqual(result.contract.environment.server, [{ name: "MONGO_URI", required: true }]);
});

test("does not promote unverified endpoint authentication or schemas", () => {
  const contract = emptyContract({ endpoints: [publicEndpoint()] });
  const withMiddleware = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "router.post('/api/contact', authMiddleware, handler);",
    }],
  });
  assert.equal(withMiddleware.contract.endpoints.length, 0);
  assert.ok(withMiddleware.unresolvedClaims.some((item) => item.id.startsWith("endpoint-")));

  const withUnknownHandler = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "router.post('/api/contact', handler);",
    }],
  });
  assert.equal(withUnknownHandler.contract.endpoints.length, 0);
  assert.ok(withUnknownHandler.unresolvedClaims.some((item) => item.id.startsWith("endpoint-")));
});

test("does not promote router routes when mounting authentication is unresolved", () => {
  const contract = emptyContract({ endpoints: [publicEndpoint()] });
  for (const content of [
    "const router = {}; router.post('/api/contact', (req, res) => res.status(200).json({})); app.use(authMiddleware, router);",
    "const router = {}; router.post('/api/contact', (req, res) => res.status(200).json({})); app.use('/api', router);",
    "app.use(authMiddleware); app.post('/api/contact', (req, res) => res.status(200).json({}));",
  ]) {
    const result = verifyBackendImplementationContract({
      contract,
      selectedPaths: ["backend/src/routes/contact.js"],
      files: [{ path: "backend/src/routes/contact.js", content }],
    });
    assert.equal(result.contract.endpoints.length, 0);
    assert.ok(result.unresolvedClaims.some((item) => item.id.startsWith("endpoint-")));
  }
});

test("requires a recognized Express application binding for direct routes", () => {
  const contract = emptyContract({ endpoints: [publicEndpoint()] });
  for (const content of [
    "const app = {}; app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); const app = express(); function build(app) { app.post('/api/contact', (req, res) => res.status(200).json({})); }",
    "const express = require('express'); let app = express(); app = otherApp; app.post('/api/contact', (req, res) => res.status(200).json({}));",
  ]) {
    const result = verifyBackendImplementationContract({
      contract,
      selectedPaths: ["backend/src/routes/contact.js"],
      files: [{ path: "backend/src/routes/contact.js", content }],
    });
    assert.equal(result.contract.endpoints.length, 0);
    assert.ok(result.unresolvedClaims.some((item) => item.id.startsWith("endpoint-")));
  }

  const valid = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "import express from 'express'; const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    }],
  });
  assert.equal(valid.contract.endpoints.length, 1);

  for (const content of [
    "const require = otherLoader; const express = require('express'); const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); const app = express(); function load(require) { require('express'); } app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); const app = express(); function load() { const require = otherLoader; } app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); const app = express(); require = otherLoader; app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); express = otherFactory; const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); function load(express) { express(); } const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); function load() { const express = otherFactory; } const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));",
  ]) {
    const shadowedRequire = verifyBackendImplementationContract({
      contract,
      selectedPaths: ["backend/src/routes/contact.js"],
      files: [{ path: "backend/src/routes/contact.js", content }],
    });
    assert.equal(shadowedRequire.contract.endpoints.length, 0);
    assert.ok(shadowedRequire.unresolvedClaims.some((item) => item.id.startsWith("endpoint-")));
  }
});

test("matches Express application bindings case-sensitively", () => {
  const contract = emptyContract({ endpoints: [publicEndpoint()] });
  const valid = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "const express = require('express'); const app = express(); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    }],
  });
  assert.equal(valid.contract.endpoints.length, 1);

  const unrelated = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "const express = require('express'); const app = express(); const APP = {}; APP.post('/api/contact', (req, res) => res.status(200).json({}));",
    }],
  });
  assert.equal(unrelated.contract.endpoints.length, 0);
  assert.ok(unrelated.unresolvedClaims.some((item) => item.id.startsWith("endpoint-")));
});

test("only the supported Mongoose declaration pattern verifies models", () => {
  const contract = emptyContract({ models: [{ id: "Contact", fields: [] }] });
  const unrelated = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "const otherLibrary = { model() {} }; otherLibrary.model('Contact', schema);",
    }],
  });
  assert.equal(unrelated.contract.models.length, 0);
  assert.ok(unrelated.unresolvedClaims.some((item) => item.id.startsWith("model-")));

  const dynamicSchema = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "const mongoose = require('mongoose'); mongoose.model('Contact', contactSchema);",
    }],
  });
  assert.equal(dynamicSchema.contract.models.length, 0);
  assert.ok(dynamicSchema.unresolvedClaims.some((item) => item.id.startsWith("model-")));

  const reassigned = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "let mongoose = require('mongoose'); mongoose = otherLibrary; mongoose.model('Contact', {});",
    }],
  });
  assert.equal(reassigned.contract.models.length, 0);
  assert.ok(reassigned.unresolvedClaims.some((item) => item.id.startsWith("model-")));

  for (const content of [
    "const mongoose = require('mongoose'); function build(mongoose) { mongoose.model('Contact', {}); }",
    "const mongoose = require('mongoose'); function build() { const mongoose = otherLibrary; mongoose.model('Contact', {}); }",
    "function build() { const mongoose = require('mongoose'); mongoose.model('Contact', {}); } mongoose.model('Contact', {});",
    "let mongoose = require('mongoose'); ({ mongoose } = otherLibrary); mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); class Loader { load(mongoose) { mongoose.model('Contact', {}); } }",
    "const mongoose = require('mongoose'); const loader = { load(mongoose) { mongoose.model('Contact', {}); } };",
    "const mongoose = require('mongoose'); const Loader = class mongoose { static load() { mongoose.model('Contact', {}); } };",
    "const mongoose = require('mongoose'); class Loader { constructor(private mongoose: any) { mongoose.model('Contact', {}); } }",
    "const mongoose = require('mongoose'); class Loader { constructor(public mongoose: any) { mongoose.model('Contact', {}); } }",
    "const mongoose = require('mongoose'); class Loader { constructor(readonly mongoose: any) { mongoose.model('Contact', {}); } }",
    "const mongoose = require('mongoose'); for (mongoose of values) {} mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); for ({ mongoose } of values) {} mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); for ({ source: { mongoose } } of values) {} mongoose.model('Contact', {});",
    "const require = otherLoader; const mongoose = require('mongoose'); mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); function load(require) { require('mongoose'); } mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); function load() { const require = otherLoader; } mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); require = otherLoader; mongoose.model('Contact', {});",
  ]) {
    const shadowed = verifyBackendImplementationContract({
      contract,
      selectedPaths: ["backend/src/models/contact.js"],
      files: [{ path: "backend/src/models/contact.js", content }],
    });
    assert.equal(shadowed.contract.models.length, 0);
    assert.ok(shadowed.unresolvedClaims.some((item) => item.id.startsWith("model-")));
  }

  const otherAssignment = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "let mongoose = require('mongoose'); let other; ({ other } = otherLibrary); mongoose.model('Contact', {});",
    }],
  });
  assert.equal(otherAssignment.contract.models.length, 1);

  const unrelatedLoop = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "const mongoose = require('mongoose'); for (const item of values) {} mongoose.model('Contact', {});",
    }],
  });
  assert.equal(unrelatedLoop.contract.models.length, 1);
});

test("computed member assignments invalidate recognized bindings without affecting unrelated objects", () => {
  const modelContract = emptyContract({ models: [{ id: "Contact", fields: [] }] });
  const invalidatedModel = verifyBackendImplementationContract({
    contract: modelContract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "const mongoose = require('mongoose'); mongoose['model'] = other; mongoose.model('Contact', {});",
    }],
  });
  assert.equal(invalidatedModel.contract.models.length, 0);
  assert.ok(invalidatedModel.unresolvedClaims.some((item) => item.id.startsWith("model-")));

  const invalidatedNestedModel = verifyBackendImplementationContract({
    contract: modelContract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "const mongoose = require('mongoose'); mongoose['connection']['model'] = other; mongoose.model('Contact', {});",
    }],
  });
  assert.equal(invalidatedNestedModel.contract.models.length, 0);

  const unrelatedModel = verifyBackendImplementationContract({
    contract: modelContract,
    selectedPaths: ["backend/src/models/contact.js"],
    files: [{
      path: "backend/src/models/contact.js",
      content: "const mongoose = require('mongoose'); const other = {}; other['model'] = otherFactory; mongoose.model('Contact', {});",
    }],
  });
  assert.equal(unrelatedModel.contract.models.length, 1);

  const endpointContract = emptyContract({ endpoints: [publicEndpoint()] });
  const invalidatedEndpoint = verifyBackendImplementationContract({
    contract: endpointContract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "const express = require('express'); const app = express(); app['post'] = other; app.post('/api/contact', (req, res) => res.status(200).json({}));",
    }],
  });
  assert.equal(invalidatedEndpoint.contract.endpoints.length, 0);

  const unrelatedEndpoint = verifyBackendImplementationContract({
    contract: endpointContract,
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{
      path: "backend/src/routes/contact.js",
      content: "const express = require('express'); const app = express(); const other = {}; other['post'] = otherFactory; app.post('/api/contact', (req, res) => res.status(200).json({}));",
    }],
  });
  assert.equal(unrelatedEndpoint.contract.endpoints.length, 1);

  const environmentContract = emptyContract({
    environment: { frontend: [], server: [{ name: "MONGO_URI", required: true }] },
  });
  const invalidatedEnvironment = verifyBackendImplementationContract({
    contract: environmentContract,
    selectedPaths: ["backend/src/config.js"],
    files: [{
      path: "backend/src/config.js",
      content: "process['env'] = { MONGO_URI: 'local' }; if (!process.env.MONGO_URI) throw new Error('required');",
    }],
  });
  assert.equal(invalidatedEnvironment.contract.environment.server.length, 0);

  const unrelatedEnvironment = verifyBackendImplementationContract({
    contract: environmentContract,
    selectedPaths: ["backend/src/config.js"],
    files: [{
      path: "backend/src/config.js",
      content: "const other = {}; other['env'] = {}; if (!process.env.MONGO_URI) throw new Error('required');",
    }],
  });
  assert.deepEqual(unrelatedEnvironment.contract.environment.server, [{ name: "MONGO_URI", required: true }]);
});

test("unsupported object mutations and deletions keep affected facts unresolved", () => {
  const modelContract = emptyContract({ models: [{ id: "Contact", fields: [] }] });
  const endpointContract = emptyContract({ endpoints: [publicEndpoint()] });
  const environmentContract = emptyContract({
    environment: { frontend: [], server: [{ name: "MONGO_URI", required: true }] },
  });

  const verify = (contract, path, content) => verifyBackendImplementationContract({
    contract,
    selectedPaths: [path],
    files: [{ path, content }],
  });
  const assertUnresolved = (result, getVerifiedItems) => {
    assert.equal(result.valid, true);
    assert.equal(result.status, "partial");
    assert.equal(getVerifiedItems(result.contract).length, 0);
    assert.ok(result.unresolvedClaims.length > 0);
  };

  for (const content of [
    "const mongoose = require('mongoose'); Object.defineProperty(mongoose, 'model', { value: other }); mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); Reflect.set(mongoose['connection'], 'model', other); mongoose.model('Contact', {});",
    "const mongoose = require('mongoose'); delete mongoose['connection']['model']; mongoose.model('Contact', {});",
  ]) {
    assertUnresolved(verify(modelContract, "backend/src/models/contact.js", content), (result) => result.models);
  }

  for (const content of [
    "const express = require('express'); const app = express(); Object.defineProperty(app, 'post', { value: other }); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); const app = express(); Reflect.set(app['router'], 'post', other); app.post('/api/contact', (req, res) => res.status(200).json({}));",
    "const express = require('express'); const app = express(); delete app['router']['post']; app.post('/api/contact', (req, res) => res.status(200).json({}));",
  ]) {
    assertUnresolved(verify(endpointContract, "backend/src/routes/contact.js", content), (result) => result.endpoints);
  }

  for (const content of [
    "Object.assign(process, { env: { MONGO_URI: 'local' } }); if (!process.env.MONGO_URI) throw new Error('required');",
    "Reflect.set(process['env'], 'MONGO_URI', 'local'); if (!process.env.MONGO_URI) throw new Error('required');",
    "delete process['env']; if (!process.env.MONGO_URI) throw new Error('required');",
  ]) {
    assertUnresolved(verify(environmentContract, "backend/src/config.js", content), (result) => result.environment.server);
  }

  const unrelatedModel = verify(modelContract, "backend/src/models/contact.js", "const mongoose = require('mongoose'); const other = {}; Object.assign(other, { model: otherFactory }); mongoose.model('Contact', {});");
  assert.equal(unrelatedModel.contract.models.length, 1);
  const unrelatedEndpoint = verify(endpointContract, "backend/src/routes/contact.js", "const express = require('express'); const app = express(); const other = {}; Reflect.set(other, 'post', otherFactory); app.post('/api/contact', (req, res) => res.status(200).json({}));");
  assert.equal(unrelatedEndpoint.contract.endpoints.length, 1);
  const unrelatedEnvironment = verify(environmentContract, "backend/src/config.js", "const other = {}; Object.defineProperty(other, 'env', { value: {} }); if (!process.env.MONGO_URI) throw new Error('required');");
  assert.deepEqual(unrelatedEnvironment.contract.environment.server, [{ name: "MONGO_URI", required: true }]);
});

test("direct and statically evident aliases invalidate canonical bindings", () => {
  const modelContract = emptyContract({ models: [{ id: "Contact", fields: [] }] });
  const endpointContract = emptyContract({ endpoints: [publicEndpoint()] });
  const environmentContract = emptyContract({
    environment: { frontend: [], server: [{ name: "MONGO_URI", required: true }] },
  });
  const verify = (contract, path, content) => verifyBackendImplementationContract({
    contract,
    selectedPaths: [path],
    files: [{ path, content }],
  });
  const assertUnresolved = (result, getVerifiedItems) => {
    assert.equal(result.valid, true);
    assert.equal(result.status, "partial");
    assert.equal(getVerifiedItems(result.contract).length, 0);
    assert.ok(result.unresolvedClaims.length > 0);
  };

  assertUnresolved(
    verify(modelContract, "backend/src/models/contact.js", "const mongoose = require('mongoose'); const alias = mongoose; Object.assign(alias, { model: other }); mongoose.model('Contact', {});"),
    (result) => result.models,
  );
  assertUnresolved(
    verify(endpointContract, "backend/src/routes/contact.js", "const express = require('express'); const app = express(); const alias = app; Reflect.set(alias, 'post', other); app.post('/api/contact', (req, res) => res.status(200).json({}));"),
    (result) => result.endpoints,
  );
  assertUnresolved(
    verify(environmentContract, "backend/src/config.js", "const alias = process; Object.defineProperty(alias, 'env', { value: {} }); if (!process.env.MONGO_URI) throw new Error('required');"),
    (result) => result.environment.server,
  );
  assertUnresolved(
    verify(modelContract, "backend/src/models/contact.js", "const mongoose = require('mongoose'); const { mongoose: alias } = { mongoose }; Object.assign(alias, { model: other }); mongoose.model('Contact', {});"),
    (result) => result.models,
  );
  assertUnresolved(
    verify(endpointContract, "backend/src/routes/contact.js", "const express = require('express'); const app = express(); const { app: alias } = { app }; Reflect.set(alias['router'], 'post', other); app.post('/api/contact', (req, res) => res.status(200).json({}));"),
    (result) => result.endpoints,
  );
  assertUnresolved(
    verify(environmentContract, "backend/src/config.js", "const { process: alias } = { process }; Object.assign(alias, { env: {} }); if (!process.env.MONGO_URI) throw new Error('required');"),
    (result) => result.environment.server,
  );

  const reassigned = verify(modelContract, "backend/src/models/contact.js", "const mongoose = require('mongoose'); let alias = mongoose; alias = other; Object.assign(alias, { model: other }); mongoose.model('Contact', {});");
  assertUnresolved(reassigned, (result) => result.models);

  const unrelatedModel = verify(modelContract, "backend/src/models/contact.js", "const mongoose = require('mongoose'); const other = {}; const alias = other; Object.assign(alias, { model: otherFactory }); mongoose.model('Contact', {});");
  assert.equal(unrelatedModel.contract.models.length, 1);
});

test("backend contract aggregation treats null batch metadata as no declaration", () => {
  const declaration = emptyContract({ endpoints: [publicEndpoint()] });
  const aggregated = aggregateBackendImplementationContracts([declaration, null]);
  assert.equal(aggregated.valid, true);
  assert.equal(aggregated.status, "declared");
  assert.equal(aggregated.contract.endpoints.length, 1);

  const unavailable = aggregateBackendImplementationContracts([null]);
  assert.equal(unavailable.valid, true);
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.contract, null);
});

test("verifies required server environment only with an explicit throw guard", () => {
  const contract = emptyContract({
    environment: { frontend: [], server: [{ name: "MONGO_URI", required: true }] },
  });
  const cases = [
    "const uri = process.env.MONGO_URI;",
    "const uri = process.env.MONGO_URI || 'local';",
    "const uri = process.env.MONGO_URI ?? 'local';",
    "const uri = process.env.MONGO_URI ? process.env.MONGO_URI : 'local';",
  ];
  for (const content of cases) {
    const result = verifyBackendImplementationContract({
      contract,
      selectedPaths: ["backend/src/config.js"],
      files: [{ path: "backend/src/config.js", content }],
    });
    assert.equal(result.contract.environment.server.length, 0);
    assert.ok(result.unresolvedClaims.some((item) => item.id.startsWith("env-")));
  }

  const required = verifyBackendImplementationContract({
    contract,
    selectedPaths: ["backend/src/config.js"],
    files: [{
      path: "backend/src/config.js",
      content: "const uri = process.env.MONGO_URI; if (!process.env.MONGO_URI) throw new Error('MONGO_URI required'); module.exports = uri;",
    }],
  });
  assert.deepEqual(required.contract.environment.server, [{ name: "MONGO_URI", required: true }]);

  for (const content of [
    "function check(process) { if (!process.env.MONGO_URI) throw new Error('required'); }",
    "function check() { const process = otherProcess; } if (!process.env.MONGO_URI) throw new Error('required');",
    "process = otherProcess; if (!process.env.MONGO_URI) throw new Error('required');",
    "class Check { validate(process) { if (!process.env.MONGO_URI) throw new Error('required'); } }",
    "const check = { validate(process) { if (!process.env.MONGO_URI) throw new Error('required'); } };",
    "const Check = class process { static validate() { if (!process.env.MONGO_URI) throw new Error('required'); } };",
    "class Check { constructor(private process: any) { if (!process.env.MONGO_URI) throw new Error('required'); } }",
    "class Check { constructor(public process: any) { if (!process.env.MONGO_URI) throw new Error('required'); } }",
    "class Check { constructor(readonly process: any) { if (!process.env.MONGO_URI) throw new Error('required'); } }",
  ]) {
    const shadowed = verifyBackendImplementationContract({
      contract,
      selectedPaths: ["backend/src/config.js"],
      files: [{ path: "backend/src/config.js", content }],
    });
    assert.equal(shadowed.contract.environment.server.length, 0);
    assert.ok(shadowed.unresolvedClaims.some((item) => item.id.startsWith("env-")));
  }
});

test("keeps dynamic routes and unsupported schema claims unresolved", () => {
  const result = verifyBackendImplementationContract({
    contract: emptyContract({
      endpoints: [publicEndpoint({
        request: { contentType: "application/json", fields: [{ name: "email", type: "string", required: true }] },
      })],
    }),
    selectedPaths: ["backend/src/routes/contact.js"],
    files: [{ path: "backend/src/routes/contact.js", content: "const method = 'post'; router[method]('/api/contact', handler);" }],
  });
  assert.equal(result.valid, true);
  assert.equal(result.contract.endpoints.length, 0);
  assert.ok(result.contract.unresolved.some((item) => item.id.startsWith("endpoint-")));
  assert.equal(result.status, "partial");
});

test("aggregates identical declarations deterministically and rejects conflicts", () => {
  const first = emptyContract({ endpoints: [publicEndpoint()] });
  const same = aggregateBackendImplementationContracts([first, JSON.parse(JSON.stringify(first))]);
  assert.equal(same.valid, true);
  assert.equal(same.contract.endpoints.length, 1);

  const conflict = aggregateBackendImplementationContracts([
    first,
    emptyContract({ endpoints: [publicEndpoint({ method: "GET" })] }),
  ]);
  assert.equal(conflict.valid, false);
  assert.ok(conflict.diagnostics.some((item) => item.code === "BACKEND_IMPLEMENTATION_CONTRACT_CONFLICT"));
});

test("missing metadata remains unavailable and the provider schema is backend-scoped", () => {
  const missing = aggregateBackendImplementationContracts([]);
  assert.equal(missing.valid, true);
  assert.equal(missing.status, "unavailable");
  assert.equal(missing.contract, null);

  const schema = buildProviderImplementationContractSchema();
  assert.deepEqual(schema.type, ["object", "null"]);
  assert.equal(schema.additionalProperties, false);
  assert.ok(schema.properties.endpoints);
});

test("malformed aggregate input fails closed instead of becoming unavailable", () => {
  const result = aggregateBackendImplementationContracts("not-an-array");
  assert.equal(result.valid, false);
  assert.equal(result.status, "invalid");
  assert.equal(result.contract, null);
  assert.equal(result.diagnostics[0].code, "BACKEND_IMPLEMENTATION_CONTRACT_INVALID");
});

test("overall verification status remains partial for unresolved declarations", () => {
  const oneUnresolvedCapability = verifyBackendImplementationContract({
    contract: emptyContract({
      capabilities: [{ id: "authentication", status: "unresolved", sourceFeature: "Login" }],
    }),
  });
  assert.equal(oneUnresolvedCapability.valid, true);
  assert.equal(oneUnresolvedCapability.status, "partial");
  assert.equal(oneUnresolvedCapability.contract.capabilities[0].status, "unresolved");

  const multipleUnresolvedCapabilities = verifyBackendImplementationContract({
    contract: emptyContract({
      capabilities: [
        { id: "authentication", status: "unresolved", sourceFeature: "Login" },
        { id: "uploads", status: "unresolved", sourceFeature: "Asset uploads" },
      ],
    }),
  });
  assert.equal(multipleUnresolvedCapabilities.status, "partial");

  const verifiedEmptyContract = verifyBackendImplementationContract({ contract: emptyContract() });
  assert.equal(verifiedEmptyContract.valid, true);
  assert.equal(verifiedEmptyContract.status, "verified");

  const unresolvedClaims = verifyBackendImplementationContract({
    contract: emptyContract({
      endpoints: [publicEndpoint({ method: "GET" })],
      unresolved: [{ id: "backend-auth", reason: "Authentication remains unresolved." }],
    }),
  });
  assert.equal(unresolvedClaims.status, "partial");

  const invalid = verifyBackendImplementationContract({
    contract: emptyContract({ capabilities: [{ id: null, status: "unresolved", sourceFeature: null }] }),
  });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.status, "invalid");
});

test("optional MongoDB helpers must guard and connect with the same URI", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a portfolio with MongoDB data persistence." },
    requirements: { projectType: "Portfolio", targetAudience: "Clients", pages: ["Home"], features: [], devices: ["Desktop"] },
  });
  const source = `
    import mongoose from "mongoose";
    function readUri() {
      return typeof process.env.MONGODB_URI === "string" ? process.env.MONGODB_URI.trim() : "";
    }
    export async function connectDatabase() {
      const uri = readUri();
      if (!uri) return null;
      await mongoose.connect(uri);
    }
  `;
  const check = (content) => evaluateBackendCapabilityEvidence({
    generationPlan, files: [{ path: "backend/src/server.js", content }], backendEntrypoint: "backend/src/server.js",
  }).valid;
  assert.equal(check(source), true);
  assert.equal(check(source.replace("connect(uri)", "connect(other)")), false);
  assert.equal(check(source.replace("if (!uri) return null;", "")), false);
  assert.equal(check(source.replace("MONGODB_URI.trim", "OTHER.trim")), false);
});

test("recognizes registered Mongoose schemas separately from verified contract fields", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a portfolio with MongoDB data persistence." },
    requirements: { projectType: "Portfolio", targetAudience: "Clients", pages: ["Home"], features: [], devices: ["Desktop"] },
  });
  const source = 'import mongo from "mongoose"; export const schema = new mongo.Schema({title:String}); export const Post = mongo.models.Post || mongo.model("Post", schema);';
  const check = (content) => evaluateBackendCapabilityEvidence({
    generationPlan, files: [{ path: "backend/src/server.js", content }], backendEntrypoint: "backend/src/server.js",
  }).valid;
  assert.equal(check(source), true);
  for (const invalid of ["other.Schema", "mongo.Fake"]) assert.equal(check(source.replace("mongo.Schema", invalid)), false);
  assert.equal(check(source.replace(", schema)", ", missing)")), false);
  assert.equal(check(source.replace("mongo.models.Post", "mongo.models.User")), false);
  assert.equal(check(source.replace("title:String", "")), false);
});

test("static Express path arrays and terminal error handlers preserve route evidence", () => {
  const backendEntrypoint = "backend/src/server.js";
  const source = 'import express from "express"; import { missing, errors } from "./errors.js"; const app=express(); app.get(["/about","/faq"],(req,res)=>res.send("Store")); app.use(missing); app.use(errors); app.listen(5000);';
  const files = [{ path: backendEntrypoint, content: source }, { path: "backend/src/errors.js", content: 'export function missing(req,res,next){next(new HttpError(404))} export function errors(err,req,res,next){return res.status(500).json({message:"Failed"})}' }];
  const facts = () => collectBackendRouteFacts({ files, backendEntrypoint });
  assert.deepEqual(facts().ambiguities, []);
  assert.deepEqual(facts().routes.map((route) => route.path).sort(), ["/about", "/faq"]);
  files[1].content = files[1].content.replace("return res.status", "res.status");
  assert.deepEqual(facts().ambiguities, []);
  files[0].content = source.replace('"/faq"', "unknownPath");
  assert.ok(facts().ambiguities.length);
  files[0].content = source;
  files[1].content = files[1].content.replace("next(new HttpError(404))", "unknown(req,res,next)");
  assert.ok(facts().ambiguities.length);
});

test("only invoked schema factories establish persistence", () => {
  const generationPlan = buildGenerationPlan({
    project: { prompt: "Build a portfolio with MongoDB data persistence." },
    requirements: { projectType: "Portfolio", targetAudience: "Clients", pages: ["Home"], features: [], devices: ["Desktop"] },
    showcaseMode: true,
  });
  const path = "backend/src/server.js";
  const source = 'import mongoose from "mongoose"; function productModel(){const schema = new mongoose.Schema({name:String});return mongoose.models.Product || mongoose.model("Product",schema)}';
  const check = (content) => evaluateBackendCapabilityEvidence({ generationPlan, files: [{ path, content }], backendEntrypoint: path }).valid;
  assert.equal(check(source), false);
  assert.equal(check(source + " export const Product = productModel();"), true);
  const direct = 'import mongoose from "mongoose";const schema = new mongoose.Schema({name:String});';
  assert.equal(check(direct + 'export default mongoose.models.Product || mongoose.model("Product", schema);'), true);
  assert.equal(check(direct + 'export default mongoose.models.Product || mongoose.model("Product", unrelated);'), false);
});

test("header setters and conditional static documents are distinct from dynamic API routing", () => {
  const path = "backend/src/server.js";
  const source = [
    "import express from 'express'; const app = express();",
    "app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });",
    "app.get('/api/items', (req,res)=>res.json([]));",
    "if (exists) { app.use(express.static(dir)); app.get(/^\\/(?:about|faq)?\\/?$/, (req,res)=>res.sendFile(index)); }",
    "app.listen(5000);",
  ].join("\n");
  const check = (content) => collectBackendRouteFacts({ files: [{ path, content }], backendEntrypoint: path });
  assert.deepEqual(check(source).ambiguities, []);
  assert.deepEqual(check(source).routes.map((route) => route.path), ["/api/items"]);
  assert.ok(check(source.replace("about|faq", "api|faq")).ambiguities.length);
  assert.ok(check(source.replace("next();", "dispatch(req,res);")).ambiguities.length);
  assert.ok(check(source.replace("sendFile", "json")).ambiguities.length);
});
