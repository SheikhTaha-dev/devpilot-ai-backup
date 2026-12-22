const path = require("path");

const {
  ALLOWED_LANGUAGES,
  isPlainObject,
  isNonEmptyString,
  normalizeStack,
} = require("../schemas/generatedProjectSchema");
const { validateGeneratedPath } = require("./pathValidator");
const { validatePackageJson } = require("./packageJsonValidator");
const { validateBackendSourceSyntax } = require("./backendSourceSyntaxValidator");
const { validateCssSyntax } = require("./cssSyntaxValidator");
const { getProjectContract } = require("../schemas/projectContract");

const MAX_FILES = 80;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 3 * 1024 * 1024;

const EXTENSION_LANGUAGES = new Map([
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".jsx", "jsx"],
  [".ts", "typescript"],
  [".tsx", "tsx"],
  [".json", "json"],
  [".html", "html"],
  [".css", "css"],
  [".md", "markdown"],
  [".svg", "svg"],
]);

function validationError(code, errorPath, message) {
  return { code, path: errorPath, message };
}

function hasOwn(source, key) {
  return Object.prototype.hasOwnProperty.call(source, key);
}

function validateTopLevel(payload, errors) {
  if (!isPlainObject(payload)) {
    errors.push(validationError("INVALID_TOP_LEVEL", "", "Generated project must be a JSON object."));
    return false;
  }

  if (payload.schemaVersion !== 1) {
    errors.push(validationError("INVALID_SCHEMA_VERSION", "schemaVersion", "Generated project schemaVersion must be 1."));
  }

  if (!isPlainObject(payload.project)) {
    errors.push(validationError("INVALID_PROJECT", "project", "Generated project project must be an object."));
  }

  if (!Array.isArray(payload.files) || payload.files.length === 0) {
    errors.push(validationError("INVALID_FILES", "files", "Generated project files must be a non-empty array."));
  }

  if (Array.isArray(payload.files) && payload.files.length > MAX_FILES) {
    errors.push(validationError("FILE_COUNT_EXCEEDED", "files", `Generated project may contain at most ${MAX_FILES} files.`));
  }

  return true;
}

function validateProjectMetadata(project, errors, contract) {
  if (!isPlainObject(project)) return;

  ["name", "summary"].forEach((field) => {
    if (!isNonEmptyString(project[field])) {
      errors.push(validationError("INVALID_PROJECT_FIELD", `project.${field}`, `project.${field} must be a non-empty string.`));
    }
  });

  if (!Array.isArray(project.stack) || project.stack.length === 0 || project.stack.some((item) => !isNonEmptyString(item))) {
    errors.push(validationError("INVALID_STACK", "project.stack", "project.stack must be a non-empty array of strings."));
  } else {
    const normalizedStack = new Set(normalizeStack(project.stack));
    contract.requiredStack.forEach((technology) => {
      if (!normalizedStack.has(technology)) {
        errors.push(validationError("MISSING_STACK_TECHNOLOGY", "project.stack", `Required stack technology is missing: ${technology}.`));
      }
    });
  }

  if (!isPlainObject(project.entrypoints)) {
    errors.push(validationError("INVALID_ENTRYPOINTS", "project.entrypoints", "project.entrypoints must be an object."));
    return;
  }

  const expectedEntrypointFields = contract.requiresBackend ? ["frontend", "backend"] : ["frontend"];
  const actualEntrypointFields = Object.keys(project.entrypoints);
  const unexpectedEntrypointFields = actualEntrypointFields.filter((field) => !["frontend", "backend"].includes(field));
  if (unexpectedEntrypointFields.length || expectedEntrypointFields.some((field) => !actualEntrypointFields.includes(field))) {
    errors.push(validationError("INVALID_ENTRYPOINTS", "project.entrypoints", "project.entrypoints must contain the frontend entrypoint and, when required, the backend entrypoint."));
  }

  expectedEntrypointFields.forEach((field) => {
    if (!isNonEmptyString(project.entrypoints[field])) {
      errors.push(validationError("INVALID_ENTRYPOINT", `project.entrypoints.${field}`, "Entrypoint must be a non-empty string."));
    }
  });
}

function validateLanguage(language, filePath, errors, index) {
  if (!isNonEmptyString(language) || !ALLOWED_LANGUAGES.has(language.trim().toLowerCase())) {
    errors.push(validationError("INVALID_LANGUAGE", `files[${index}].language`, "Generated file language is not allowed."));
    return;
  }

  const extension = path.posix.extname(filePath).toLowerCase();
  const expectedLanguage = EXTENSION_LANGUAGES.get(extension);
  const normalizedLanguage = language.trim().toLowerCase();
  const isSpecialTextFile = filePath === ".gitignore" || filePath === ".env.example" || filePath === "README.md";

  if (expectedLanguage && normalizedLanguage !== expectedLanguage) {
    errors.push(validationError("LANGUAGE_EXTENSION_MISMATCH", `files[${index}].language`, `Language does not match the ${extension} extension.`));
  }

  if (isSpecialTextFile) {
    const allowedLanguages = filePath === "README.md" ? ["text", "markdown"] : ["text"];
    if (!allowedLanguages.includes(normalizedLanguage)) {
      errors.push(validationError("LANGUAGE_EXTENSION_MISMATCH", `files[${index}].language`, "This root file must use its required text or markdown language."));
    }
  }
}

function hasSensitiveFileName(filePath) {
  const lowerPath = filePath.toLowerCase();
  const baseName = path.posix.basename(lowerPath);

  if (baseName === ".env.example") return false;
  if (baseName === ".env" || baseName.startsWith(".env.")) return true;
  if (["id_rsa", "credentials.json", "service-account.json", "secrets.json"].includes(baseName)) return true;
  return [".pem", ".key", ".crt"].some((extension) => baseName.endsWith(extension));
}

function isSafeEnvironmentExampleValue(value) {
  const placeholder = /^(?:your(?:[_-][a-z0-9][a-z0-9_-]*)?|replace[-_ ]with[-_ ]?[a-z0-9][a-z0-9_-]*|example(?:[_-][a-z0-9][a-z0-9_-]*)?|change[-_ ]?me|<[^>]+>|\$\{[A-Z0-9_]+\}|process\.env\.[A-Z0-9_]+)$/i;
  const localMongoUri = /^mongodb:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):27017\/[a-z0-9][a-z0-9._-]*(?:\?([a-z0-9=&._-]+))?\/?$/i.exec(value);
  if (!localMongoUri) return placeholder.test(value);

  const query = localMongoUri[1] || "";
  const credentialQueryKey = /(?:^|&)[a-z0-9_-]*(?:password|pwd|token|secret|api[-_]?key)[a-z0-9_-]*(?:=|&|$)/i;
  return !credentialQueryKey.test(query);
}

function lineNumberAt(content, index) {
  return content.slice(0, Math.max(0, index)).split("\n").length;
}

const EXPLICIT_SENSITIVE_ASSIGNMENT_NAMES = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "AWS_SECRET_ACCESS_KEY",
  "JWT_SECRET",
  "MONGO_URI",
  "MONGODB_URI",
  "DATABASE_URL",
  "PASSWORD",
  "SECRET",
  "API_KEY",
]);

function isRuntimeCredentialReference(value) {
  const normalized = String(value || "").trim();
  // Request/session credentials are values supplied at runtime, not literals
  // embedded in generated source. Keep this narrow: generic calls, literals,
  // and unknown expressions remain fail-closed.
  return /^(?:process\.env\.[A-Z0-9_]+|req(?:uest)?\b|ctx\b|context\b|headers?\b|cookies?\b|authorization\b)/i.test(normalized);
}

function isMongoEnvironmentDescription(content, filePath, match) {
  // The assignment scanner only captures the first word. Check the entire
  // quoted metadata field before treating "Optional" or "Required" as prose.
  if (!/^backend\/.*\.[cm]?[jt]s$/.test(filePath) || !/^MONGO(?:DB)?_URI$/.test(match[2])) return false;
  const field = content.slice(match.index, match.index + 256);
  return /^MONGO(?:DB)?_URI[ \t]*:[ \t]*(["'])(?:Optional|Required) MongoDB (?:connection )?(?:URI|URL|string)\b[A-Za-z ,.;()-]{0,180}\1[ \t\r\n]*[,}]/i.test(field);
}

function findSensitiveContent(content, filePath = "") {
  const privateKeyMatch = content.match(/-----BEGIN(?: [A-Z0-9-]+)* PRIVATE KEY-----/i);
  if (privateKeyMatch) return { detectionRule: "private-key", line: lineNumberAt(content, privateKeyMatch.index) };

  const sensitiveAssignment = /(?<![.\w])(?:(?:([A-Z_$][A-Z0-9_$]*)\.)?)(OPENAI_API_KEY|ANTHROPIC_API_KEY|AWS_SECRET_ACCESS_KEY|JWT_SECRET|MONGO(?:DB)?_URI|DATABASE_URL|PASSWORD|SECRET|API_KEY|[A-Z0-9]+_(?:PASSWORD|SECRET|TOKEN|API_KEY)|(?:AUTH|ACCESS|REFRESH|SESSION|BEARER|CSRF|OAUTH|ID|CLIENT|API|JWT)_?TOKEN)\b\s*[:=]\s*(["'`]?)([^\s"';,#`]+)/gi;
  for (const match of content.matchAll(sensitiveAssignment)) {
    if (content.slice(Math.max(0, match.index - 2), match.index) === "--") continue;
    const memberOwner = match[1] || "";
    const normalizedName = match[2].toUpperCase();
    const isGenericCredentialName = !EXPLICIT_SENSITIVE_ASSIGNMENT_NAMES.has(normalizedName);
    const isQuotedLiteral = Boolean(match[3]);
    const isRequestMemberRuntimeValue = /^(?:req|request)$/i.test(memberOwner) && !isQuotedLiteral;
    if (isGenericCredentialName && !isQuotedLiteral && (isRuntimeCredentialReference(match[4]) || isRequestMemberRuntimeValue)) continue;
    if (isMongoEnvironmentDescription(content, filePath, match)) continue;
    if (!isSafeEnvironmentExampleValue(match[4])) {
      return { detectionRule: "credential-assignment", line: lineNumberAt(content, match.index) };
    }
  }

  // A connection URI can be assigned to an innocuous variable name and still
  // embed credentials. Detect the URI itself before accepting the candidate.
  const credentialedMongoUri = content.match(/mongodb(?:\+srv)?:\/\/[^\s"'`/@:]+:[^\s"'`/@]+@[^\s"'`/]+/i);
  if (credentialedMongoUri) return { detectionRule: "credentialed-mongodb-uri", line: lineNumberAt(content, credentialedMongoUri.index) };

  if (filePath === ".env.example") {
    const genericEnvironmentToken = /\bTOKEN\b\s*[:=]\s*["']?([^\s"';,#]+)/gi;
    for (const match of content.matchAll(genericEnvironmentToken)) {
      if (!isSafeEnvironmentExampleValue(match[1])) {
        return { detectionRule: "credential-assignment", line: lineNumberAt(content, match.index) };
      }
    }
  }

  const providerKeyMatch = content.match(/\b(?:sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/);
  if (providerKeyMatch) return { detectionRule: "provider-key-pattern", line: lineNumberAt(content, providerKeyMatch.index) };

  // The same conservative assignment and provider-key checks apply to source
  // files. .env.example is intentionally allowed only through the same
  // placeholder rules; it is not a blanket exemption.
  return null;
}

function validateFiles(payload, errors) {
  if (!Array.isArray(payload.files)) return { files: [], paths: new Set(), totalBytes: 0 };

  const paths = new Set();
  const pathKeys = new Set();
  const files = [];
  let totalBytes = 0;

  payload.files.forEach((file, index) => {
    const filePath = `files[${index}]`;

    if (!isPlainObject(file)) {
      errors.push(validationError("INVALID_FILE", filePath, "Generated file must be an object."));
      return;
    }

    ["path", "language", "content"].forEach((field) => {
      if (!hasOwn(file, field)) {
        errors.push(validationError("MISSING_FILE_FIELD", `${filePath}.${field}`, `Generated file requires ${field}.`));
      }
    });

    const pathResult = validateGeneratedPath(file.path);
    if (!pathResult.valid) {
      errors.push(validationError(pathResult.error.code, `${filePath}.path`, pathResult.error.message));
    }

    const normalizedPath = pathResult.valid ? pathResult.normalizedPath : null;
    const pathKey = normalizedPath ? normalizedPath.toLowerCase() : null;
    if (pathKey && pathKeys.has(pathKey)) {
      errors.push(validationError("DUPLICATE_PATH", `${filePath}.path`, "Generated file path is duplicated."));
    }
    if (normalizedPath) {
      paths.add(normalizedPath);
      pathKeys.add(pathKey);
    }

    if (normalizedPath) validateLanguage(file.language, normalizedPath, errors, index);

    if (typeof file.content !== "string") {
      errors.push(validationError("INVALID_FILE_CONTENT", `${filePath}.content`, "Generated file content must be a string."));
    } else {
      if (!file.content.trim()) {
        errors.push(validationError("EMPTY_FILE", `${filePath}.content`, "Generated file content must not be empty."));
      }

      if (file.content.includes("\0")) {
        errors.push(validationError("INVALID_FILE_CONTENT", `${filePath}.content`, "Generated file content must be text without null bytes."));
      }

      const bytes = Buffer.byteLength(file.content, "utf8");
      totalBytes += bytes;
      if (bytes > MAX_FILE_BYTES) {
        errors.push(validationError("FILE_SIZE_EXCEEDED", `${filePath}.content`, `Generated file content may not exceed ${MAX_FILE_BYTES} bytes.`));
      }

      const sensitiveFinding = findSensitiveContent(file.content, normalizedPath);
      if (sensitiveFinding) {
        errors.push({
          ...validationError("SENSITIVE_CONTENT", `${filePath}.content`, "Generated file contains a prohibited secret or private key."),
          file: normalizedPath,
          line: sensitiveFinding.line,
          detectionRule: sensitiveFinding.detectionRule,
        });
      }
    }

    if (normalizedPath && hasSensitiveFileName(normalizedPath)) {
      errors.push(validationError("SENSITIVE_FILE", `${filePath}.path`, "Generated file name is not allowed."));
    }

    if (pathResult.valid && typeof file.language === "string" && typeof file.content === "string") {
      files.push({
        path: normalizedPath,
        language: file.language.trim().toLowerCase(),
        content: file.content,
      });
    }
  });

  if (totalBytes > MAX_TOTAL_BYTES) {
    errors.push(validationError("TOTAL_SIZE_EXCEEDED", "files", `Generated project content may not exceed ${MAX_TOTAL_BYTES} bytes.`));
  }

  return { files, paths, totalBytes };
}

function validateRequiredStructure(payload, files, paths, errors, contract) {
  const [frontendMainFiles, frontendAppFiles] = contract.frontendEntrypointFileGroups;
  const [backendServerFiles, backendAppFiles] = contract.backendEntrypointFileGroups;
  const entrypointFileSet = new Set(contract.entrypointFileGroups.flat());
  contract.requiredFiles
    .filter((requiredPath) => !entrypointFileSet.has(requiredPath))
    .forEach((requiredPath) => {
    if (!paths.has(requiredPath)) {
      errors.push(validationError("MISSING_REQUIRED_FILE", "files", `Required file is missing: ${requiredPath}.`));
    }
  });

  if (frontendMainFiles.every((filePath) => paths.has(filePath))) {
    errors.push(validationError("DUPLICATE_ENTRYPOINT_VARIANT", "files", "Only one frontend main entrypoint variant may be generated."));
  }

  if (!frontendMainFiles.some((filePath) => paths.has(filePath))) {
    errors.push(validationError("MISSING_REQUIRED_FILE", "files", "A frontend/src/main.jsx or frontend/src/main.tsx file is required."));
  }

  if (!frontendAppFiles.some((filePath) => paths.has(filePath))) {
    errors.push(validationError("MISSING_REQUIRED_FILE", "files", "A frontend/src/App.jsx or frontend/src/App.tsx file is required."));
  }

  if (contract.requiresBackend && !backendServerFiles.some((filePath) => paths.has(filePath))) {
    errors.push(validationError("MISSING_REQUIRED_FILE", "files", "A backend/src/server.js or backend/src/server.ts file is required."));
  }

  if (contract.requiresBackend && !backendAppFiles.some((filePath) => paths.has(filePath))) {
    errors.push(validationError("MISSING_REQUIRED_FILE", "files", "A backend/src/app.js or backend/src/app.ts file is required."));
  }

  const entrypoints = payload.project?.entrypoints;
  if (isPlainObject(entrypoints)) {
    const entrypointFields = contract.requiresBackend ? ["frontend", "backend"] : ["frontend"];
    entrypointFields.forEach((field) => {
      const entrypoint = entrypoints[field];
      const result = validateGeneratedPath(entrypoint);
      if (!result.valid) {
        errors.push(validationError(result.error.code, `project.entrypoints.${field}`, result.error.message));
      } else if (!paths.has(result.normalizedPath)) {
        errors.push(validationError("MISSING_ENTRYPOINT_FILE", `project.entrypoints.${field}`, "Declared entrypoint does not reference a generated file."));
      }
    });

    if (isNonEmptyString(entrypoints.frontend) && !frontendMainFiles.includes(entrypoints.frontend.trim())) {
      errors.push(validationError("INVALID_ENTRYPOINT", "project.entrypoints.frontend", "Frontend entrypoint must be frontend/src/main.jsx or frontend/src/main.tsx."));
    }

    if (isNonEmptyString(entrypoints.backend)
      && (!backendServerFiles || !backendServerFiles.includes(entrypoints.backend.trim()))) {
      errors.push(validationError("INVALID_ENTRYPOINT", "project.entrypoints.backend", "Backend entrypoint must be backend/src/server.js or backend/src/server.ts."));
    }
  }
}

function validatePackageFiles(payload, files, errors) {
  files.forEach((file, index) => {
    if (path.posix.basename(file.path) !== "package.json") return;
    const packageErrors = validatePackageJson(file.content, file.path);
    packageErrors.forEach((packageError) => {
      errors.push({
        ...packageError,
        path: packageError.path.replace(file.path, `files[${index}].content.${file.path}`),
      });
    });
  });
}

function validateGeneratedProject(payload, { generationPlan } = {}) {
  const errors = [];
  if (!validateTopLevel(payload, errors)) return { valid: false, errors, value: null };

  const contract = getProjectContract(generationPlan);
  validateProjectMetadata(payload.project, errors, contract);

  const { files, paths } = validateFiles(payload, errors);
  errors.push(...validateBackendSourceSyntax(files));
  errors.push(...validateCssSyntax(files));
  validatePackageFiles(payload, files, errors);
  validateRequiredStructure(payload, files, paths, errors, contract);

  if (errors.length > 0) return { valid: false, errors, value: null };

  return {
    valid: true,
    errors: [],
    value: {
      schemaVersion: 1,
      project: {
        name: payload.project.name.trim(),
        summary: payload.project.summary.trim(),
        stack: normalizeStack(payload.project.stack),
        entrypoints: {
          frontend: payload.project.entrypoints.frontend.trim(),
          ...(isNonEmptyString(payload.project.entrypoints.backend) ? { backend: payload.project.entrypoints.backend.trim() } : {}),
        },
      },
      files,
    },
  };
}

function validateGeneratedFileUpdates(files) {
  const errors = [];
  if (!Array.isArray(files) || files.length === 0) {
    errors.push(validationError("INVALID_FILES", "files", "Generated file updates must be a non-empty array."));
  } else if (files.length > MAX_FILES) {
    errors.push(validationError("FILE_COUNT_EXCEEDED", "files", `Generated file updates may contain at most ${MAX_FILES} files.`));
  }

  const checked = validateFiles({ files: Array.isArray(files) ? files : [] }, errors);
  return {
    valid: errors.length === 0,
    errors,
    value: checked.files,
  };
}

module.exports = {
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  validateGeneratedProject,
  validateGeneratedFileUpdates,
};
