const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { validateGeneratedPath } = require("../generation/validators/pathValidator");
const { SUPPORTED_PREVIEW_PACKAGES } = require("../generation/validators/frontendDependencyValidator");
const { validateCssSyntax } = require("../generation/validators/cssSyntaxValidator");

const MAX_FILES = 80;
const MAX_INPUT_BYTES = 3 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_EXTERNAL_DEPENDENCIES = 32;
const MAX_DIAGNOSTICS = 8;
const MAX_DIAGNOSTIC_MESSAGE_LENGTH = 240;
const MAX_TIMEOUT_MS = 10000;
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_CONCURRENT_CHECKS = 2;
const SOURCE_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);
const ASSET_EXTENSIONS = new Set([".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".ico", ".woff", ".woff2", ".ttf", ".otf"]);
const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram",
  "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2", "https", "module",
  "net", "os", "path", "perf_hooks", "process", "punycode", "querystring", "readline", "repl",
  "stream", "string_decoder", "sys", "timers", "tls", "trace_events", "tty", "url", "util",
  "v8", "vm", "wasi", "worker_threads", "zlib",
]);

let activeChecks = 0;

function createBuildError(code, message, diagnostics = []) {
  const error = new Error(String(message || "Frontend compile check failed.").slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH));
  error.code = code;
  error.diagnostics = diagnostics.slice(0, MAX_DIAGNOSTICS).map((item) => ({
    code: typeof item?.code === "string" ? item.code.slice(0, 80) : code,
    file: typeof item?.file === "string" ? item.file.slice(0, 180) : null,
    line: Number.isInteger(item?.line) && item.line > 0 && item.line <= 100000 ? item.line : null,
    column: Number.isInteger(item?.column) && item.column >= 0 && item.column <= 100000 ? item.column : null,
    message: String(item?.message || message || "Frontend compile check failed.").split(/\r?\n/, 1)[0].slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH),
  }));
  return error;
}

function pluginError(code, message) {
  return { errors: [{ text: `__DEVPILOT_BUILD_${code}__ ${cleanMessage(message, "Frontend compile check failed.")}` }] };
}

function cleanMessage(value, fallback) {
  const message = String(value || fallback).split(/\r?\n/, 1)[0]
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return message.slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH) || fallback;
}

function createBuildWorker(workerPath, workerData, workerFactory) {
  return typeof workerFactory === "function"
    ? workerFactory(workerPath, { workerData })
    : new Worker(workerPath, { workerData });
}

function terminateBuildWorker(worker) {
  try {
    return Promise.resolve(worker?.terminate?.()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function packageName(specifier) {
  return specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
}

function isSupportedPackage(name) {
  return SUPPORTED_PREVIEW_PACKAGES.has(name) || name.startsWith("@radix-ui/");
}

function normalizeFiles(files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) {
    throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend file set is outside the compile-check limits.");
  }
  const normalized = [];
  const seen = new Set();
  let totalBytes = 0;
  for (const file of files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") {
      throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend contains an invalid file record.");
    }
    const checked = validateGeneratedPath(file.path.replace(/\\/g, "/"));
    if (!checked.valid) {
      throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend contains an unsafe file path.");
    }
    const normalizedPath = checked.normalizedPath;
    if (!normalizedPath.startsWith("frontend/")) continue;
    const key = normalizedPath.toLowerCase();
    if (seen.has(key)) throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend contains duplicate paths.");
    seen.add(key);
    totalBytes += Buffer.byteLength(file.content, "utf8");
    if (totalBytes > MAX_INPUT_BYTES) throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend input is too large for the offline compile check.");
    normalized.push({ path: normalizedPath, content: file.content });
  }
  const cssIssues = validateCssSyntax(normalized);
  if (cssIssues.length) {
    throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend contains invalid CSS syntax.", cssIssues);
  }
  return normalized;
}

function parsePackage(files) {
  const packageFile = files.find((file) => file.path.toLowerCase() === "frontend/package.json");
  if (!packageFile) throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend package configuration is missing.");
  try {
    const parsed = JSON.parse(packageFile.content);
    const dependencies = new Set(Object.keys(parsed?.dependencies || {}));
    if (dependencies.size > MAX_EXTERNAL_DEPENDENCIES) throw createBuildError("FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED", "The generated frontend declares too many external dependencies.");
    return { dependencies };
  } catch (error) {
    if (error?.code === "FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED") throw error;
    throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend package configuration is invalid.");
  }
}

function resolveEntrypoint(files, requested) {
  const paths = new Set(files.map((file) => file.path));
  const normalizedRequested = typeof requested === "string"
    ? requested.replace(/\\/g, "/").replace(/^\.\/(frontend\/)/, "$1")
    : requested;
  const candidates = [normalizedRequested, "frontend/src/main.jsx", "frontend/src/main.tsx", "frontend/src/main.js", "frontend/src/main.ts"]
    .filter((value, index, all) => typeof value === "string" && value && all.indexOf(value) === index);
  const found = candidates.find((candidate) => paths.has(candidate));
  if (!found) throw createBuildError("FRONTEND_BUILD_CHECK_FAILED", "The generated frontend entrypoint is missing.");
  return found;
}

function verifyHtmlEntrypoint(files, entrypoint) {
  const html = files.find((file) => file.path === "frontend/index.html")?.content;
  const expectedSource = entrypoint.slice("frontend/".length);
  const scripts = String(html || "").replace(/<!--[\s\S]*?-->/g, "").match(/<script\b[^>]*>/gi) || [];
  const linked = scripts.some((script) => {
    const type = script.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1];
    const source = script.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    return type?.toLowerCase() === "module" && source?.replace(/^\.?\//, "") === expectedSource;
  });
  if (!linked) {
    throw createBuildError("FRONTEND_BUILD_ENTRYPOINT_UNREFERENCED", "The generated index.html must load its frontend entrypoint as a module script.");
  }
}

function resolveVirtualPath(filesByPath, candidate) {
  const normalized = path.posix.normalize(candidate.replace(/\\/g, "/"));
  const extensions = ["", ".js", ".jsx", ".ts", ".tsx", ".css", ".json"];
  const candidates = [normalized, ...extensions.slice(1).map((extension) => `${normalized}${extension}`), ...extensions.map((extension) => `${normalized}/index${extension}`)];
  for (const candidatePath of candidates) if (filesByPath.has(candidatePath)) return candidatePath;
  const lower = new Map([...filesByPath.keys()].map((value) => [value.toLowerCase(), value]));
  const caseMatch = candidates.map((value) => lower.get(value.toLowerCase())).find(Boolean);
  if (caseMatch) return { caseMismatch: caseMatch };
  return null;
}

function loaderFor(filePath) {
  const extension = path.posix.extname(filePath).toLowerCase();
  if (extension === ".css") return "css";
  if (extension === ".json") return "json";
  if (extension === ".ts") return "ts";
  if (extension === ".tsx") return "tsx";
  if (extension === ".jsx") return "jsx";
  if (SOURCE_EXTENSIONS.has(extension)) return "js";
  if (ASSET_EXTENSIONS.has(extension)) return "dataurl";
  return null;
}

async function buildFrontendGraph(files, options = {}) {
  let esbuild;
  try {
    esbuild = require("esbuild");
  } catch {
    throw createBuildError("FRONTEND_BUILD_CHECK_UNAVAILABLE", "The offline frontend compile checker is unavailable.");
  }
  const packageInfo = parsePackage(files);
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  const entrypoint = resolveEntrypoint(files, options.frontendEntrypoint);
  verifyHtmlEntrypoint(files, entrypoint);
  const externalDependencies = new Set();
  const plugin = {
    name: "generated-frontend-virtual-files",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const specifier = args.path;
        if (!specifier) {
          const source = filesByPath.has(args.importer) ? args.importer : "generated frontend";
          return pluginError("FRONTEND_BUILD_IMPORT_UNRESOLVED", "Empty " + args.kind + " in " + source + ".");
        }
        const normalizedEntrypointSpecifier = specifier.replace(/\\/g, "/").replace(/^\.\/(frontend\/)/, "$1");
        if (normalizedEntrypointSpecifier === entrypoint) {
          return { path: entrypoint, namespace: "generated" };
        }
        if (specifier.startsWith("frontend/")) {
          return { path: specifier, namespace: "generated" };
        }
        if (/^https?:\/\//i.test(specifier) || specifier.startsWith("//")) {
          if (args.kind === "import-rule") return { path: specifier, external: true };
          return pluginError("FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED", "Remote JavaScript imports are not allowed in generated frontend code.");
        }
        if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("@/")) {
          const importer = args.importer || entrypoint;
          const clean = specifier.replace(/[?#].*$/, "");
          const projectRooted = clean.startsWith("@/")
            ? `frontend/src/${clean.slice(2)}`
            : clean.startsWith("/src/")
              ? `frontend/${clean.slice(1)}`
              : path.posix.join(path.posix.dirname(importer), clean);
          const resolved = resolveVirtualPath(filesByPath, projectRooted);
          if (!resolved) return pluginError("FRONTEND_BUILD_IMPORT_UNRESOLVED", `Generated frontend import "${clean}" could not be resolved.`);
          if (typeof resolved === "object") return pluginError("FRONTEND_BUILD_IMPORT_UNRESOLVED", `Generated frontend import "${clean}" has incorrect casing.`);
          return { path: resolved, namespace: "generated" };
        }
        const name = packageName(specifier);
        if (name.startsWith("node:") || NODE_BUILTINS.has(name)) return pluginError("FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED", `Node dependency "${name}" is not supported in the generated browser frontend.`);
        if (!isSupportedPackage(name) || (!packageInfo.dependencies.has(name) && !["react", "react-dom"].includes(name))) {
          return pluginError("FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED", `Generated frontend dependency "${name}" is unsupported or undeclared.`);
        }
        externalDependencies.add(name);
        if (externalDependencies.size > MAX_EXTERNAL_DEPENDENCIES) return pluginError("FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED", "The generated frontend uses too many external dependencies.");
        return { path: specifier, external: true };
      });
      build.onLoad({ filter: /.*/, namespace: "generated" }, (args) => {
        const file = filesByPath.get(args.path);
        if (!file) return pluginError("FRONTEND_BUILD_IMPORT_UNRESOLVED", "A generated frontend import resolved to a missing file.");
        const loader = loaderFor(file.path);
        if (!loader) return pluginError("FRONTEND_BUILD_CHECK_FAILED", `Generated frontend file type is unsupported: ${file.path}.`);
        return { contents: file.content, loader, resolveDir: path.posix.dirname(file.path) };
      });
    },
  };
  try {
    const result = await esbuild.build({
      entryPoints: [entrypoint],
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "browser",
      target: "es2020",
      jsx: "automatic",
      sourcemap: false,
      logLevel: "silent",
      plugins: [plugin],
      outdir: "offline-frontend-check",
    });
    const outputBytes = result.outputFiles.reduce((total, file) => total + file.contents.byteLength, 0);
    const outputLimit = Number.isFinite(options.maxOutputBytes)
      ? Math.max(1, Math.min(MAX_OUTPUT_BYTES, options.maxOutputBytes))
      : MAX_OUTPUT_BYTES;
    if (outputBytes > outputLimit) {
      throw createBuildError("FRONTEND_BUILD_OUTPUT_TOO_LARGE", "The offline frontend compile output exceeds its safety limit.");
    }
    return { entrypoint, outputBytes, dependencyCount: externalDependencies.size };
  } catch (error) {
    if (error?.code?.startsWith("FRONTEND_BUILD_")) throw error;
    const errors = Array.isArray(error?.errors) ? error.errors : [];
    const first = errors[0];
    const rawMessage = first?.text || error?.message;
    const marker = String(rawMessage).match(/__DEVPILOT_BUILD_([A-Z0-9_]+)__/);
    const mappedCode = marker?.[1]
      || (/could not be resolved|incorrect casing|resolved to a missing file/i.test(String(rawMessage))
      ? "FRONTEND_BUILD_IMPORT_UNRESOLVED"
      : /unsupported or undeclared|Node dependency|Remote JavaScript/i.test(String(rawMessage))
        ? "FRONTEND_BUILD_DEPENDENCY_UNSUPPORTED"
        : "FRONTEND_BUILD_CHECK_FAILED");
    const safeMessage = cleanMessage(String(rawMessage).replace(/__DEVPILOT_BUILD_[A-Z0-9_]+__\s*/g, ""), "The generated frontend could not be compiled.");
    throw createBuildError(mappedCode, safeMessage, [{
      code: "FRONTEND_COMPILE_ERROR",
      file: first?.location?.file || null,
      line: first?.location?.line || null,
      column: first?.location?.column || null,
      message: safeMessage,
    }]);
  }
}

function recordResult(diagnosticSink, error, result) {
  diagnosticSink?.record?.({
    kind: "validation",
    phase: "frontend-buildability",
    event: "check",
    scope: "frontend-build-check",
    outcome: error ? "failure" : "success",
    errorCode: error?.code || null,
    issueCodes: error ? [error.code] : [],
    affectedFiles: error?.diagnostics?.map((item) => item.file).filter(Boolean) || [],
    outputBytes: result?.outputBytes,
    dependencyCount: result?.dependencyCount,
  });
}

function checkFrontendBuildability(inputFiles, options = {}) {
  let files;
  try {
    files = normalizeFiles(inputFiles);
  } catch (error) {
    recordResult(options.diagnosticSink, error);
    return Promise.reject(error);
  }
  if (activeChecks >= MAX_CONCURRENT_CHECKS) {
    const error = createBuildError("FRONTEND_BUILD_CHECK_UNAVAILABLE", "The offline frontend compile checker is busy.");
    recordResult(options.diagnosticSink, error);
    return Promise.reject(error);
  }
  if (options.signal?.aborted) {
    const error = createBuildError("GENERATION_CANCELLED", "Generation was cancelled before the frontend compile check.");
    recordResult(options.diagnosticSink, error);
    return Promise.reject(error);
  }
  const remainingDeadlineMs = Number.isFinite(options.deadlineAt) ? options.deadlineAt - Date.now() : null;
  if (remainingDeadlineMs !== null && remainingDeadlineMs <= 0) {
    const error = createBuildError("GENERATION_BUDGET_EXHAUSTED", "The generation deadline expired before the frontend compile check.");
    recordResult(options.diagnosticSink, error);
    return Promise.reject(error);
  }
  activeChecks += 1;
  const timeoutMs = Math.max(1, Math.min(
    MAX_TIMEOUT_MS,
    Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS,
    remainingDeadlineMs === null ? MAX_TIMEOUT_MS : remainingDeadlineMs,
  ));
  const workerPath = path.join(__dirname, "frontendBuildabilityWorker.js");
  const workerData = {
    type: "frontend-buildability",
    files,
    options: {
      frontendEntrypoint: options.frontendEntrypoint,
      maxOutputBytes: Number.isFinite(options.maxOutputBytes) ? options.maxOutputBytes : MAX_OUTPUT_BYTES,
    },
  };
  let worker;
  try {
    worker = createBuildWorker(workerPath, workerData, options.workerFactory);
  } catch (error) {
    activeChecks = Math.max(0, activeChecks - 1);
    const failure = createBuildError("FRONTEND_BUILD_CHECK_UNAVAILABLE", cleanMessage(error?.message, "The offline frontend compile checker failed to start."));
    recordResult(options.diagnosticSink, failure);
    return Promise.reject(failure);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    let terminationError = null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener?.("abort", onAbort);
      activeChecks = Math.max(0, activeChecks - 1);
      if (error) {
        recordResult(options.diagnosticSink, error);
        reject(error);
      } else {
        recordResult(options.diagnosticSink, null, result);
        resolve(result);
      }
    };
    const onAbort = () => {
      terminationError = createBuildError("GENERATION_CANCELLED", "Generation was cancelled during the frontend compile check.");
      terminateBuildWorker(worker).finally(() => finish(terminationError));
    };
    timer = setTimeout(() => {
      terminationError = createBuildError("FRONTEND_BUILD_TIMEOUT", "The offline frontend compile check exceeded its time limit.");
      terminateBuildWorker(worker).finally(() => finish(terminationError));
    }, timeoutMs);
    options.signal?.addEventListener?.("abort", onAbort, { once: true });
    worker.once("message", (message) => {
      if (message?.ok) finish(null, message.result || {});
      else finish(createBuildError(message?.error?.code || "FRONTEND_BUILD_CHECK_FAILED", message?.error?.message, message?.error?.diagnostics));
      terminateBuildWorker(worker);
    });
    worker.once("error", (error) => finish(terminationError || createBuildError("FRONTEND_BUILD_CHECK_UNAVAILABLE", cleanMessage(error.message, "The offline frontend compile checker failed to start."))));
    worker.once("exit", (code) => {
      if (!settled) {
        finish(terminationError || createBuildError("FRONTEND_BUILD_CHECK_UNAVAILABLE", code === 0
          ? "The offline frontend compile checker stopped before returning a result."
          : "The offline frontend compile checker stopped unexpectedly."));
      }
    });
  });
}

module.exports = {
  MAX_FILES,
  MAX_INPUT_BYTES,
  MAX_OUTPUT_BYTES,
  MAX_EXTERNAL_DEPENDENCIES,
  MAX_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  checkFrontendBuildability,
  buildFrontendGraph,
};
