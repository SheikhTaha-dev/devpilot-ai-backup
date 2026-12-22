const parser = require("@babel/parser");
const path = require("node:path");
const {
  AUTH_MODES,
  CONTENT_TYPES,
  FIELD_TYPES,
  INTEGRATION_CONTRACT_VERSION,
  MAX_DIAGNOSTICS,
  MAX_ENDPOINTS,
  MAX_FIELDS,
  normalizeIntegrationContract,
} = require("./integrationContract");
const { generationPlanRequiresBackend } = require("../planning/generationPlan");

const MAX_DECLARATION_LENGTH = 180000;
const MAX_CAPABILITIES = 32;
const MAX_MODELS = 24;
const MAX_ENVIRONMENT_VARIABLES = 24;
const MAX_UNRESOLVED = 32;
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const FUNCTION_SCOPE_NODE_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ObjectMethod",
  "ClassMethod",
  "ClassPrivateMethod",
  "TSDeclareMethod",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedDiagnostics(items) {
  const diagnostics = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.code !== "string") continue;
    const diagnostic = {
      code: item.code.slice(0, 96),
      path: typeof item.path === "string" ? item.path.slice(0, 160) : "implementationContract",
      reason: typeof item.reason === "string"
        ? item.reason.slice(0, 240)
        : "Backend implementation contract validation failed.",
    };
    const key = JSON.stringify(diagnostic);
    if (seen.has(key)) continue;
    seen.add(key);
    diagnostics.push(diagnostic);
    if (diagnostics.length >= MAX_DIAGNOSTICS) break;
  }
  return diagnostics;
}

function diagnostic(code, path, reason) {
  return { code, path, reason };
}

function strictObject(properties) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

function boundedString(maxLength) {
  return { type: "string", maxLength };
}

function fieldSchema() {
  return strictObject({
    name: { type: "string", maxLength: 64 },
    type: { type: "string", enum: [...FIELD_TYPES] },
    required: { type: "boolean" },
  });
}

function fieldArray() {
  return { type: "array", maxItems: MAX_FIELDS, items: fieldSchema() };
}

function endpointSchema() {
  return strictObject({
    id: boundedString(80),
    path: boundedString(180),
    method: { type: "string", enum: [...HTTP_METHODS] },
    auth: { type: "string", enum: [...AUTH_MODES] },
    request: strictObject({
      contentType: { type: ["string", "null"], enum: [...CONTENT_TYPES, null] },
      fields: fieldArray(),
    }),
    success: strictObject({
      status: { type: "integer", minimum: 200, maximum: 299 },
      fields: fieldArray(),
    }),
    errors: {
      type: "array",
      maxItems: 8,
      items: strictObject({
        status: { type: "integer", minimum: 400, maximum: 599 },
        fields: fieldArray(),
      }),
    },
    frontendConsumers: { type: "array", maxItems: MAX_ENVIRONMENT_VARIABLES, items: boundedString(180) },
    backendFiles: { type: "array", maxItems: MAX_ENVIRONMENT_VARIABLES, items: boundedString(180) },
    sourceFeature: { type: ["string", "null"], maxLength: 240 },
  });
}

function contractSchema() {
  return strictObject({
    version: { type: "integer", enum: [INTEGRATION_CONTRACT_VERSION] },
    capabilities: {
      type: "array",
      maxItems: MAX_CAPABILITIES,
      items: strictObject({
        id: boundedString(80),
        status: { type: "string", enum: ["required", "optional", "unresolved"] },
        sourceFeature: { type: ["string", "null"], maxLength: 240 },
      }),
    },
    endpoints: { type: "array", maxItems: MAX_ENDPOINTS, items: endpointSchema() },
    models: {
      type: "array",
      maxItems: MAX_MODELS,
      items: strictObject({ id: boundedString(80), fields: fieldArray() }),
    },
    environment: strictObject({
      frontend: {
        type: "array",
        maxItems: MAX_ENVIRONMENT_VARIABLES,
        items: strictObject({ name: boundedString(80), required: { type: "boolean" } }),
      },
      server: {
        type: "array",
        maxItems: MAX_ENVIRONMENT_VARIABLES,
        items: strictObject({ name: boundedString(80), required: { type: "boolean" } }),
      },
    }),
    unresolved: {
      type: "array",
      maxItems: MAX_UNRESOLVED,
      items: strictObject({ id: boundedString(80), reason: boundedString(240) }),
    },
  });
}

function buildProviderImplementationContractSchema() {
  return { ...contractSchema(), type: ["object", "null"] };
}

function normalizeBackendImplementationContract(value) {
  if (value === undefined || value === null) {
    return { present: false, contract: null, diagnostics: [] };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return {
      present: true,
      contract: null,
      diagnostics: [diagnostic("BACKEND_IMPLEMENTATION_CONTRACT_INVALID", "implementationContract", "The backend implementation contract must be an object or null.")],
    };
  }
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return {
      present: true,
      contract: null,
      diagnostics: [diagnostic("BACKEND_IMPLEMENTATION_CONTRACT_INVALID", "implementationContract", "The backend implementation contract could not be safely inspected.")],
    };
  }
  if (typeof serialized !== "string" || serialized.length > MAX_DECLARATION_LENGTH) {
    return {
      present: true,
      contract: null,
      diagnostics: [diagnostic("BACKEND_IMPLEMENTATION_CONTRACT_TOO_LARGE", "implementationContract", "The backend implementation contract exceeded its bounded size limit.")],
    };
  }
  const normalized = normalizeIntegrationContract(value);
  return {
    present: true,
    contract: normalized.contract,
    diagnostics: boundedDiagnostics(normalized.diagnostics),
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isPlainObject(value)) return value;
  return Object.keys(value).sort().reduce((result, key) => {
    result[key] = stableValue(value[key]);
    return result;
  }, {});
}

function sameValue(left, right) {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

function mergeCollection(target, values, keyOf, path, diagnostics) {
  const byKey = new Map(target.map((item) => [keyOf(item), item]));
  for (const item of values) {
    const key = keyOf(item);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, item);
      target.push(item);
    } else if (!sameValue(previous, item)) {
      diagnostics.push(diagnostic(
        "BACKEND_IMPLEMENTATION_CONTRACT_CONFLICT",
        path,
        "Multiple backend batches declared conflicting implementation facts.",
      ));
    }
  }
}

function mergeEndpoints(target, values, diagnostics) {
  const byId = new Map(target.map((item) => [item.id, item]));
  const byRoute = new Map(target.map((item) => [`${item.method} ${item.path}`, item]));
  for (const item of values) {
    const route = `${item.method} ${item.path}`;
    const previous = byId.get(item.id) || byRoute.get(route);
    if (!previous) {
      target.push(item);
      byId.set(item.id, item);
      byRoute.set(route, item);
    } else if (!sameValue(previous, item)) {
      diagnostics.push(diagnostic(
        "BACKEND_IMPLEMENTATION_CONTRACT_CONFLICT",
        "endpoints",
        "Multiple backend batches declared conflicting implementation facts.",
      ));
    }
  }
}

function aggregateBackendImplementationContracts(declarations = []) {
  const diagnostics = [];
  if (declarations !== undefined && !Array.isArray(declarations)) {
    return {
      valid: false,
      status: "invalid",
      contract: null,
      declaredContract: null,
      diagnostics: [diagnostic("BACKEND_IMPLEMENTATION_CONTRACT_INVALID", "implementationContract", "Backend implementation metadata must be a bounded declaration collection.")],
      unresolvedClaims: [],
    };
  }
  const present = [];
  for (const declaration of Array.isArray(declarations) ? declarations : []) {
    const normalized = normalizeBackendImplementationContract(declaration);
    if (!normalized.present) continue;
    if (!normalized.contract) diagnostics.push(...normalized.diagnostics);
    else present.push(normalized.contract);
  }
  if (diagnostics.length) {
    return { valid: false, status: "invalid", contract: null, declaredContract: null, diagnostics: boundedDiagnostics(diagnostics), unresolvedClaims: [] };
  }
  if (!present.length) {
    return { valid: true, status: "unavailable", contract: null, declaredContract: null, diagnostics: [], unresolvedClaims: [] };
  }

  const merged = {
    version: INTEGRATION_CONTRACT_VERSION,
    capabilities: [],
    endpoints: [],
    models: [],
    environment: { frontend: [], server: [] },
    unresolved: [],
  };
  for (const contract of present) {
    mergeCollection(merged.capabilities, contract.capabilities, (item) => item.id, "capabilities", diagnostics);
    mergeEndpoints(merged.endpoints, contract.endpoints, diagnostics);
    mergeCollection(merged.models, contract.models, (item) => item.id, "models", diagnostics);
    mergeCollection(merged.environment.frontend, contract.environment.frontend, (item) => item.name, "environment.frontend", diagnostics);
    mergeCollection(merged.environment.server, contract.environment.server, (item) => item.name, "environment.server", diagnostics);
    mergeCollection(merged.unresolved, contract.unresolved, (item) => item.id, "unresolved", diagnostics);
  }
  if (diagnostics.length) {
    return { valid: false, status: "invalid", contract: null, declaredContract: null, diagnostics: boundedDiagnostics(diagnostics), unresolvedClaims: [] };
  }
  const normalized = normalizeIntegrationContract(merged);
  if (!normalized.contract) {
    return { valid: false, status: "invalid", contract: null, declaredContract: null, diagnostics: boundedDiagnostics(normalized.diagnostics), unresolvedClaims: [] };
  }
  return { valid: true, status: "declared", contract: normalized.contract, declaredContract: normalized.contract, diagnostics: [], unresolvedClaims: [] };
}

function parseBackendSource(content) {
  if (typeof content !== "string") return null;
  try {
    return parser.parse(content, {
      sourceType: "unambiguous",
      plugins: ["jsx", "typescript", "classProperties", "decorators-legacy"],
      errorRecovery: false,
    });
  } catch {
    return null;
  }
}

function staticString(node) {
  return node && (node.type === "StringLiteral" || node.type === "Literal") && typeof node.value === "string"
    ? node.value
    : null;
}

function memberName(node) {
  if (!node || node.type !== "MemberExpression" || node.computed) return null;
  return node.property?.type === "Identifier" ? node.property.name : null;
}

function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    if (Array.isArray(value)) value.forEach((item) => walkAst(item, visit));
    else if (value && typeof value === "object") walkAst(value, visit);
  }
}

function isModuleRequire(node, moduleName, requireBindingSafe = true) {
  return requireBindingSafe
    && node?.type === "CallExpression"
    && node.callee?.type === "Identifier"
    && node.callee.name === "require"
    && staticString(node.arguments?.[0]) === moduleName;
}

function isMongooseImport(node, requireBindingSafe) {
  return isModuleRequire(node, "mongoose", requireBindingSafe);
}

function bindingNames(node, names = []) {
  if (!node) return names;
  if (node.type === "TSParameterProperty") bindingNames(node.parameter, names);
  else if (node.type === "Identifier") names.push(node.name);
  else if (node.type === "RestElement" || node.type === "AssignmentPattern") bindingNames(node.argument || node.left, names);
  else if (node.type === "ObjectPattern") {
    for (const property of node.properties || []) bindingNames(property.type === "RestElement" ? property : property.value, names);
  } else if (node.type === "ArrayPattern") {
    for (const element of node.elements || []) bindingNames(element, names);
  }
  return names;
}

function rootIdentifier(node) {
  let current = node;
  while (current?.type === "MemberExpression") current = current.object;
  return current?.type === "Identifier" ? current.name : null;
}

function assignmentTargetNames(node) {
  const names = bindingNames(node);
  if (names.length > 0) return names;
  const root = rootIdentifier(node);
  return root ? [root] : [];
}

function staticPropertyName(node) {
  if (node?.type === "Identifier") return node.name;
  return staticString(node);
}

function collectAliasPairs(pattern, value, pairs = []) {
  if (!pattern || !value) return pairs;
  if (pattern.type === "AssignmentPattern") return collectAliasPairs(pattern.left, value, pairs);
  if (pattern.type === "RestElement") return pairs;
  if (pattern.type === "Identifier" && value.type === "Identifier") {
    pairs.push([pattern.name, value.name]);
    return pairs;
  }
  if (pattern.type === "ObjectPattern" && value.type === "ObjectExpression") {
    for (const property of pattern.properties || []) {
      if (property.type === "RestElement" || property.computed) continue;
      const key = staticPropertyName(property.key);
      if (!key) continue;
      const source = value.properties?.find((candidate) => !candidate.computed
        && staticPropertyName(candidate.key) === key
        && candidate.value);
      if (source) collectAliasPairs(property.value, source.value, pairs);
    }
  }
  if (pattern.type === "ArrayPattern" && value.type === "ArrayExpression") {
    for (const [index, element] of (pattern.elements || []).entries()) {
      if (element && value.elements?.[index]) collectAliasPairs(element, value.elements[index], pairs);
    }
  }
  return pairs;
}

function collectDirectAliases(ast, bindings, aliasToCanonical, recognizedDeclarations = null) {
  let changed = true;
  while (changed) {
    changed = false;
    walkAst(ast, (node) => {
      if (node.type !== "VariableDeclarator") return;
      for (const [alias, source] of collectAliasPairs(node.id, node.init)) {
        if (!bindings.has(source) || bindings.has(alias)) continue;
        bindings.add(alias);
        aliasToCanonical.set(alias, aliasToCanonical.get(source) || source);
        recognizedDeclarations?.add(node);
        changed = true;
      }
    });
  }
}

function mutationTarget(node) {
  if (node?.type === "UnaryExpression" && node.operator === "delete") return node.argument;
  if (node?.type !== "CallExpression"
    || node.callee?.type !== "MemberExpression"
    || node.callee.computed
    || node.callee.object?.type !== "Identifier"
    || node.callee.property?.type !== "Identifier") return null;
  const objectName = node.callee.object.name;
  const methodName = node.callee.property.name;
  if (objectName === "Object" && ["assign", "defineProperty"].includes(methodName)) return node.arguments?.[0] || null;
  if (objectName === "Reflect" && methodName === "set") return node.arguments?.[0] || null;
  return null;
}

function invalidateAssignmentTarget(target, bindings, invalidated, aliasToCanonical = null) {
  if (!target || target.type === "VariableDeclaration") return;
  const names = assignmentTargetNames(target);
  if (names.length > 0) {
    for (const name of names) {
      if (!bindings.has(name)) continue;
      invalidated.add(name);
      const canonical = aliasToCanonical?.get(name);
      if (canonical) invalidated.add(canonical);
    }
    return;
  }
  if (target.type !== "MemberExpression") {
    for (const name of bindings) invalidated.add(name);
  }
}

function hasUnsafeBinding(ast, bindingName) {
  const trackedBindings = new Set([bindingName]);
  const aliasToCanonical = new Map([[bindingName, bindingName]]);
  collectDirectAliases(ast, trackedBindings, aliasToCanonical);
  let unsafe = false;
  walkAst(ast, (node) => {
    if (unsafe) return;
    if (FUNCTION_SCOPE_NODE_TYPES.has(node.type)) {
      if (node.id?.type === "Identifier" && node.id.name === bindingName) unsafe = true;
      for (const parameter of node.params || []) {
        if (bindingNames(parameter).includes(bindingName)) unsafe = true;
      }
    }
    if (["ClassDeclaration", "ClassExpression"].includes(node.type)
      && node.id?.type === "Identifier" && node.id.name === bindingName) unsafe = true;
    if (node.type === "CatchClause" && bindingNames(node.param).includes(bindingName)) unsafe = true;
    if (node.type === "VariableDeclarator" && bindingNames(node.id).includes(bindingName)) unsafe = true;
    if (node.type === "ImportDeclaration" && (node.specifiers || []).some((specifier) => specifier.local?.name === bindingName)) unsafe = true;
    if (node.type === "AssignmentExpression" && assignmentTargetNames(node.left).some((name) => trackedBindings.has(name))) unsafe = true;
    if (node.type === "UpdateExpression" && node.argument?.type === "Identifier" && trackedBindings.has(node.argument.name)) unsafe = true;
    if (["ForInStatement", "ForOfStatement"].includes(node.type)
      && node.left?.type !== "VariableDeclaration"
      && assignmentTargetNames(node.left).some((name) => trackedBindings.has(name))) unsafe = true;
    const mutationTargetNode = mutationTarget(node);
    if (mutationTargetNode && assignmentTargetNames(mutationTargetNode).some((name) => trackedBindings.has(name))) unsafe = true;
  });
  return unsafe;
}

function topLevelNodes(ast) {
  return Array.isArray(ast?.program?.body) ? ast.program.body : [];
}

function removeInvalidatedBindings(ast, bindings, recognizedDeclarations, aliasToCanonical = new Map()) {
  const invalidated = new Set();
  walkAst(ast, (node) => {
    if (node.type === "AssignmentExpression") {
      invalidateAssignmentTarget(node.left, bindings, invalidated, aliasToCanonical);
    }
    const mutationTargetNode = mutationTarget(node);
    if (mutationTargetNode) invalidateAssignmentTarget(mutationTargetNode, bindings, invalidated, aliasToCanonical);
    if (["ForInStatement", "ForOfStatement"].includes(node.type)) {
      invalidateAssignmentTarget(node.left, bindings, invalidated, aliasToCanonical);
    }
    if (node.type === "UpdateExpression" && node.argument?.type === "Identifier" && bindings.has(node.argument.name)) {
      invalidated.add(node.argument.name);
    }
    if (FUNCTION_SCOPE_NODE_TYPES.has(node.type)) {
      for (const parameter of node.params || []) {
        for (const name of bindingNames(parameter)) if (bindings.has(name)) invalidated.add(name);
      }
    }
    if (node.type === "CatchClause") {
      for (const name of bindingNames(node.param)) if (bindings.has(name)) invalidated.add(name);
    }
    if (["ClassDeclaration", "ClassExpression"].includes(node.type)
      && node.id?.type === "Identifier" && bindings.has(node.id.name)) {
      invalidated.add(node.id.name);
    }
    if (node.type === "VariableDeclarator" && !recognizedDeclarations.has(node)) {
      for (const name of bindingNames(node.id)) if (bindings.has(name)) invalidated.add(name);
    }
  });
  for (const name of invalidated) bindings.delete(name);
  for (const [alias, canonical] of aliasToCanonical) {
    if (!bindings.has(canonical)) bindings.delete(alias);
  }
}

function collectMongooseAliases(ast, requireBindingSafe) {
  const aliases = new Set();
  const recognizedDeclarations = new WeakSet();
  const aliasToCanonical = new Map();
  for (const node of topLevelNodes(ast)) {
    if (node.type === "ImportDeclaration" && staticString(node.source) === "mongoose") {
      for (const specifier of node.specifiers || []) {
        if (["ImportDefaultSpecifier", "ImportNamespaceSpecifier"].includes(specifier.type)
          && specifier.local?.type === "Identifier") aliases.add(specifier.local.name);
      }
    }
    if (node.type === "VariableDeclaration") {
      for (const declaration of node.declarations || []) {
        if (declaration.id?.type === "Identifier" && isMongooseImport(declaration.init, requireBindingSafe)) {
          aliases.add(declaration.id.name);
          recognizedDeclarations.add(declaration);
        }
      }
    }
  }
  for (const alias of aliases) aliasToCanonical.set(alias, alias);
  collectDirectAliases(ast, aliases, aliasToCanonical, recognizedDeclarations);
  removeInvalidatedBindings(ast, aliases, recognizedDeclarations, aliasToCanonical);
  return aliases;
}

function collectExpressFactoryBindings(ast, requireBindingSafe) {
  const expressFactories = new Set();
  const recognizedFactoryDeclarations = new WeakSet();
  for (const node of topLevelNodes(ast)) {
    if (node.type === "ImportDeclaration" && staticString(node.source) === "express") {
      for (const specifier of node.specifiers || []) {
        if (["ImportDefaultSpecifier", "ImportNamespaceSpecifier"].includes(specifier.type)
          && specifier.local?.type === "Identifier") expressFactories.add(specifier.local.name);
      }
    }
    if (node.type !== "VariableDeclaration") continue;
    for (const declaration of node.declarations || []) {
      if (declaration.id?.type !== "Identifier") continue;
      if (isModuleRequire(declaration.init, "express", requireBindingSafe)) {
        expressFactories.add(declaration.id.name);
        recognizedFactoryDeclarations.add(declaration);
      }
    }
  }
  removeInvalidatedBindings(ast, expressFactories, recognizedFactoryDeclarations);
  return expressFactories;
}

function collectExpressAppBindings(ast, requireBindingSafe) {
  const expressFactories = collectExpressFactoryBindings(ast, requireBindingSafe);
  const appBindings = new Set();
  const recognizedAppDeclarations = new WeakSet();
  for (const node of topLevelNodes(ast)) {
    if (node.type !== "VariableDeclaration") continue;
    for (const declaration of node.declarations || []) {
      if (declaration.id?.type !== "Identifier") continue;
      const init = declaration.init;
      const isFactoryCall = init?.type === "CallExpression"
        && ((init.callee?.type === "Identifier" && expressFactories.has(init.callee.name))
          || isModuleRequire(init.callee, "express", requireBindingSafe));
      if (isFactoryCall) {
        appBindings.add(declaration.id.name);
        recognizedAppDeclarations.add(declaration);
      }
    }
  }
  const aliasToCanonical = new Map();
  for (const binding of appBindings) aliasToCanonical.set(binding, binding);
  collectDirectAliases(ast, appBindings, aliasToCanonical, recognizedAppDeclarations);
  removeInvalidatedBindings(ast, appBindings, recognizedAppDeclarations, aliasToCanonical);
  return appBindings;
}

function collectExpressRouterBindings(ast, requireBindingSafe) {
  const expressFactories = collectExpressFactoryBindings(ast, requireBindingSafe);
  const routerBindings = new Set();
  const recognizedRouterDeclarations = new WeakSet();
  for (const node of topLevelNodes(ast)) {
    if (node.type !== "VariableDeclaration") continue;
    for (const declaration of node.declarations || []) {
      if (declaration.id?.type !== "Identifier") continue;
      const callee = declaration.init?.type === "CallExpression" ? declaration.init.callee : null;
      const isRouterCall = callee?.type === "MemberExpression"
        && !callee.computed
        && callee.property?.type === "Identifier"
        && callee.property.name === "Router"
        && ((callee.object?.type === "Identifier" && expressFactories.has(callee.object.name))
          || isModuleRequire(callee.object, "express", requireBindingSafe));
      if (!isRouterCall) continue;
      routerBindings.add(declaration.id.name);
      recognizedRouterDeclarations.add(declaration);
    }
  }
  const aliasToCanonical = new Map();
  for (const binding of routerBindings) aliasToCanonical.set(binding, binding);
  collectDirectAliases(ast, routerBindings, aliasToCanonical, recognizedRouterDeclarations);
  removeInvalidatedBindings(ast, routerBindings, recognizedRouterDeclarations, aliasToCanonical);
  return routerBindings;
}

function collectDirectExportedExpressBindings(ast, requireBindingSafe) {
  const expressFactories = collectExpressFactoryBindings(ast, requireBindingSafe);
  const appBindings = new Set();
  const routerBindings = new Set();
  const recognizedAppDeclarations = new WeakSet();
  const recognizedRouterDeclarations = new WeakSet();
  for (const node of topLevelNodes(ast)) {
    const declarationNode = node.type === "ExportNamedDeclaration" ? node.declaration : null;
    if (declarationNode?.type !== "VariableDeclaration") continue;
    for (const declaration of declarationNode.declarations || []) {
      if (declaration.id?.type !== "Identifier" || declaration.init?.type !== "CallExpression") continue;
      const callee = declaration.init.callee;
      const isAppCall = (callee?.type === "Identifier" && expressFactories.has(callee.name))
        || isModuleRequire(callee, "express", requireBindingSafe);
      const isRouterCall = callee?.type === "MemberExpression"
        && !callee.computed
        && callee.property?.type === "Identifier"
        && callee.property.name === "Router"
        && ((callee.object?.type === "Identifier" && expressFactories.has(callee.object.name))
          || isModuleRequire(callee.object, "express", requireBindingSafe));
      if (isAppCall) {
        appBindings.add(declaration.id.name);
        recognizedAppDeclarations.add(declaration);
      } else if (isRouterCall) {
        routerBindings.add(declaration.id.name);
        recognizedRouterDeclarations.add(declaration);
      }
    }
  }
  removeInvalidatedBindings(ast, appBindings, recognizedAppDeclarations);
  removeInvalidatedBindings(ast, routerBindings, recognizedRouterDeclarations);
  return { appBindings, routerBindings };
}

const BACKEND_MODULE_EXTENSIONS = Object.freeze([".js", ".mjs", ".cjs", ".ts"]);
const CONDITIONAL_NODE_TYPES = new Set([
  "IfStatement",
  "ConditionalExpression",
  "LogicalExpression",
  "SwitchCase",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "TryStatement",
]);

function walkAstWithAncestors(node, ancestors, visit) {
  if (!node || typeof node !== "object") return;
  visit(node, ancestors);
  const nextAncestors = [...ancestors, node];
  for (const [key, value] of Object.entries(node)) {
    if (["loc", "start", "end"].includes(key)) continue;
    if (Array.isArray(value)) value.forEach((item) => walkAstWithAncestors(item, nextAncestors, visit));
    else if (value && typeof value === "object") walkAstWithAncestors(value, nextAncestors, visit);
  }
}

function isTopLevelExpressionCall(ancestors) {
  const parent = ancestors.at(-1);
  const grandparent = ancestors.at(-2);
  return parent?.type === "ExpressionStatement" && grandparent?.type === "Program";
}

// Header-only middleware can neither dispatch requests nor terminate them.
function setsHeadersAndContinues(handler) {
  if (!["ArrowFunctionExpression", "FunctionExpression"].includes(handler?.type)
    || handler.params.length !== 3 || handler.params.some((p) => p.type !== "Identifier")
    || handler.body.type !== "BlockStatement") return false;
  const statements = handler.body.body;
  const last = statements.at(-1)?.expression;
  return statements.length > 1 && last?.type === "CallExpression"
    && last.callee.name === handler.params[2].name && last.arguments.length === 0
    && statements.slice(0, -1).every(({ expression: call }) => call?.type === "CallExpression"
      && memberName(call.callee) === "setHeader" && call.callee.object.name === handler.params[1].name
      && call.arguments.length === 2 && call.arguments.every((arg) => staticString(arg) !== null));
}

// Ignore only explicit HTML document fallbacks outside /api. They never
// count as evidence for a requested JSON endpoint.
function servesClientDocument(node) {
  const [path, handler] = node.arguments;
  if (node.arguments.length !== 2 || path?.type !== "RegExpLiteral" || path.flags
    || !["FunctionExpression", "ArrowFunctionExpression"].includes(handler?.type)) return false;
  const pattern = path.pattern.replaceAll("\\/", "/");
  const pages = /^\^\/\(\?:([a-zA-Z0-9_|-]+)\)\??\/\?\$/.exec(pattern);
  if (!pages || pages[1].split("|").some((page) => !page || page.toLowerCase() === "api")) return false;
  const body = handler.body;
  const call = body.type === "BlockStatement" && body.body.length === 1
    ? body.body[0].expression || body.body[0].argument : body;
  return call?.type === "CallExpression" && memberName(call.callee) === "sendFile"
    && handler.params[1]?.type === "Identifier" && call.callee.object.name === handler.params[1].name;
}

function hasConditionalAncestor(ancestors) {
  return ancestors.some((node) => CONDITIONAL_NODE_TYPES.has(node.type));
}

function hasFunctionScopeAncestor(ancestors) {
  return ancestors.some((node) => FUNCTION_SCOPE_NODE_TYPES.has(node.type));
}

function isGlobalRouteCompositionAmbiguity(item) {
  return item?.reason === "unsupported_side_effect_import"
    || item?.reason === "unsupported_dynamic_local_import"
    || (item?.reason === "unsupported_reexport" && item.specifier?.startsWith("."));
}

function isSupportedRoutePath(value) {
  return typeof value === "string" && value.startsWith("/") && !/[?*()[\]]/.test(value);
}

function composeRoutePath(prefix, routePath) {
  if (!prefix || prefix === "/") return routePath;
  if (prefix.endsWith("/") && routePath.startsWith("/")) return `${prefix}${routePath.slice(1)}`;
  if (!prefix.endsWith("/") && !routePath.startsWith("/")) return `${prefix}/${routePath}`;
  return `${prefix}${routePath}`;
}

function exportedName(node) {
  if (node?.type === "Identifier") return node.name;
  return staticString(node);
}

function cjsExportTarget(node) {
  if (node?.type !== "MemberExpression" || node.computed) return null;
  if (node.object?.type === "Identifier" && node.object.name === "module"
    && node.property?.type === "Identifier" && node.property.name === "exports") {
    return { kind: "default", name: "default" };
  }
  if (node.object?.type === "Identifier" && node.object.name === "exports"
    && node.property?.type === "Identifier") {
    return { kind: "named", name: node.property.name };
  }
  if (node.object?.type === "MemberExpression" && !node.object.computed
    && node.object.object?.type === "Identifier" && node.object.object.name === "module"
    && node.object.property?.type === "Identifier" && node.object.property.name === "exports"
    && node.property?.type === "Identifier") {
    return { kind: "named", name: node.property.name };
  }
  return null;
}

function addBindingReference(target, name, value) {
  if (!name || !value) return;
  const references = target.get(name) || [];
  references.push(value);
  target.set(name, references);
}

function collectModuleMetadata(filePath, ast, requireBindingSafe) {
  const appBindings = collectExpressAppBindings(ast, requireBindingSafe);
  const routerBindings = collectExpressRouterBindings(ast, requireBindingSafe);
  const exportedBindings = collectDirectExportedExpressBindings(ast, requireBindingSafe);
  for (const binding of exportedBindings.appBindings) appBindings.add(binding);
  for (const binding of exportedBindings.routerBindings) routerBindings.add(binding);
  const expressFactories = collectExpressFactoryBindings(ast, requireBindingSafe);
  const imports = new Map();
  const localValueImports = [];
  const exports = new Map();
  const defaultExports = [];
  const routes = [];
  const mounts = [];
  const ambiguities = [];
  const listenBindings = [];
  const trackedLocalRequireCalls = new Set();

  const recordImport = (localName, reference) => {
    const trackedReference = {
      ...reference,
      localName,
      usedForRouteOwnership: false,
    };
    addBindingReference(imports, localName, trackedReference);
    localValueImports.push(trackedReference);
  };
  const recordExport = (name, localName) => {
    if (name === "default") defaultExports.push(localName);
    else addBindingReference(exports, name, localName);
  };

  for (const node of topLevelNodes(ast)) {
    if (node.type === "ImportDeclaration") {
      const source = staticString(node.source);
      if (!source?.startsWith(".")) continue;
      if (!(node.specifiers || []).length) {
        ambiguities.push({ filePath, reason: "unsupported_side_effect_import", specifier: source });
        continue;
      }
      for (const specifier of node.specifiers || []) {
        if (specifier.local?.type !== "Identifier") continue;
        if (specifier.type === "ImportDefaultSpecifier") {
          recordImport(specifier.local.name, { source, exportKind: "default", exportName: "default" });
        } else if (specifier.type === "ImportSpecifier") {
          recordImport(specifier.local.name, {
            source,
            exportKind: "named",
            exportName: exportedName(specifier.imported),
          });
        } else {
          recordImport(specifier.local.name, { source, exportKind: "unsupported", exportName: null });
        }
      }
      continue;
    }

    if (node.type === "ExportAllDeclaration"
      || (node.type === "ExportNamedDeclaration" && node.source)) {
      ambiguities.push({ filePath, reason: "unsupported_reexport", specifier: staticString(node.source) });
      continue;
    }
    if (node.type === "ExportDefaultDeclaration") {
      if (node.declaration?.type === "Identifier") recordExport("default", node.declaration.name);
      else ambiguities.push({ filePath, reason: "unsupported_default_export" });
      continue;
    }
    if (node.type === "ExportNamedDeclaration") {
      if (node.declaration?.type === "VariableDeclaration") {
        for (const declaration of node.declaration.declarations || []) {
          if (declaration.id?.type === "Identifier") recordExport(declaration.id.name, declaration.id.name);
        }
      } else if (node.declaration?.id?.type === "Identifier") {
        recordExport(node.declaration.id.name, node.declaration.id.name);
      }
      for (const specifier of node.specifiers || []) {
        if (specifier.local?.type === "Identifier") recordExport(exportedName(specifier.exported), specifier.local.name);
      }
    }

    if (node.type === "VariableDeclaration") {
      for (const declaration of node.declarations || []) {
        const init = declaration.init;
        let source = null;
        let exportKind = "default";
        let exportName = "default";
        let requireCall = null;
        if (isModuleRequire(init, staticString(init?.arguments?.[0]), requireBindingSafe)) {
          source = staticString(init.arguments[0]);
          requireCall = init;
        } else if (init?.type === "MemberExpression" && !init.computed
          && isModuleRequire(init.object, staticString(init.object?.arguments?.[0]), requireBindingSafe)) {
          source = staticString(init.object.arguments[0]);
          exportKind = "named";
          exportName = exportedName(init.property);
          requireCall = init.object;
        }
        if (!source?.startsWith(".")) continue;
        if (Number.isInteger(requireCall?.start)) trackedLocalRequireCalls.add(requireCall.start);
        if (declaration.id?.type === "Identifier") {
          recordImport(declaration.id.name, { source, exportKind, exportName });
        } else if (declaration.id?.type === "ObjectPattern" && exportKind === "default") {
          for (const property of declaration.id.properties || []) {
            if (property.type !== "ObjectProperty" || property.computed || property.value?.type !== "Identifier") continue;
            recordImport(property.value.name, {
              source,
              exportKind: "named",
              exportName: exportedName(property.key),
            });
          }
        }
      }
    }

    if (node.type === "ExpressionStatement" && node.expression?.type === "AssignmentExpression"
      && node.expression.operator === "=") {
      const target = cjsExportTarget(node.expression.left);
      if (target) {
        if (node.expression.right?.type === "Identifier") recordExport(target.name, node.expression.right.name);
        else ambiguities.push({ filePath, reason: "unsupported_commonjs_export" });
      } else if (node.expression.type === "AssignmentExpression") {
        const call = node.expression;
        if (call.right?.type === "CallExpression" && isModuleRequire(call.right, staticString(call.right.arguments?.[0]), requireBindingSafe)
          && staticString(call.right.arguments?.[0])?.startsWith(".")) {
          ambiguities.push({ filePath, reason: "unsupported_side_effect_import", specifier: staticString(call.right.arguments[0]) });
        }
      }
    }
    if (node.type === "ExpressionStatement" && isModuleRequire(node.expression, staticString(node.expression?.arguments?.[0]), requireBindingSafe)
      && staticString(node.expression?.arguments?.[0])?.startsWith(".")) {
      ambiguities.push({ filePath, reason: "unsupported_side_effect_import", specifier: staticString(node.expression.arguments[0]) });
    }
  }

  walkAstWithAncestors(ast.program, [], (node, ancestors) => {
    if (node.type === "ImportExpression") {
      const specifier = staticString(node.source);
      if (specifier?.startsWith(".") && !hasFunctionScopeAncestor(ancestors)) {
        ambiguities.push({ filePath, reason: "unsupported_dynamic_local_import", specifier });
      }
      return;
    }
    if (node.type !== "CallExpression") return;
    if (node.callee?.type === "Import") {
      const specifier = staticString(node.arguments?.[0]);
      if (specifier?.startsWith(".") && !hasFunctionScopeAncestor(ancestors)) {
        ambiguities.push({ filePath, reason: "unsupported_dynamic_local_import", specifier });
      }
      return;
    }
    const requiredSpecifier = staticString(node.arguments?.[0]);
    if (isModuleRequire(node, requiredSpecifier, requireBindingSafe)
      && requiredSpecifier?.startsWith(".")
      && !hasFunctionScopeAncestor(ancestors)
      && !trackedLocalRequireCalls.has(node.start)) {
      const usedForRouteOwnership = mounts.some((mount) => mount.target === node
        || (mount.target?.type === "MemberExpression" && mount.target.object === node));
      localValueImports.push({
        source: requiredSpecifier,
        localName: null,
        usedForRouteOwnership,
      });
    }
    if (node.callee?.type !== "MemberExpression") {
      if (!hasFunctionScopeAncestor(ancestors)) {
        for (const argument of node.arguments || []) {
          if (argument?.type !== "Identifier") continue;
          if (!appBindings.has(argument.name) && !routerBindings.has(argument.name)) continue;
          ambiguities.push({ filePath, reason: "unsupported_route_registration_call", ownerBinding: argument.name });
        }
      }
      return;
    }
    const ownerBinding = node.callee.object?.type === "Identifier" ? node.callee.object.name : null;
    const method = memberName(node.callee);
    if (method === "listen" && ownerBinding && isTopLevelExpressionCall(ancestors)) {
      listenBindings.push(ownerBinding);
      return;
    }
    const ownerKind = appBindings.has(ownerBinding) ? "app" : routerBindings.has(ownerBinding) ? "router" : null;
    if (!ownerKind) {
      if (!hasFunctionScopeAncestor(ancestors)) {
        for (const argument of node.arguments || []) {
          if (argument?.type !== "Identifier") continue;
          if (!appBindings.has(argument.name) && !routerBindings.has(argument.name)) continue;
          ambiguities.push({ filePath, reason: "unsupported_route_registration_call", ownerBinding: argument.name });
        }
      }
      return;
    }
    if (node.callee.computed) {
      ambiguities.push({ filePath, reason: "dynamic_route_method", ownerBinding });
      return;
    }

    const httpMethod = typeof method === "string" ? method.toUpperCase() : null;
    if (method === "get" && servesClientDocument(node)) return;
    if (method === method?.toLowerCase() && HTTP_METHODS.has(httpMethod)) {
      if (!isTopLevelExpressionCall(ancestors)) {
        ambiguities.push({
          filePath,
          reason: hasConditionalAncestor(ancestors) ? "conditional_route_declaration" : "unsupported_route_declaration_context",
          ownerBinding,
        });
        return;
      }
      const paths = node.arguments[0];
      if (paths?.type === "ArrayExpression" && paths.elements.length && node.arguments.length >= 2
        && paths.elements.every((item) => isSupportedRoutePath(staticString(item)))) {
        for (const item of paths.elements) {
          routes.push({ ownerBinding, ownerKind, method: httpMethod, path: staticString(item), routeFile: filePath });
        }
        return;
      }
      const routePath = staticString(node.arguments?.[0]);
      if (!isSupportedRoutePath(routePath) || node.arguments.length < 2) {
        ambiguities.push({ filePath, reason: routePath === null ? "dynamic_route_path" : "unsupported_route_path", ownerBinding });
        return;
      }
      routes.push({ ownerBinding, ownerKind, method: httpMethod, path: routePath, routeFile: filePath });
      return;
    }

    if (method === "route" || ["all", "head", "options"].includes(method)) {
      ambiguities.push({
        filePath,
        reason: method === "route" ? "unsupported_router_indirection" : "unsupported_route_method",
        ownerBinding,
      });
      return;
    }

    if (method !== "use") return;
    const middleware = node.arguments[0];
    if (node.arguments.length === 1 && middleware?.type === "CallExpression"
      && middleware.callee.type === "MemberExpression" && !middleware.callee.computed
      && expressFactories.has(middleware.callee.object.name) && memberName(middleware.callee) === "static") return;
    if ((node.arguments.length === 1 || (node.arguments.length === 2 && isSupportedRoutePath(staticString(middleware))))
      && setsHeadersAndContinues(node.arguments.at(-1))) return;
    if (!isTopLevelExpressionCall(ancestors)) {
      ambiguities.push({
        filePath,
        reason: hasConditionalAncestor(ancestors) ? "conditional_router_mount" : "unsupported_router_mount_context",
        ownerBinding,
        mountPrefix: null,
      });
      return;
    }

    const firstPath = staticString(node.arguments?.[0]);
    if (firstPath !== null) {
      if (node.arguments.length !== 2 || !isSupportedRoutePath(firstPath)) {
        ambiguities.push({ filePath, reason: "unsupported_router_mount", ownerBinding, mountPrefix: firstPath });
        return;
      }
      mounts.push({ ownerBinding, ownerKind, prefix: firstPath, target: node.arguments[1], filePath });
      return;
    }

    const target = node.arguments?.[0];
    const isExpressBuiltinMiddleware = target?.type === "CallExpression"
      && target.callee?.type === "MemberExpression"
      && !target.callee.computed
      && target.callee.object?.type === "Identifier"
      && expressFactories.has(target.callee.object.name)
      && ["json", "urlencoded", "static"].includes(memberName(target.callee));
    if (isExpressBuiltinMiddleware) return;
    if (node.arguments.length === 1) {
      mounts.push({ ownerBinding, ownerKind, prefix: "/", target, filePath });
      return;
    }
    ambiguities.push({
      filePath,
      reason: node.arguments.length >= 2 ? "dynamic_router_mount" : "unsupported_router_mount",
      ownerBinding,
      mountPrefix: null,
    });
  });

  return {
    filePath,
    appBindings,
    routerBindings,
    imports,
    localValueImports,
    exports,
    defaultExports,
    routes,
    mounts,
    ambiguities,
    listenBindings,
    // Named Express error handlers and explicit 404 forwarding functions
    // do not declare router mounts.
    errorHandlers: new Set(topLevelNodes(ast).flatMap((statement) => {
      const fn = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (fn?.type !== "FunctionDeclaration" || !fn.id || !fn.params.every((p) => p.type === "Identifier")) return [];
      const last = fn.body.body.at(-1);
      const call = last?.expression;
      const forward404 = fn.params.length === 3 && fn.body.body.length === 1
        && call?.type === "CallExpression" && call.callee.name === fn.params[2].name
        && call.arguments[0]?.type === "NewExpression" && call.arguments[0].arguments[0]?.value === 404;
      const terminal = last?.type === "ReturnStatement" ? last.argument : last?.expression;
      const response = terminal?.callee?.object;
      const sendsError = fn.params.length === 4 && terminal?.type === "CallExpression"
        && memberName(terminal.callee) === "json" && response?.type === "CallExpression"
        && memberName(response.callee) === "status" && response.callee.object.name === fn.params[2].name;
      return forward404 || sendsError ? [fn.id.name] : [];
    })),
    requireBindingSafe,
  };
}

function collectBackendRouteFacts({ files = [], backendEntrypoint = null } = {}) {
  const routes = [];
  const ambiguities = [];
  const ambiguityKeys = new Set();
  const absenceDiagnostics = [];
  const absenceDiagnosticKeys = new Set();
  const addAmbiguity = (item) => {
    if (!item || typeof item.reason !== "string" || ambiguities.length >= MAX_DIAGNOSTICS) return;
    const normalized = {
      filePath: typeof item.filePath === "string" ? item.filePath.slice(0, 180) : null,
      reason: item.reason.slice(0, 96),
      ...(typeof item.specifier === "string" ? { specifier: item.specifier.slice(0, 180) } : {}),
      ...(typeof item.binding === "string" ? { binding: item.binding.slice(0, 96) } : {}),
      ...(typeof item.ownerBinding === "string" ? { ownerBinding: item.ownerBinding.slice(0, 96) } : {}),
      ...(Object.prototype.hasOwnProperty.call(item, "mountPrefix")
        ? { mountPrefix: typeof item.mountPrefix === "string" ? item.mountPrefix.slice(0, 180) : null }
        : {}),
    };
    const key = JSON.stringify(normalized);
    if (ambiguityKeys.has(key)) return;
    ambiguityKeys.add(key);
    ambiguities.push(normalized);
  };
  const addAbsenceDiagnostic = (item) => {
    if (!item || typeof item.reason !== "string" || absenceDiagnostics.length >= MAX_DIAGNOSTICS) return;
    const normalized = {
      filePath: typeof item.filePath === "string" ? item.filePath.slice(0, 180) : null,
      reason: item.reason.slice(0, 96),
      ...(typeof item.specifier === "string" ? { specifier: item.specifier.slice(0, 180) } : {}),
      ...(typeof item.binding === "string" ? { binding: item.binding.slice(0, 96) } : {}),
    };
    const key = JSON.stringify(normalized);
    if (absenceDiagnosticKeys.has(key)) return;
    absenceDiagnosticKeys.add(key);
    absenceDiagnostics.push(normalized);
  };

  const byPath = new Map();
  const byLowerPath = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.path !== "string" || !file.path.startsWith("backend/") || typeof file.content !== "string") continue;
    const lowerPath = file.path.toLowerCase();
    if (byLowerPath.has(lowerPath)) {
      addAmbiguity({ filePath: file.path, reason: "ambiguous_backend_file_path" });
      continue;
    }
    byPath.set(file.path, file);
    byLowerPath.set(lowerPath, file.path);
  }

  const entrypoint = typeof backendEntrypoint === "string" ? backendEntrypoint.trim() : "";
  if (!entrypoint || !entrypoint.startsWith("backend/") || !byPath.has(entrypoint)) {
    addAmbiguity({ filePath: entrypoint || null, reason: entrypoint ? "backend_entrypoint_missing" : "backend_entrypoint_invalid" });
    return { routes, ambiguities, complete: false, absenceComplete: false, absenceDiagnostics };
  }

  const metadataByPath = new Map();
  const loadMetadata = (filePath) => {
    if (metadataByPath.has(filePath)) return metadataByPath.get(filePath);
    const file = byPath.get(filePath);
    if (!file) return null;
    const ast = parseBackendSource(file.content);
    if (!ast) {
      addAmbiguity({ filePath, reason: "backend_source_parse_failure" });
      metadataByPath.set(filePath, null);
      return null;
    }
    const metadata = collectModuleMetadata(filePath, ast, !hasUnsafeBinding(ast, "require"));
    metadataByPath.set(filePath, metadata);
    return metadata;
  };

  const resolveModulePath = (fromPath, specifier) => {
    if (typeof specifier !== "string" || !specifier.startsWith(".")) return { status: "unsupported" };
    const basePath = path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), specifier));
    if (!basePath.startsWith("backend/")) return { status: "unsupported" };
    const candidates = path.posix.extname(basePath)
      ? [basePath]
      : [
        ...BACKEND_MODULE_EXTENSIONS.map((extension) => `${basePath}${extension}`),
        ...BACKEND_MODULE_EXTENSIONS.map((extension) => path.posix.join(basePath, `index${extension}`)),
      ];
    const matches = candidates.filter((candidate) => byPath.has(candidate));
    if (matches.length === 1) return { status: "resolved", filePath: matches[0] };
    return { status: matches.length > 1 ? "ambiguous" : "missing" };
  };

  const resolutionStack = new Set();
  const resolveLocalBinding = (filePath, bindingName) => {
    const resolutionKey = `${filePath}:${bindingName}`;
    if (resolutionStack.has(resolutionKey)) return { status: "ambiguous", reason: "router_binding_cycle", filePath };
    const metadata = loadMetadata(filePath);
    if (!metadata) return { status: "ambiguous", reason: "backend_source_parse_failure", filePath };
    if (metadata.appBindings.has(bindingName)) return { status: "resolved", kind: "app", filePath, bindingName };
    if (metadata.routerBindings.has(bindingName)) return { status: "resolved", kind: "router", filePath, bindingName };

    if (metadata.errorHandlers.has(bindingName)) return { status: "resolved", kind: "error-handler", filePath, bindingName };
    const references = metadata.imports.get(bindingName) || [];
    if (references.length !== 1) {
      return {
        status: "ambiguous",
        reason: references.length > 1 ? "ambiguous_router_import" : "unresolved_router_binding",
        filePath,
      };
    }
    const reference = references[0];
    if (reference.exportKind === "unsupported") {
      return { status: "ambiguous", reason: "unsupported_router_import", filePath };
    }
    const resolvedModule = resolveModulePath(filePath, reference.source);
    if (resolvedModule.status !== "resolved") {
      return {
        status: "ambiguous",
        reason: resolvedModule.status === "ambiguous" ? "ambiguous_router_import" : "unresolved_router_import",
        filePath,
      };
    }

    resolutionStack.add(resolutionKey);
    const targetMetadata = loadMetadata(resolvedModule.filePath);
    if (!targetMetadata) {
      resolutionStack.delete(resolutionKey);
      return { status: "ambiguous", reason: "backend_source_parse_failure", filePath: resolvedModule.filePath };
    }
    const exportedBindings = reference.exportKind === "default"
      ? targetMetadata.defaultExports
      : targetMetadata.exports.get(reference.exportName) || [];
    if (exportedBindings.length !== 1) {
      resolutionStack.delete(resolutionKey);
      const hasUnsupportedExport = targetMetadata.ambiguities.some((item) => [
        "unsupported_reexport",
        "unsupported_default_export",
        "unsupported_commonjs_export",
      ].includes(item.reason));
      return {
        status: "ambiguous",
        reason: hasUnsupportedExport
          ? "unsupported_router_export"
          : exportedBindings.length > 1 ? "ambiguous_router_export" : "unresolved_router_export",
        filePath: resolvedModule.filePath,
      };
    }
    const exportedBinding = exportedBindings[0];
    if (targetMetadata.imports.has(exportedBinding)) {
      resolutionStack.delete(resolutionKey);
      return { status: "ambiguous", reason: "unsupported_router_export_indirection", filePath: resolvedModule.filePath };
    }
    const result = resolveLocalBinding(resolvedModule.filePath, exportedBinding);
    if (result.status === "resolved") reference.usedForRouteOwnership = true;
    resolutionStack.delete(resolutionKey);
    return result;
  };

  const resolveMountTarget = (filePath, target) => {
    if (target?.type === "Identifier") return resolveLocalBinding(filePath, target.name);
    let source = null;
    let exportKind = "default";
    let exportName = "default";
    const metadata = loadMetadata(filePath);
    if (isModuleRequire(target, staticString(target?.arguments?.[0]), metadata?.requireBindingSafe)) {
      source = staticString(target.arguments[0]);
    } else if (target?.type === "MemberExpression" && !target.computed
      && isModuleRequire(target.object, staticString(target.object?.arguments?.[0]), metadata?.requireBindingSafe)) {
      source = staticString(target.object.arguments[0]);
      exportKind = "named";
      exportName = exportedName(target.property);
    }
    if (!source?.startsWith(".")) return { status: "ambiguous", reason: "unsupported_router_indirection", filePath };
    const syntheticBinding = `__mount_${routes.length}_${ambiguities.length}`;
    metadata.imports.set(syntheticBinding, [{ source, exportKind, exportName }]);
    const resolved = resolveLocalBinding(filePath, syntheticBinding);
    metadata.imports.delete(syntheticBinding);
    return resolved;
  };

  const routeKeys = new Set();
  const ownerStack = new Set();
  const ownershipFiles = new Set([entrypoint]);
  const visitOwner = (identity, prefix = "", mountFiles = []) => {
    const ownerKey = `${identity.filePath}:${identity.bindingName}`;
    if (ownerStack.has(ownerKey)) {
      addAmbiguity({ filePath: identity.filePath, reason: "router_mount_cycle", binding: identity.bindingName });
      return;
    }
    const metadata = loadMetadata(identity.filePath);
    if (!metadata) return;
    ownershipFiles.add(identity.filePath);
    ownerStack.add(ownerKey);

    for (const item of metadata.ambiguities) {
      if (item.ownerBinding === identity.bindingName || isGlobalRouteCompositionAmbiguity(item)) addAmbiguity(item);
    }
    for (const route of metadata.routes.filter((item) => item.ownerBinding === identity.bindingName)) {
      const composedPath = composeRoutePath(prefix, route.path);
      const fact = {
        method: route.method,
        path: composedPath,
        routeFile: route.routeFile,
        mountFiles: [...mountFiles],
        status: "implemented",
      };
      const key = JSON.stringify(fact);
      if (routeKeys.has(key)) continue;
      if (routes.length >= MAX_ENDPOINTS) {
        addAmbiguity({ filePath: route.routeFile, reason: "route_fact_limit_exceeded" });
        continue;
      }
      routeKeys.add(key);
      routes.push(fact);
    }

    for (const mount of metadata.mounts.filter((item) => item.ownerBinding === identity.bindingName)) {
      const target = resolveMountTarget(identity.filePath, mount.target);
      if (target.status === "resolved" && target.kind === "error-handler") continue;
      if (target.status !== "resolved" || target.kind !== "router") {
        addAmbiguity({
          filePath: target.filePath || mount.filePath,
          reason: target.status === "resolved" ? "unsupported_router_mount_target" : target.reason || "unresolved_router_mount",
          binding: mount.target?.type === "Identifier" ? mount.target.name : undefined,
          ownerBinding: mount.ownerBinding,
          mountPrefix: mount.prefix,
        });
        continue;
      }
      const nextPrefix = composeRoutePath(prefix, mount.prefix);
      const nextMountFiles = mountFiles.includes(mount.filePath) ? mountFiles : [...mountFiles, mount.filePath];
      visitOwner(target, nextPrefix === "/" ? "" : nextPrefix, nextMountFiles);
    }
    ownerStack.delete(ownerKey);
  };

  const entryMetadata = loadMetadata(entrypoint);
  if (!entryMetadata) return { routes, ambiguities, complete: false, absenceComplete: false, absenceDiagnostics };
  for (const item of entryMetadata.ambiguities) {
    if (!item.ownerBinding && isGlobalRouteCompositionAmbiguity(item)) addAmbiguity(item);
  }

  const roots = [];
  const rootKeys = new Set();
  for (const bindingName of entryMetadata.listenBindings) {
    const resolved = resolveLocalBinding(entrypoint, bindingName);
    if (resolved.status === "resolved" && resolved.kind === "app") {
      const key = `${resolved.filePath}:${resolved.bindingName}`;
      if (!rootKeys.has(key)) {
        rootKeys.add(key);
        roots.push(resolved);
      }
    } else {
      addAmbiguity({
        filePath: resolved.filePath || entrypoint,
        reason: resolved.reason || "unresolved_express_app_root",
        binding: bindingName,
      });
    }
  }
  if (!roots.length) {
    for (const bindingName of entryMetadata.appBindings) {
      const key = `${entrypoint}:${bindingName}`;
      if (!rootKeys.has(key)) {
        rootKeys.add(key);
        roots.push({ status: "resolved", kind: "app", filePath: entrypoint, bindingName });
      }
    }
  }

  if (roots.length === 1) visitOwner(roots[0]);
  else addAmbiguity({ filePath: entrypoint, reason: roots.length ? "ambiguous_express_app_root" : "unresolved_express_app_root" });

  for (const filePath of [...ownershipFiles].sort()) {
    const metadata = loadMetadata(filePath);
    if (!metadata) continue;
    for (const reference of metadata.localValueImports || []) {
      if (reference.usedForRouteOwnership) continue;
      addAbsenceDiagnostic({
        filePath,
        reason: "unverified_executable_local_import",
        specifier: reference.source,
        binding: reference.localName,
      });
    }
    for (const item of metadata.ambiguities) {
      if (isGlobalRouteCompositionAmbiguity(item)) addAbsenceDiagnostic(item);
    }
  }

  routes.sort((left, right) => `${left.method} ${left.path} ${left.routeFile} ${left.mountFiles.join("|")}`
    .localeCompare(`${right.method} ${right.path} ${right.routeFile} ${right.mountFiles.join("|")}`));
  ambiguities.sort((left, right) => `${left.filePath || ""} ${left.reason} ${left.binding || ""}`
    .localeCompare(`${right.filePath || ""} ${right.reason} ${right.binding || ""}`));
  absenceDiagnostics.sort((left, right) => `${left.filePath || ""} ${left.reason} ${left.specifier || ""} ${left.binding || ""}`
    .localeCompare(`${right.filePath || ""} ${right.reason} ${right.specifier || ""} ${right.binding || ""}`));
  const complete = ambiguities.length === 0;
  return {
    routes,
    ambiguities,
    complete,
    absenceComplete: complete && absenceDiagnostics.length === 0,
    absenceDiagnostics,
  };
}

function isEmptyStaticResponseHandler(node) {
  if (!node || !["ArrowFunctionExpression", "FunctionExpression"].includes(node.type)
    || node.params?.length !== 2
    || node.params.some((param) => param?.type !== "Identifier")) return false;
  const [requestParam, responseParam] = node.params;
  const body = node.body;
  if (body?.type !== "CallExpression") return false;
  const jsonCall = body.callee;
  const statusCall = jsonCall?.type === "MemberExpression" && !jsonCall.computed
    && jsonCall.property?.type === "Identifier" && jsonCall.property.name === "json"
    ? jsonCall.object
    : null;
  const statusCallee = statusCall?.type === "CallExpression" ? statusCall.callee : null;
  if (!statusCallee || statusCallee.type !== "MemberExpression" || statusCallee.computed
    || statusCallee.object?.type !== "Identifier"
    || statusCallee.object.name !== responseParam.name
    || statusCallee.property?.type !== "Identifier"
    || statusCallee.property.name !== "status"
    || statusCall.arguments?.length !== 1
    || statusCall.arguments[0]?.type !== "NumericLiteral"
    || statusCall.arguments[0].value !== 200
    || body.arguments?.length !== 1
    || body.arguments[0]?.type !== "ObjectExpression"
    || body.arguments[0].properties.length !== 0) return false;
  let usesRequest = false;
  walkAst(node.body, (child) => {
    if (child.type === "Identifier" && child.name === requestParam.name) usesRequest = true;
  });
  return !usesRequest;
}

function staticProcessEnvName(node) {
  if (node?.type !== "MemberExpression" || node.computed || node.property?.type !== "Identifier") return null;
  if (node.object?.type !== "MemberExpression" || node.object.computed || node.object.property?.type !== "Identifier") return null;
  if (node.object.object?.type !== "Identifier" || node.object.object.name !== "process" || node.object.property.name !== "env") return null;
  return node.property.name;
}

function isThrowingGuard(node) {
  if (node?.type === "ThrowStatement") return true;
  return node?.type === "BlockStatement"
    && node.body.length === 1
    && node.body[0].type === "ThrowStatement";
}

// Recognize an optional connection helper that returns an empty string when
// the environment value is absent. Keep optional values out of required env facts.
function guardedMongoUri(node) {
  if (node?.type !== "ConditionalExpression" || node.test?.operator !== "==="
    || node.test.left?.operator !== "typeof" || staticString(node.test.right) !== "string"
    || staticString(node.alternate) !== "") return null;
  const name = staticProcessEnvName(node.test.left.argument);
  const value = node.consequent;
  if (!/^MONGO(?:DB)?_URI$/.test(name) || value?.type !== "CallExpression"
    || memberName(value.callee) !== "trim" || value.arguments.length
    || staticProcessEnvName(value.callee.object) !== name) return null;
  return name;
}

function connectsWithGuardedUri(ast, mongooseAliases) {
  const functions = topLevelNodes(ast).map((node) => node.type === "ExportNamedDeclaration" ? node.declaration : node)
    .filter((node) => node?.type === "FunctionDeclaration" && node.id);
  const readers = new Set(functions.filter((fn) => fn.params.length === 0 && fn.body.body.length === 1
    && fn.body.body[0].type === "ReturnStatement" && guardedMongoUri(fn.body.body[0].argument))
    .map((fn) => fn.id.name));
  if (!readers.size) return false;
  return functions.some((fn) => {
    const statements = fn.body.body;
    return statements.some((statement, index) => {
      if (statement.type !== "VariableDeclaration" || statement.kind !== "const") return false;
      const uri = statement.declarations.find(({ id, init }) => id.type === "Identifier"
        && init?.type === "CallExpression" && readers.has(init.callee.name));
      if (!uri) return false;
      const guard = statements[index + 1];
      if (guard?.type !== "IfStatement" || guard.test.operator !== "!" || guard.test.argument?.name !== uri.id.name
        || guard.consequent.type !== "ReturnStatement" || guard.consequent.argument?.type !== "NullLiteral") return false;
      let connected = false;
      for (const next of statements.slice(index + 2)) {
        walkAst(next, (call) => {
          if (call.type === "CallExpression" && mongooseAliases.has(call.callee.object?.name)
            && memberName(call.callee) === "connect" && call.arguments[0]?.name === uri.id.name) connected = true;
        });
      }
      return connected;
    });
  });
}

// Capability evidence only. A schema does not verify individual contract fields.
function hasSchemaModel(ast, aliases) {
  const statements = topLevelNodes(ast).map((item) => item.type === "ExportNamedDeclaration" ? item.declaration : item);
  if (containsSchemaModel(statements, aliases)) return true;
  // Recognize a schema factory only when invoked at module initialization.
  return statements.some((fn) => {
    if (fn?.type !== "FunctionDeclaration" || !fn.id || fn.params.length || fn.async || fn.generator) return false;
    const body = fn.body.body;
    if (body.at(-1)?.type !== "ReturnStatement" || !body.slice(0, -1).every((item) => item.type === "VariableDeclaration")) return false;
    const invoked = statements.some((item) => item?.type === "VariableDeclaration" && item.kind === "const" && item.declarations.some(({ init }) =>
      init?.type === "CallExpression" && init.callee.name === fn.id.name && !init.arguments.length));
    return invoked && containsSchemaModel(body, aliases);
  });
}

function containsSchemaModel(statements, aliases) {
  const schemas = new Map();
  for (const statement of statements) {
    if (statement?.type === "ExportDefaultDeclaration" && isSchemaModelCall(statement.declaration, aliases, schemas)) return true;
    if (statement?.type === "ReturnStatement" && isSchemaModelCall(statement.argument, aliases, schemas)) return true;
    const declaration = statement;
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
    for (const { id, init } of declaration.declarations) {
      if (id.type !== "Identifier") continue;
      if (init?.type === "NewExpression" && memberName(init.callee) === "Schema"
        && aliases.has(init.callee.object?.name) && init.arguments[0]?.type === "ObjectExpression"
        && init.arguments[0].properties.some((field) => field.type === "ObjectProperty" && !field.computed)) {
        schemas.set(id.name, init.callee.object.name);
      }
      if (isSchemaModelCall(init, aliases, schemas)) return true;
    }
  }
  return false;
}

function isSchemaModelCall(init, aliases, schemas) {
  const cached = init?.type === "LogicalExpression" && init.operator === "||";
  const call = cached ? init.right : init;
  if (call?.type !== "CallExpression" || memberName(call.callee) !== "model") return false;
  const owner = call.callee.object?.name;
  const name = staticString(call.arguments[0]);
  if (!name || !aliases.has(owner) || schemas.get(call.arguments[1]?.name) !== owner) return false;
  if (!cached || (memberName(init.left) === name && memberName(init.left.object) === "models"
    && init.left.object.object?.name === owner)) return true;
  return false;
}

function sourceFacts(files) {
  let schemaModel = false;
  const routeFacts = [];
  const routeCandidates = [];
  const modelNames = new Set();
  const environmentNames = new Set();
  let hasDatabaseConnection = false;
  let hasGuardedMongoConnection = false;
  let appMiddlewareUnverified = false;
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.path !== "string" || !file.path.startsWith("backend/") || typeof file.content !== "string") continue;
    const ast = parseBackendSource(file.content);
    if (!ast) continue;
    const requireBindingSafe = !hasUnsafeBinding(ast, "require");
    const processBindingSafe = !hasUnsafeBinding(ast, "process");
    const mongooseAliases = collectMongooseAliases(ast, requireBindingSafe);
    schemaModel ||= hasSchemaModel(ast, mongooseAliases);
    const expressAppBindings = collectExpressAppBindings(ast, requireBindingSafe);
    let connects = false;
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = node.callee;
      const method = memberName(callee);
      const objectName = callee?.object?.type === "Identifier" ? callee.object.name : "";
      if (mongooseAliases.has(objectName) && method === "connect" && node.arguments.length) connects = true;
      if (expressAppBindings.has(objectName) && method === "use") appMiddlewareUnverified = true;
      if (method && HTTP_METHODS.has(method.toUpperCase()) && expressAppBindings.has(objectName)) {
        const path = staticString(node.arguments?.[0]);
        if (path && node.arguments?.length === 2 && isEmptyStaticResponseHandler(node.arguments[1])) {
          routeCandidates.push({ filePath: file.path, method: method.toUpperCase(), path, semanticsVerified: true });
        }
      }
      if (callee?.type === "MemberExpression"
        && memberName(callee) === "model"
        && callee.object?.type === "Identifier"
        && mongooseAliases.has(callee.object.name)
        && node.arguments?.[1]?.type === "ObjectExpression"
        && node.arguments[1].properties.length === 0) {
        const name = staticString(node.arguments?.[0]);
        if (name) modelNames.add(name);
      }
    });
    hasDatabaseConnection ||= connects;
    hasGuardedMongoConnection ||= connects && processBindingSafe && connectsWithGuardedUri(ast, mongooseAliases);
    walkAst(ast, (node) => {
      if (processBindingSafe && node.type === "IfStatement"
        && node.test?.type === "UnaryExpression"
        && node.test.operator === "!"
        && isThrowingGuard(node.consequent)) {
        const requiredName = staticProcessEnvName(node.test.argument);
        if (requiredName) environmentNames.add(requiredName);
      }
    });
  }
  if (!appMiddlewareUnverified) routeFacts.push(...routeCandidates);
  return { routeFacts, modelNames, schemaModel, environmentNames, hasDatabaseConnection, hasGuardedMongoConnection };
}

function normalizedCapabilityId(value) {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/[_\s]+/g, "-")
    : "";
}

function capabilityEvidence(capability, contract, source) {
  const id = normalizedCapabilityId(capability);
  const endpoints = Array.isArray(contract?.endpoints) ? contract.endpoints : [];
  const models = Array.isArray(contract?.models) ? contract.models : [];
  const serverEnvironment = Array.isArray(contract?.environment?.server) ? contract.environment.server : [];
  const routes = Array.isArray(source?.routes) ? source.routes : [];
  const meaningfulRoutes = routes.filter((route) => {
    try {
      // This import is intentionally lazy because the meaningfulness checker
      // consumes backend route facts from this module.
      const { isPlaceholderBackendRoute } = require("../verification/backendRouteMeaningfulness");
      return !isPlaceholderBackendRoute(route, source.files);
    } catch {
      return false;
    }
  });
  const routePaths = meaningfulRoutes.map((route) => route.path || "").join(" ").toLowerCase();
  const environmentNames = [
    ...(source?.environmentNames instanceof Set
      ? source.environmentNames
      : Array.isArray(source?.environmentNames) ? source.environmentNames : []),
    ...serverEnvironment.map((entry) => entry?.name),
  ].filter((name) => typeof name === "string").join(" ").toLowerCase();
  const hasEndpoint = endpoints.length > 0 || meaningfulRoutes.length > 0;
  const hasModel = models.length > 0 || source?.modelNames?.size > 0 || source?.schemaModel === true;
  const hasServerEnvironment = Boolean(environmentNames);

  switch (id) {
    case "authentication":
      return endpoints.some((endpoint) => endpoint?.auth && endpoint.auth !== "public")
        || /\b(?:auth|login|signin|signup|register|session|account|password)\b/.test(routePaths)
        || /\b(?:jwt|auth|session|oauth)\b/.test(environmentNames);
    case "data-persistence":
      return hasModel || source?.hasGuardedMongoConnection === true || (source?.hasDatabaseConnection === true
        && /\b(?:mongo|mongodb|database|db|postgres|mysql|redis)(?:\b|_)/.test(environmentNames));
    case "server-crud":
    case "content-management":
    case "admin":
      return hasEndpoint && hasModel;
    case "server-integration":
      return hasEndpoint || hasServerEnvironment;
    default:
      return hasEndpoint || hasModel || hasServerEnvironment;
  }
}

function evaluateBackendCapabilityEvidence({
  generationPlan = null,
  implementationContract = null,
  files = [],
  backendEntrypoint = null,
} = {}) {
  const requirement = generationPlanRequiresBackend(generationPlan);
  if (requirement === false) return { valid: true, status: "not-required", diagnostics: [] };
  if (requirement !== true) {
    return {
      valid: false,
      status: "unavailable",
      diagnostics: [{
        code: "BACKEND_REQUIRED_PLAN_UNAVAILABLE",
        path: "generationPlan",
        reason: "Backend capability requirements could not be established from a fully validated generation plan.",
      }],
    };
  }

  const required = [...new Map((Array.isArray(generationPlan.backendRequirements) ? generationPlan.backendRequirements : [])
    .filter((item) => item?.status === "provided" && normalizedCapabilityId(item.capability))
    .map((item) => [normalizedCapabilityId(item.capability), item])).values()];
  const normalized = normalizeBackendImplementationContract(implementationContract);
  const contract = normalized.contract;
  const sourceEvidence = sourceFacts(files);
  const routeEvidence = collectBackendRouteFacts({ files, backendEntrypoint });
  const source = {
    ...sourceEvidence,
    files,
    routes: routeEvidence.routes,
  };
  const diagnostics = [];
  const capabilityStatuses = [];

  if (implementationContract !== null && implementationContract !== undefined && !contract) {
    diagnostics.push(...normalized.diagnostics);
  }

  for (const item of required) {
    const capability = normalizedCapabilityId(item.capability);
    const declared = contract?.capabilities?.some((entry) => normalizedCapabilityId(entry?.id) === capability);
    if (contract && !declared) {
      diagnostics.push({
        code: "BACKEND_REQUIRED_CAPABILITY_MISSING",
        path: `backendRequirements.${item.id}`,
        capability,
        reason: `The backend implementation contract does not account for required capability '${capability}'.`,
      });
      capabilityStatuses.push({ capability, status: "inconclusive" });
      continue;
    }
    if (!contract && routeEvidence.ambiguities.length > 0 && capability !== "data-persistence") {
      diagnostics.push({
        code: "BACKEND_REQUIRED_CAPABILITY_INCONCLUSIVE",
        path: `backendRequirements.${item.id}`,
        capability,
        reason: `Backend route evidence is ambiguous; required capability '${capability}' cannot be safely confirmed.`,
      });
      capabilityStatuses.push({ capability, status: "inconclusive" });
      continue;
    }
    if (!capabilityEvidence(capability, contract, source)) {
      diagnostics.push({
        code: "BACKEND_REQUIRED_CAPABILITY_INCONCLUSIVE",
        path: `backendRequirements.${item.id}`,
        capability,
        reason: `No meaningful static implementation evidence was found for required capability '${capability}'.`,
      });
      capabilityStatuses.push({ capability, status: "inconclusive" });
      continue;
    }
    capabilityStatuses.push({ capability, status: "matched" });
  }

  return {
    valid: diagnostics.length === 0,
    status: diagnostics.length ? "inconclusive" : "verified",
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    requiredCapabilities: required.map((item) => normalizedCapabilityId(item.capability)),
    capabilityStatuses: capabilityStatuses.slice(0, MAX_CAPABILITIES),
  };
}

function unresolvedId(prefix, id, used) {
  const base = `${prefix}-${id}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 72);
  let candidate = base || `${prefix}-unknown`;
  let suffix = 1;
  while (used.has(candidate)) candidate = `${base}-${suffix++}`.slice(0, 80);
  used.add(candidate);
  return candidate;
}

function verifyBackendImplementationContract({ contract, files = [], selectedPaths = [] } = {}) {
  const normalized = normalizeBackendImplementationContract(contract);
  if (!normalized.contract) {
    return { valid: false, status: "invalid", contract: null, unresolvedClaims: [], diagnostics: boundedDiagnostics(normalized.diagnostics) };
  }
  const selected = new Set((Array.isArray(selectedPaths) ? selectedPaths : [])
    .filter((path) => typeof path === "string")
    .map((path) => path.toLowerCase()));
  const facts = sourceFacts(files);
  const verifiedEndpoints = [];
  const verifiedModels = [];
  const verifiedServerEnvironment = [];
  const unresolvedClaims = [];
  const usedUnresolvedIds = new Set(normalized.contract.unresolved.map((item) => item.id));

  for (const endpoint of normalized.contract.endpoints) {
    const references = endpoint.backendFiles || [];
    const referencesSelected = references.length > 0 && references.every((path) => selected.has(path.toLowerCase()));
    const endpointSemanticsVerified = endpoint.auth === "public"
      && endpoint.request.contentType === null
      && endpoint.request.fields.length === 0
      && endpoint.success.status === 200
      && endpoint.success.fields.length === 0
      && endpoint.errors.length === 0;
    const routeVerified = endpointSemanticsVerified && references.some((path) => facts.routeFacts.some((fact) => fact.filePath.toLowerCase() === path.toLowerCase()
      && fact.method === endpoint.method && fact.path === endpoint.path && fact.semanticsVerified));
    if (referencesSelected && routeVerified) verifiedEndpoints.push(endpoint);
    else unresolvedClaims.push({
      id: unresolvedId("endpoint", endpoint.id, usedUnresolvedIds),
      reason: "The declared endpoint could not be fully verified from the selected backend source using supported static rules.",
    });
  }

  for (const model of normalized.contract.models) {
    const modelVerified = model.fields.length === 0 && [...facts.modelNames].some((name) => name.toLowerCase() === model.id.toLowerCase());
    if (modelVerified) verifiedModels.push(model);
    else unresolvedClaims.push({
      id: unresolvedId("model", model.id, usedUnresolvedIds),
      reason: "The declared model could not be fully verified from the selected backend source using supported static rules.",
    });
  }

  for (const item of normalized.contract.environment.server) {
    if (facts.environmentNames.has(item.name)) verifiedServerEnvironment.push(item);
    else unresolvedClaims.push({
      id: unresolvedId("env", item.name, usedUnresolvedIds),
      reason: "The declared server environment requirement was not found through a supported static process.env access.",
    });
  }
  for (const item of normalized.contract.environment.frontend) {
    unresolvedClaims.push({
      id: unresolvedId("frontend-env", item.name, usedUnresolvedIds),
      reason: "Frontend environment requirements are outside the independently verified backend implementation scope.",
    });
  }
  for (const capability of normalized.contract.capabilities) {
    if (capability.status === "unresolved") continue;
    unresolvedClaims.push({
      id: unresolvedId("capability", capability.id, usedUnresolvedIds),
      reason: "The capability declaration was not promoted without an authoritative implementation fact.",
    });
  }

  const verified = normalizeIntegrationContract({
    version: INTEGRATION_CONTRACT_VERSION,
    capabilities: normalized.contract.capabilities.map((item) => ({ ...item, status: "unresolved" })),
    endpoints: verifiedEndpoints,
    models: verifiedModels,
    environment: { frontend: [], server: verifiedServerEnvironment },
    unresolved: [...normalized.contract.unresolved, ...unresolvedClaims].slice(0, MAX_UNRESOLVED),
  });
  if (!verified.contract) {
    return { valid: false, status: "invalid", contract: null, unresolvedClaims, diagnostics: boundedDiagnostics(verified.diagnostics) };
  }
  const hasUnresolvedCapabilities = normalized.contract.capabilities.some((item) => item.status === "unresolved");
  return {
    valid: true,
    status: unresolvedClaims.length || normalized.contract.unresolved.length || hasUnresolvedCapabilities
      ? "partial"
      : "verified",
    contract: verified.contract,
    unresolvedClaims,
    diagnostics: [],
  };
}

module.exports = {
  aggregateBackendImplementationContracts,
  buildProviderImplementationContractSchema,
  collectBackendRouteFacts,
  normalizeBackendImplementationContract,
  verifyBackendImplementationContract,
  evaluateBackendCapabilityEvidence,
};
