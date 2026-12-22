const parser = require("@babel/parser");

const SUPPORTED_PREVIEW_PACKAGES = new Set([
  "react", "react-dom", "lucide-react", "framer-motion", "motion", "react-router-dom",
  "clsx", "tailwind-merge", "date-fns", "recharts", "axios", "zustand", "prop-types",
]);
const SOURCE_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);
const DEFAULT_PREVIEW_PACKAGES = new Set(["react", "react-dom"]);
const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram",
  "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2", "https", "module",
  "net", "os", "path", "perf_hooks", "process", "punycode", "querystring", "readline", "repl",
  "stream", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url", "util",
  "v8", "vm", "wasi", "worker_threads", "zlib",
]);
const MAX_SOURCE_FILES = 80;
const MAX_SOURCE_BYTES = 3 * 1024 * 1024;

function diagnostic(code, file, node, packageName, message) {
  return {
    code,
    file,
    packageName,
    line: node?.loc?.start?.line || null,
    column: node?.loc?.start?.column ?? null,
    message,
  };
}

function parserPlugins(filePath) {
  const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return extension === ".tsx" ? ["typescript", "jsx"] : extension === ".ts" ? ["typescript"] : ["jsx"];
}

function packageName(specifier) {
  if (specifier.startsWith("@")) return specifier.split("/").slice(0, 2).join("/");
  return specifier.split("/")[0];
}

function isIgnoredSpecifier(specifier) {
  return !specifier
    || specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("@/")
    || /^[a-z][a-z\d+.-]*:/i.test(specifier)
    || specifier.startsWith("//");
}

function isNodeBuiltin(name) {
  return name.startsWith("node:") || NODE_BUILTINS.has(name);
}

function collectImportReferences(ast) {
  const references = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if ((node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration")
      && typeof node.source?.value === "string") {
      references.push({ specifier: node.source.value, node: node.source });
    }
    if (node.type === "CallExpression" && (node.callee?.type === "Import" || (node.callee?.type === "Identifier" && node.callee.name === "require"))
      && node.arguments?.length === 1 && node.arguments[0]?.type === "StringLiteral") {
      references.push({ specifier: node.arguments[0].value, node: node.arguments[0] });
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(ast);
  return references;
}

function validateFrontendDependencies(files) {
  const sourceFiles = (Array.isArray(files) ? files : []).filter((file) => {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") return false;
    return file.path.startsWith("frontend/") && SOURCE_EXTENSIONS.has(file.path.slice(file.path.lastIndexOf(".")).toLowerCase());
  });
  if (sourceFiles.length > MAX_SOURCE_FILES) {
    return [{ code: "FRONTEND_IMPORT_VALIDATION_FILE_LIMIT_EXCEEDED", message: "Too many frontend source files require dependency validation." }];
  }
  const totalBytes = sourceFiles.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes > MAX_SOURCE_BYTES) {
    return [{ code: "FRONTEND_IMPORT_VALIDATION_SIZE_LIMIT_EXCEEDED", message: "Frontend source is too large for dependency validation." }];
  }

  const packageFile = (Array.isArray(files) ? files : []).find((file) => file?.path === "frontend/package.json");
  let packageJson = {};
  try {
    packageJson = JSON.parse(packageFile?.content || "{}");
  } catch {
    return [{ code: "FRONTEND_PACKAGE_JSON_INVALID", file: "frontend/package.json", message: "Frontend package.json must be valid JSON before imported packages can be checked." }];
  }
  // Stage A's frontendDependencies describe installable runtime packages.
  // peerDependencies are package metadata and must not bypass that allowlist.
  const declared = new Set(Object.keys(packageJson.dependencies || {}));
  const issues = [];
  const seen = new Set();
  for (const file of sourceFiles) {
    let ast;
    try {
      ast = parser.parse(file.content, { sourceType: "module", plugins: parserPlugins(file.path), errorRecovery: false });
    } catch (error) {
      issues.push({ code: "FRONTEND_IMPORT_PARSE_FAILED", file: file.path, line: error.loc?.line || null, column: error.loc?.column ?? null, message: `Could not parse frontend source for dependency validation: ${error.message}` });
      continue;
    }
    for (const reference of collectImportReferences(ast)) {
      const specifier = reference.specifier;
      if (isIgnoredSpecifier(specifier)) continue;
      const name = packageName(specifier);
      if (isNodeBuiltin(name) || DEFAULT_PREVIEW_PACKAGES.has(name)) continue;
      if (file.path === "frontend/vite.config.js"
        && (specifier === "vite" || specifier === "@vitejs/plugin-react")
        && Object.hasOwn(packageJson.devDependencies || {}, specifier)) continue;
      const key = `${file.path}:${name}:${specifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!SUPPORTED_PREVIEW_PACKAGES.has(name) && !name.startsWith("@radix-ui/")) {
        issues.push(diagnostic("UNSUPPORTED_FRONTEND_DEPENDENCY", file.path, reference.node, name, `Frontend source imports unsupported preview package "${name}".`));
      } else if (!declared.has(name)) {
        issues.push(diagnostic("UNDECLARED_FRONTEND_DEPENDENCY", file.path, reference.node, name, `Frontend source imports "${specifier}", but "${name}" is not declared in frontend dependencies.`));
      }
    }
  }
  return issues;
}

module.exports = { SUPPORTED_PREVIEW_PACKAGES, validateFrontendDependencies };
