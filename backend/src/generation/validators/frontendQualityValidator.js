const path = require("node:path");
const parser = require("@babel/parser");
const postcss = require("postcss");

const ENTRYPOINTS = ["frontend/src/main.jsx", "frontend/src/main.tsx", "frontend/src/main.js", "frontend/src/main.ts"];
const MODULE_EXTENSIONS = [".js", ".jsx", ".ts", ".tsx", ".mjs", ".json", ".css", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".woff", ".woff2", ".ttf", ".otf"];
const RESPONSIVE_VIEWPORTS = Object.freeze({ Desktop: 1440, Tablet: 768, Mobile: 390 });
const UTILITY_CLASS = /^(?:flex|inline-flex|grid|inline-grid|block|hidden|items-[\w-]+|justify-[\w-]+|gap-(?:\d|\[)|p[trblxy]?-(?:\d|\[)|m[trblxy]?-(?:\d|\[)|w-(?:full|screen|\d|\[)|h-(?:full|screen|\d|\[)|bg-[\w#\[]|text-(?:xs|sm|base|lg|xl|\d|white|black|transparent|[a-z]+-\d+)|rounded(?:-|$)|shadow(?:-|$)|font-(?:medium|semibold|bold|normal)|leading-[\w-]+|space-[xy]-)/i;

function normalizeFrontendPath(value) {
  const normalized = path.posix.normalize(value.replace(/\\/g, "/"));
  return normalized.startsWith("frontend/") && !normalized.includes("../") ? normalized : "";
}

function resolveImportPath(importer, specifier, files) {
  if (typeof specifier !== "string" || /^(?:[a-z]+:|\/\/)/i.test(specifier)) return "";
  const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
  let base;
  if (cleanSpecifier.startsWith("@/")) base = `frontend/src/${cleanSpecifier.slice(2)}`;
  else if (cleanSpecifier.startsWith("/src/")) base = `frontend${cleanSpecifier}`;
  else if (cleanSpecifier.startsWith(".")) base = path.posix.join(path.posix.dirname(importer), cleanSpecifier);
  else return "";

  const normalized = normalizeFrontendPath(base);
  return getImportCandidates(normalized).find((candidate) => files.has(candidate)) || "";
}

function getImportCandidates(normalized) {
  return [normalized, ...MODULE_EXTENSIONS.map((extension) => `${normalized}${extension}`), ...MODULE_EXTENSIONS.map((extension) => `${normalized}/index${extension}`)];
}

function importedSpecifiers(content) {
  const result = [];
  const pattern = /\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of content.matchAll(pattern)) result.push(match[1] || match[2] || match[3]);
  const cssImport = /@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?\s*;/g;
  for (const match of content.matchAll(cssImport)) result.push(match[1]);
  return result;
}

function findReachableFrontendFiles(files) {
  const byPath = new Map((files || []).map((file) => [file.path, file.content]));
  const entry = ENTRYPOINTS.find((candidate) => byPath.has(candidate));
  const reached = new Set();
  const unresolved = [];
  const caseMismatches = [];
  if (!entry) return { byPath, reached, unresolved };

  const visit = (filePath) => {
    if (reached.has(filePath)) return;
    reached.add(filePath);
    for (const specifier of importedSpecifiers(byPath.get(filePath) || "")) {
      const resolved = resolveImportPath(filePath, specifier, byPath);
      if (resolved) visit(resolved);
      else if (specifier.startsWith(".") || specifier.startsWith("@/") || specifier.startsWith("/src/")) {
        const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
        let base = cleanSpecifier.startsWith("@/") ? `frontend/src/${cleanSpecifier.slice(2)}`
          : cleanSpecifier.startsWith("/src/") ? `frontend${cleanSpecifier}`
            : path.posix.join(path.posix.dirname(filePath), cleanSpecifier);
        base = normalizeFrontendPath(base);
        const candidates = base ? getImportCandidates(base) : [];
        const actualPath = candidates.map((candidate) => [...byPath.keys()].find((existing) => existing.toLowerCase() === candidate.toLowerCase())).find(Boolean);
        if (actualPath) {
          caseMismatches.push({ importer: filePath, specifier, actualPath });
          visit(actualPath);
        } else {
          const explicitExtension = /\.(?:jsx?|tsx?)$/i.test(base);
          unresolved.push({
            importer: filePath,
            specifier,
            failure: "missing-local-file",
            candidates: candidates.slice(0, 20),
            expectedPath: explicitExtension ? base : null,
          });
        }
      }
    }
  };
  visit(entry);
  return { byPath, reached, unresolved, caseMismatches };
}

function classNames(source) {
  const names = [];
  const pattern = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\})/g;
  for (const match of source.matchAll(pattern)) names.push(...(match[1] || match[2] || match[3] || "").split(/\s+/).filter(Boolean));
  return names;
}

function parseFrontendComposition(source) {
  try {
    return parser.parse(source || "", {
      sourceType: "unambiguous",
      plugins: ["jsx", "typescript"],
    });
  } catch {
    return null;
  }
}

function walkFrontendAst(node, visitor) {
  if (!node || typeof node !== "object") return;
  visitor(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    if (Array.isArray(value)) {
      value.forEach((child) => walkFrontendAst(child, visitor));
    } else if (value && typeof value === "object" && typeof value.type === "string") {
      walkFrontendAst(value, visitor);
    }
  }
}

function jsxIdentifierName(node) {
  return node?.type === "JSXIdentifier" ? node.name : null;
}

function frontendCompositionMetadata(filePath, source, byPath) {
  const ast = parseFrontendComposition(source);
  if (!ast) return null;

  const imports = new Map();
  const jsxUses = [];
  const routeComponentNames = [];
  const directNavigationSets = [];
  const semanticLandmarks = new Set();
  let mainElementCount = 0;
  let hasRoutes = false;

  walkFrontendAst(ast, (node) => {
    if (node.type === "ImportDeclaration") {
      const resolved = resolveImportPath(filePath, node.source?.value, byPath);
      if (!resolved) return;
      node.specifiers?.forEach((specifier) => {
        if (specifier.local?.name) imports.set(specifier.local.name, resolved);
      });
      return;
    }

    if (node.type === "JSXElement" && jsxIdentifierName(node.openingElement?.name)?.toLowerCase() === "nav") {
      const ariaLabelAttribute = routeAttribute(node.openingElement, "aria-label");
      const ariaLabelledByAttribute = routeAttribute(node.openingElement, "aria-labelledby");
      const ariaLabel = staticRouteAttributeValue(ariaLabelAttribute);
      if (ariaLabelledByAttribute
        || (ariaLabelAttribute && (!ariaLabel || /\b(?:breadcrumb|pagination|tabs?|secondary|section|local)\b/i.test(ariaLabel)))) return;
      const destinations = new Set();
      walkFrontendAst(node, (child) => {
        if (child.type !== "JSXOpeningElement") return;
        const childName = jsxIdentifierName(child.name);
        if (!childName || !["a", "Link", "NavLink"].includes(childName)) return;
        const attribute = routeAttribute(child, childName === "a" ? "href" : "to");
        const destination = normalizeRoutePath(staticRouteAttributeValue(attribute));
        if (destination) destinations.add(destination);
      });
      if (destinations.size >= 2) directNavigationSets.push([...destinations].sort());
      return;
    }

    if (node.type !== "JSXOpeningElement") return;
    const name = jsxIdentifierName(node.name);
    if (!name) return;
    const lowerName = name.toLowerCase();
    if (["header", "nav", "footer", "main"].includes(lowerName)) semanticLandmarks.add(lowerName);
    if (name === "main") mainElementCount += 1;
    if (name === "Routes" || name === "Route") hasRoutes = true;
    if (name !== "Route") {
      jsxUses.push(name);
      return;
    }

    const elementAttribute = node.attributes?.find((attribute) => attribute.name?.name === "element");
    const elementName = elementAttribute?.value?.expression?.openingElement?.name;
    const routeComponentName = jsxIdentifierName(elementName);
    if (routeComponentName) routeComponentNames.push(routeComponentName);
  });

  return {
    path: filePath,
    source,
    imports,
    jsxUses,
    routeComponentNames,
    directNavigationSets,
    semanticLandmarks,
    mainElementCount,
    hasRoutes,
  };
}

function componentShellKind(filePath, composition) {
  const baseName = path.posix.basename(filePath).replace(/\.[^.]+$/, "").toLowerCase();
  if (composition?.semanticLandmarks?.has("header")
    && (baseName === "header" || composition.semanticLandmarks.has("nav"))) return "header";
  if (composition?.semanticLandmarks?.has("footer")) return "footer";
  return null;
}

function sharedShellOwnershipIssues(files, reachedFiles, options = {}) {
  const byPath = new Map((files || []).map((file) => [file.path, file.content || ""]));
  const sourcePaths = [...(reachedFiles || byPath.keys())].filter((filePath) => /\.(?:jsx?|tsx?)$/i.test(filePath));
  const metadata = new Map();

  for (const filePath of sourcePaths) {
    const details = frontendCompositionMetadata(filePath, byPath.get(filePath) || "", byPath);
    if (details) metadata.set(filePath, details);
  }

  const applicationShells = [...metadata.values()].filter((details) => {
    const baseName = path.posix.basename(details.path).replace(/\.[^.]+$/, "").toLowerCase();
    return baseName === "app" || details.hasRoutes;
  });
  if (!applicationShells.length) return [];

  const mounts = new Map();
  for (const details of metadata.values()) {
    for (const localName of details.jsxUses) {
      const targetPath = details.imports.get(localName);
      if (!targetPath) continue;
      const kind = componentShellKind(targetPath, metadata.get(targetPath));
      if (!kind) continue;
      const entries = mounts.get(targetPath) || [];
      if (!entries.some((entry) => entry.ownerPath === details.path)) {
        entries.push({ ownerPath: details.path, kind, localName });
      }
      mounts.set(targetPath, entries);
    }
  }

  const issues = [];
  for (const [shellPath, entries] of mounts) {
    const shellKind = entries[0]?.kind;
    const applicationMounts = entries.filter((entry) => applicationShells.some((app) => app.path === entry.ownerPath));
    const pageMounts = entries.filter((entry) => !applicationShells.some((app) => app.path === entry.ownerPath));
    if (applicationMounts.length && pageMounts.length) {
      const ownerPaths = [...new Set([
        ...applicationMounts.map((entry) => entry.ownerPath),
        ...pageMounts.map((entry) => entry.ownerPath),
      ])].slice(0, 8);
      issues.push({
        code: `DUPLICATE_SHARED_${shellKind.toUpperCase()}`,
        path: shellPath,
        shellComponent: shellPath,
        conflictingOwners: ownerPaths,
        affectedFiles: [shellPath, ...ownerPaths].slice(0, 9),
        message: `The shared ${shellKind} component is mounted by the application shell and by reachable page components. Keep one shared ${shellKind} owner in the rendered composition.`,
      });
    }
  }

  const routePages = new Set();
  for (const app of applicationShells) {
    for (const localName of app.routeComponentNames) {
      const routePath = app.imports.get(localName);
      if (routePath) routePages.add(routePath);
    }
  }
  if (options.sharedNavigationRequired === true && routePages.size > 1) {
    const navigationOwners = new Map();
    for (const routePath of routePages) {
      const page = metadata.get(routePath);
      for (const destinations of page?.directNavigationSets || []) {
        const signature = destinations.join("\n");
        const owners = navigationOwners.get(signature) || [];
        if (!owners.includes(routePath)) owners.push(routePath);
        navigationOwners.set(signature, owners);
      }
    }
    for (const [signature, owners] of navigationOwners) {
      if (owners.length < 2) continue;
      const routePageFiles = owners.slice(0, 8);
      const applicationShellFiles = applicationShells
        .map((details) => details.path)
        .filter((filePath) => !routePageFiles.includes(filePath))
        .slice(0, 2);
      const affectedFiles = [...routePageFiles, ...applicationShellFiles].slice(0, 10);
      issues.push({
        code: "DUPLICATE_PAGE_NAVIGATION",
        path: routePageFiles[0],
        affectedFiles,
        routePageFiles,
        navigationDestinations: signature.split("\n").slice(0, 8),
        message: "Multiple routed pages inline the same site-wide navigation destinations despite the accepted shared-navigation contract. Move that navigation into one reusable shared shell component so its structure and styling stay consistent across pages.",
      });
      break;
    }
  }
  const appOwnsMain = applicationShells.some((details) => details.mainElementCount > 0 && details.hasRoutes);
  if (appOwnsMain) {
    const renderedComponentPaths = (rootPaths) => {
      const rendered = new Set();
      const visit = (filePath) => {
        if (rendered.has(filePath)) return;
        rendered.add(filePath);
        const composition = metadata.get(filePath);
        if (!composition) return;
        for (const localName of [...composition.jsxUses, ...composition.routeComponentNames]) {
          const targetPath = composition.imports.get(localName);
          if (targetPath && metadata.has(targetPath)) visit(targetPath);
        }
      };
      rootPaths.forEach(visit);
      return rendered;
    };
    const reportedMainOwners = new Set();
    for (const applicationShell of applicationShells) {
      const composedPaths = renderedComponentPaths([applicationShell.path]);
      for (const composedPath of composedPaths) {
        if (composedPath === applicationShell.path || reportedMainOwners.has(composedPath)) continue;
        const composition = metadata.get(composedPath);
        if (!composition?.mainElementCount) continue;
        reportedMainOwners.add(composedPath);
        const routeOwner = [...routePages].find((routePath) => renderedComponentPaths([routePath]).has(composedPath));
        const affectedFiles = routeOwner && routeOwner !== composedPath
          ? [routeOwner, composedPath]
          : [composedPath];
        issues.push({
          code: "NESTED_PAGE_MAIN_LANDMARK",
          path: composedPath,
          affectedFiles,
          message: routeOwner && routeOwner !== composedPath
            ? "A rendered page or shared child declares a main landmark while the application shell already wraps the routes in main. Keep one main landmark in the composed route tree and use section or div elements for nested content."
            : "A routed page or rendered shared child declares a main landmark while the application shell already wraps the routes in main. Keep one main landmark in the composed route tree and use section or div elements for nested content.",
        });
      }
    }
  }

  return issues;
}

function hasCssInJsStyling(source) {
  if (/(?:from\s*["'](?:styled-components|@emotion\/(?:react|styled)|@mui\/system|@stitches\/react|goober|styled-jsx)["']|import\s*["'](?:styled-components|@emotion\/(?:react|styled)|@mui\/system|@stitches\/react|goober|styled-jsx)["'])/i.test(source)) return true;
  return /\bstyled\s*(?:\.|\()|\b(?:css|createGlobalStyle)\s*`|\bmakeStyles\s*\(/.test(source);
}

function cssHasClassRule(css, className) {
  const baseClass = className.split(":").at(-1);
  const escaped = baseClass.replace(/([!#$%&()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
  return new RegExp(`\\.${escaped}(?=[\\s.{:#\\[]|$)`).test(css);
}

function cssRuleBlocks(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1].trim(), body: match[2] }));
}

function mediaRuleBlocks(css) {
  const blocks = [];
  const mediaStart = /@media\b[^{}]*\{/gi;
  let match;
  while ((match = mediaStart.exec(css))) {
    let depth = 1;
    let index = mediaStart.lastIndex;
    while (index < css.length && depth) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    if (depth === 0) blocks.push(...cssRuleBlocks(css.slice(mediaStart.lastIndex, index - 1)));
    mediaStart.lastIndex = index;
  }
  return blocks;
}

function normalizeResponsiveDevices(devices) {
  if (!Array.isArray(devices)) return [];
  return [...new Set(devices
    .filter((device) => typeof device === "string")
    .map((device) => Object.keys(RESPONSIVE_VIEWPORTS).find((name) => name.toLowerCase() === device.trim().toLowerCase()))
    .filter(Boolean))];
}

function responsiveMediaRuleBlocks(css, viewport) {
  const blocks = [];
  const mediaStart = /@media\b([^{}]*)\{/gi;
  let match;
  while ((match = mediaStart.exec(css))) {
    const condition = match[1] || "";
    const maxMatch = condition.match(/\bmax-width\s*:\s*(\d+(?:\.\d+)?)\s*(px|rem|em)\b/i);
    if (!maxMatch) continue;
    const minMatch = condition.match(/\bmin-width\s*:\s*(\d+(?:\.\d+)?)\s*(px|rem|em)\b/i);
    const toPixels = (value, unit) => Number(value) * (unit.toLowerCase() === "px" ? 1 : 16);
    const maxWidth = toPixels(maxMatch[1], maxMatch[2]);
    const minWidth = minMatch ? toPixels(minMatch[1], minMatch[2]) : 0;
    let depth = 1;
    let index = mediaStart.lastIndex;
    while (index < css.length && depth) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    if (depth === 0 && minWidth <= viewport && maxWidth >= viewport) {
      blocks.push(...cssRuleBlocks(css.slice(mediaStart.lastIndex, index - 1)));
    }
    mediaStart.lastIndex = index;
  }
  return blocks;
}

function responsiveImageDistortionIssues(source, css, smallestViewport) {
  const blocks = cssRuleBlocks(css);
  const issues = [];
  const staticNumericAttribute = (tag, name) => {
    const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"(\\d+(?:\\.\\d+)?)"|'(\\d+(?:\\.\\d+)?)'|\\{\\s*(\\d+(?:\\.\\d+)?)\\s*\\})`, "i"));
    return match ? Number(match[1] || match[2] || match[3]) : null;
  };
  const selectorTargetsImage = (selector, classNames) => /(?:^|[\s>+~,])img(?:$|[\s.#:[>+~])/i.test(selector)
    || classNames.some((className) => {
      const escaped = className.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
      return new RegExp("\\." + escaped + "(?:$|[\\s.#:[>+~])").test(selector);
    });

  for (const imageMatch of source.matchAll(/<img\b[^>]*>/gi)) {
    const tag = imageMatch[0];
    const intrinsicWidth = staticNumericAttribute(tag, "width");
    const intrinsicHeight = staticNumericAttribute(tag, "height");
    if (!Number.isFinite(intrinsicWidth) || !Number.isFinite(intrinsicHeight) || intrinsicWidth <= 0 || intrinsicHeight <= 0) continue;

    const styleMatch = tag.match(/\bstyle\s*=\s*(?:\{\{([\s\S]*?)\}\}|(["'])([\s\S]*?)\2)/i);
    const style = styleMatch ? (styleMatch[1] ?? styleMatch[3] ?? "") : "";
    if (!/\b(?:width|maxWidth|max-width)\s*:\s*(?:["'])?100%(?:["'])?/i.test(style)) continue;
    const heightMatch = style.match(/\bheight\s*:\s*(?:(?:["'])(\d+(?:\.\d+)?)px(?:["'])|(\d+(?:\.\d+)?)px\b|(\d+(?:\.\d+)?)(?=\s*[,;}]))/i);
    if (!heightMatch) continue;

    const attributes = parseJsxAttributes(tag);
    const classNames = (attributes.className || "").split(/\s+/).filter(Boolean);
    const hasExplicitObjectFit = /\b(?:objectFit|object-fit)\s*:/i.test(style)
      || blocks.some((block) => /\bobject-fit\s*:/i.test(block.body)
        && block.selector.split(",").some((selector) => selectorTargetsImage(selector.trim(), classNames)));
    if (hasExplicitObjectFit) continue;

    const fixedHeight = Number(heightMatch[1] || heightMatch[2] || heightMatch[3]);
    const proportionalHeight = smallestViewport * intrinsicHeight / intrinsicWidth;
    if (!Number.isFinite(fixedHeight) || Math.abs(proportionalHeight - fixedHeight) <= 2) continue;

    issues.push({
      code: "RESPONSIVE_IMAGE_DISTORTION",
      selector: classNames.length ? `.${classNames[0]}` : "img",
      intrinsicSize: `${intrinsicWidth}x${intrinsicHeight}`,
      viewport: `${smallestViewport}px`,
      renderedHeight: `${fixedHeight}px`,
      expectedHeight: `${Math.round(proportionalHeight)}px`,
      expectedCorrection: "Use height:auto or preserve the intrinsic ratio; declare object-fit only when intentional cropping or fitting is required.",
      message: `A responsive ${intrinsicWidth}x${intrinsicHeight} image is forced to ${fixedHeight}px at the selected ${smallestViewport}px viewport, instead of its proportional ${Math.round(proportionalHeight)}px height, without an explicit object-fit rule.`,
    });
  }
  return issues.slice(0, 8);
}

function responsiveNavigationAccessibilityIssues(source, css, smallestViewport, metadata = {}) {
  if (metadata.sharedNavigationRequired !== true) return [];
  const navigationPattern = /<nav\b([^>]*)>([\s\S]*?)<\/nav\s*>/gi;
  const navigations = [];
  for (const match of source.matchAll(navigationPattern)) {
    const attributes = match[1] || "";
    const parsedAttributes = parseJsxAttributes(attributes);
    const destinations = [];
    for (const linkMatch of match[2].matchAll(/<(a|Link|NavLink)\b([^>]*)>/gi)) {
      const linkAttributes = parseJsxAttributes(linkMatch[2]);
      const rawDestination = linkAttributes.href ?? linkAttributes.to;
      if (typeof rawDestination !== "string" || !rawDestination.trim()) continue;
      const destination = rawDestination.trim().startsWith("#")
        ? rawDestination.trim().split(/[?#]/, 1)[0]
        : normalizeRoutePath(rawDestination.trim()) || (/^(?:https?:|mailto:)/i.test(rawDestination.trim()) ? rawDestination.trim() : null);
      if (destination && !destinations.includes(destination)) destinations.push(destination);
    }
    if (destinations.length < 2) continue;
    navigations.push({
      source: match[0],
      id: parsedAttributes.id || "",
      classes: (parsedAttributes.className || "").split(/\s+/).filter(Boolean),
      destinations,
    });
  }
  if (!navigations.length) return [];

  const mediaRules = responsiveMediaRuleBlocks(css, smallestViewport);
  const selectorMatchesNavigation = (selector, navigation) => {
    const selectors = selector.split(",").map((value) => value.trim()).filter(Boolean);
    const tokens = ["nav", ...(navigation.id ? [`#${navigation.id}`] : []), ...navigation.classes.map((name) => `.${name}`)];
    return selectors.some((candidate) => tokens.some((token) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[\\s>+~])${escaped}(?:$|[\\s.#:[>+~])`, "i").test(candidate);
    }));
  };
  const isHidden = (navigation) => mediaRules.some((rule) => selectorMatchesNavigation(rule.selector, navigation)
    && (/(?:display|visibility|content-visibility)\s*:\s*(?:none|hidden)\b/i.test(rule.body)
      || /(?:height|max-height)\s*:\s*0(?:px|rem|em|%)?\b/i.test(rule.body) && /overflow(?:-y)?\s*:\s*(?:hidden|clip)\b/i.test(rule.body)));
  const hasControlledToggle = (navigation) => {
    if (!navigation.id) return false;
    for (const buttonMatch of source.matchAll(/<button\b([^>]*)>/gi)) {
      const attributes = buttonMatch[1] || "";
      const controls = attributes.match(/\baria-controls\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*["']([^"']+)["']\s*\})/i);
      if (!controls || (controls[1] || controls[2] || controls[3]) !== navigation.id) continue;
      if (/\baria-expanded\s*=/.test(attributes) && /\bonClick\s*=/.test(attributes)) return true;
    }
    return false;
  };

  const issues = [];
  for (const navigation of navigations) {
    if (!isHidden(navigation)) continue;
    const destinationSet = new Set(navigation.destinations);
    const hasVisibleAlternativeNavigation = navigations.some((candidate) => candidate !== navigation
      && !isHidden(candidate)
      && navigation.destinations.every((destination) => candidate.destinations.includes(destination)));
    const sourceWithoutNavigation = source.replace(navigation.source, "");
    const hasAlternativeDestination = navigation.destinations.every((destination) => {
      const escaped = destination.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:href|to)\\s*=\\s*(?:["']${escaped}["']|\\{\\s*["']${escaped}["']\\s*\\})`, "i").test(sourceWithoutNavigation);
    });
    if (hasVisibleAlternativeNavigation || hasAlternativeDestination || hasControlledToggle(navigation)) continue;
    issues.push({
      code: "RESPONSIVE_NAVIGATION_INACCESSIBLE",
      path: metadata.navigationComponentPath || null,
      componentPath: metadata.navigationComponentPath || null,
      selector: navigation.id ? `#${navigation.id}` : navigation.classes.length ? `.${navigation.classes[0]}` : "nav",
      viewport: `${smallestViewport}px`,
      navigationDestinations: [...destinationSet].slice(0, 8),
      expectedCorrection: "Keep the navigation visible, allow intentional scrolling, or provide a functional button with aria-controls and aria-expanded for the hidden navigation.",
      message: `The only navigation path to ${[...destinationSet].slice(0, 8).join(", ")} is hidden at the selected ${smallestViewport}px viewport without an accessible alternative.`,
    });
  }
  return issues;
}

function responsiveTypographyIssues(source, css, smallestViewport) {
  const blocks = cssRuleBlocks(css);
  const mobileBlocks = responsiveMediaRuleBlocks(css, smallestViewport);
  const parseLength = (styles, propertyPattern, baseFontSize = null) => {
    const match = styles.match(new RegExp("(?:^|[;,{])\\s*(?:" + propertyPattern + ")\\s*:\\s*[\"']?(-?\\d+(?:\\.\\d+)?)(px|rem|em)[\"']?", "i"));
    if (!match) return null;
    const value = Number(match[1]);
    if (!Number.isFinite(value)) return null;
    if (match[2].toLowerCase() === "px") return value;
    if (match[2].toLowerCase() === "rem") return value * 16;
    return Number.isFinite(baseFontSize) ? value * baseFontSize : null;
  };
  const selectorTargetsHeading = (selector, tagName, attributes) => {
    if (new RegExp("(?:^|[\\s>+~,])" + tagName + "(?:$|[\\s.#:[>+~])", "i").test(selector)) return true;
    const classes = (attributes.className || "").split(/\s+/).filter(Boolean);
    if (classes.some((className) => {
      const escaped = className.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
      return new RegExp("\\." + escaped + "(?:$|[\\s.#:[>+~])").test(selector);
    })) return true;
    if (!attributes.id) return false;
    const escapedId = attributes.id.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
    return new RegExp("#" + escapedId + "(?:$|[\\s.#:[>+~])").test(selector);
  };
  const matches = (rules, tagName, attributes) => rules.filter((block) => block.selector
    .split(",")
    .some((selector) => selectorTargetsHeading(selector.trim(), tagName, attributes)));
  const issues = [];

  for (const headingMatch of source.matchAll(/<(h[1-6])\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    const tagName = headingMatch[1].toLowerCase();
    const rawTag = headingMatch[0];
    const attributes = parseJsxAttributes(headingMatch[2] || "");
    if (/\b(?:aria-hidden|role)\s*=\s*(?:["'](?:true|presentation|none)["']|\{\s*["'](?:true|presentation|none)["']\s*\})/i.test(headingMatch[2] || "")) continue;

    const styleMatch = rawTag.match(/\bstyle\s*=\s*(?:\{\{([\s\S]*?)\}\}|(["'])([\s\S]*?)\2)/i);
    const inlineStyle = styleMatch ? (styleMatch[1] ?? styleMatch[3] ?? "") : "";
    const headingRules = matches(blocks, tagName, attributes);
    const mobileHeadingRules = matches(mobileBlocks, tagName, attributes);
    const stylesheetStyle = headingRules.map((block) => block.body).join(";");
    const mobileStyle = mobileHeadingRules.map((block) => block.body).join(";");
    const combinedStyle = [inlineStyle, stylesheetStyle].filter(Boolean).join(";");
    const hasInlineNoWrap = /\b(?:whiteSpace|white-space|textWrap|text-wrap)\s*:\s*(?:["'])?nowrap\b/i.test(inlineStyle);
    const hasNoWrap = /\b(?:whiteSpace|white-space|textWrap|text-wrap)\s*:\s*(?:["'])?nowrap\b/i.test(combinedStyle);
    if (!hasNoWrap) continue;
    if (!hasInlineNoWrap && /\b(?:white-space|text-wrap)\s*:\s*(?:normal|pre-wrap|wrap|balance|pretty)\b/i.test(mobileStyle)) continue;
    if (/(?:overflow(?:-x|X)?|text-overflow)\s*:\s*(?:["'])?(?:hidden|clip|auto|scroll|ellipsis)\b/i.test(combinedStyle)) continue;

    const text = (headingMatch[3] || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\{[\s\S]*?\}/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const longestToken = text.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length)[0] || "";
    if (longestToken.length < 2) continue;

    const fontSize = parseLength(combinedStyle, "fontSize|font-size");
    const letterSpacing = parseLength(combinedStyle, "letterSpacing|letter-spacing", fontSize);
    if (!Number.isFinite(letterSpacing) || letterSpacing <= 0) continue;
    const spacingWidth = Math.max(0, longestToken.length - 1) * letterSpacing;
    if (spacingWidth <= smallestViewport) continue;

    issues.push({
      code: "RESPONSIVE_TYPOGRAPHY_OVERFLOW",
      selector: tagName,
      token: longestToken.slice(0, 120),
      tokenLength: longestToken.length,
      letterSpacing: String(letterSpacing) + "px",
      spacingWidth: String(Math.round(spacingWidth)) + "px",
      viewport: String(smallestViewport) + "px",
      expectedCorrection: "Allow the heading to wrap or reduce the responsive letter spacing; keep intentional display sizing when it remains within the available width.",
      message: "A non-wrapping " + tagName + " token requires at least " + Math.round(spacingWidth) + "px from its explicit letter spacing alone, exceeding the selected " + smallestViewport + "px viewport.",
    });
  }
  return issues.slice(0, 8);
}

function responsiveGridOverflowIssues(css, smallestViewport) {
  const blocks = cssRuleBlocks(css);
  const mobileBlocks = responsiveMediaRuleBlocks(css, smallestViewport);
  const gridTrackMinimum = (body) => {
    const declaration = body.match(/\bgrid-template-columns\s*:\s*([^;]+)/i)?.[1]?.trim() || "";
    if (!declaration || /\brepeat\s*\(\s*(?:auto-fit|auto-fill)\b/i.test(declaration)) return null;
    const repeatMinmax = declaration.match(/^\s*repeat\s*\(\s*(\d+)\s*,\s*minmax\s*\(\s*(\d+(?:\.\d+)?)px\b/i);
    if (repeatMinmax) return Number(repeatMinmax[1]) * Number(repeatMinmax[2]);
    const repeatFixed = declaration.match(/^\s*repeat\s*\(\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)px\s*\)\s*$/i);
    if (repeatFixed) return Number(repeatFixed[1]) * Number(repeatFixed[2]);
    const explicitPixels = [...declaration.matchAll(/(\d+(?:\.\d+)?)px\b/gi)].map((match) => Number(match[1]));
    return explicitPixels.length ? explicitPixels.reduce((total, value) => total + value, 0) : null;
  };
  const sameSelector = (left, right) => left.trim().replace(/\s+/g, " ") === right.trim().replace(/\s+/g, " ");
  const hasMobileAdaptation = (selector) => mobileBlocks.some((block) => {
    if (!sameSelector(block.selector, selector)) return false;
    if (/\bdisplay\s*:\s*(?:block|flex|inline-flex)\b/i.test(block.body)) return true;
    const mobileMinimum = gridTrackMinimum(block.body);
    return /\bgrid-template-columns\s*:/i.test(block.body)
      && (mobileMinimum === null || mobileMinimum <= smallestViewport);
  });
  const issues = [];

  for (const block of blocks) {
    if (!/\bdisplay\s*:\s*(?:grid|inline-grid)\b/i.test(block.body)
      || !/\bgrid-template-columns\s*:/i.test(block.body)
      || /\boverflow(?:-x|X)?\s*:\s*(?:auto|scroll)\b/i.test(block.body)
      || blocks.some((candidate) => sameSelector(candidate.selector, block.selector)
        && /\boverflow(?:-x|X)?\s*:\s*(?:auto|scroll)\b/i.test(candidate.body))) continue;
    const minimum = gridTrackMinimum(block.body);
    if (!Number.isFinite(minimum) || minimum <= smallestViewport || hasMobileAdaptation(block.selector)) continue;
    issues.push({
      code: "RESPONSIVE_GRID_OVERFLOW",
      selector: block.selector.slice(0, 160),
      trackMinimum: String(Math.round(minimum)) + "px",
      viewport: String(smallestViewport) + "px",
      expectedCorrection: "Collapse the fixed tracks at the selected narrow viewport, use an adaptive track definition, or declare intentional horizontal scrolling for the grid.",
      message: "Grid " + block.selector.slice(0, 120) + " reserves at least " + Math.round(minimum) + "px of columns against the selected " + smallestViewport + "px viewport without a narrow-viewport adaptation or explicit horizontal scrolling.",
    });
  }
  return issues.slice(0, 8);
}

function responsiveFlexOverflowIssues(sources, css, smallestViewport) {
  const blocks = cssRuleBlocks(css);
  const mobileBlocks = responsiveMediaRuleBlocks(css, smallestViewport);
  const selectorClasses = (selector) => selector.match(/\.[A-Za-z_][\w-]*/g)?.map((value) => value.slice(1)) || [];
  const sameSelector = (left, right) => left.trim().replace(/\s+/g, " ") === right.trim().replace(/\s+/g, " ");
  const fixedChildMinimum = (body) => {
    const values = [];
    const fixedFlex = body.match(/\bflex\s*:\s*0\s+0\s+(\d+(?:\.\d+)?)px\b/i);
    const minimumWidth = body.match(/\bmin-width\s*:\s*(\d+(?:\.\d+)?)px\b/i);
    if (fixedFlex) values.push(Number(fixedFlex[1]));
    if (minimumWidth) values.push(Number(minimumWidth[1]));
    return values.length ? Math.max(...values) : null;
  };
  const fixedGap = (body) => {
    const match = body.match(/\b(?:gap|column-gap)\s*:\s*(\d+(?:\.\d+)?)px\b/i);
    return match ? Number(match[1]) : 0;
  };
  // A fixed minimum constrains siblings in the same flex container. Counting
  // occurrences across unrelated pages gives a fictitious width.
  const rows = new Map();
  const classes = (node) => {
    const value = node.openingElement?.attributes.find((attr) => attr.name?.name === "className")?.value;
    const literal = value?.type === "JSXExpressionContainer" ? value.expression : value;
    return literal?.type === "StringLiteral" ? literal.value.split(/\s+/).filter(Boolean) : [];
  };
  for (const moduleSource of sources) {
    const ast = parseFrontendComposition(moduleSource);
    if (!ast) continue;
    walkFrontendAst(ast, (node) => {
      if (node.type !== "JSXElement") return;
      const counts = new Map();
      for (const child of node.children) {
        for (const name of new Set(classes(child))) counts.set(name, (counts.get(name) || 0) + 1);
      }
      for (const parent of classes(node)) {
        if (!rows.has(parent)) rows.set(parent, new Map());
        const maxima = rows.get(parent);
        for (const [name, count] of counts) maxima.set(name, Math.max(count, maxima.get(name) || 0));
      }
    });
  }
  const hasMobileAdaptation = (selector) => mobileBlocks.some((block) => sameSelector(block.selector, selector)
    && (/\bflex-wrap\s*:\s*wrap(?:-reverse)?\b/i.test(block.body)
      || /\bflex-direction\s*:\s*column\b/i.test(block.body)
      || /\bdisplay\s*:\s*(?:block|grid)\b/i.test(block.body)));
  const issues = [];

  for (const parent of blocks) {
    if (!/\bdisplay\s*:\s*(?:flex|inline-flex)\b/i.test(parent.body)
      || /\bflex-direction\s*:\s*column\b/i.test(parent.body)
      || /\bflex-wrap\s*:\s*wrap(?:-reverse)?\b/i.test(parent.body)
      || /\boverflow(?:-x|X)?\s*:\s*(?:auto|scroll)\b/i.test(parent.body)
      || blocks.some((candidate) => sameSelector(candidate.selector, parent.selector)
        && /\boverflow(?:-x|X)?\s*:\s*(?:auto|scroll)\b/i.test(candidate.body))
      || hasMobileAdaptation(parent.selector)) continue;

    const parentClasses = selectorClasses(parent.selector);
    if (!parentClasses.length) continue;
    const childRules = blocks.filter((child) => {
      const childClasses = selectorClasses(child.selector);
      return childClasses.length > 0
        && childClasses.some((className) => !parentClasses.includes(className))
        && Number.isFinite(fixedChildMinimum(child.body));
    });
    for (const child of childRules) {
      const childClass = selectorClasses(child.selector).find((className) => !parentClasses.includes(className));
      const childCount = parentClasses.reduce((maximum, name) => Math.max(maximum, rows.get(name)?.get(childClass) || 0), 0);
      const itemMinimum = fixedChildMinimum(child.body);
      if (!childClass || childCount < 2 || !Number.isFinite(itemMinimum)) continue;
      const gap = fixedGap(parent.body);
      const requiredWidth = itemMinimum * childCount + gap * Math.max(0, childCount - 1);
      if (requiredWidth <= smallestViewport) continue;
      issues.push({
        code: "RESPONSIVE_FLEX_OVERFLOW",
        selector: parent.selector.slice(0, 160),
        childSelector: child.selector.slice(0, 160),
        itemMinimum: String(Math.round(itemMinimum)) + "px",
        itemCount: childCount,
        gap: String(Math.round(gap)) + "px",
        requiredWidth: String(Math.round(requiredWidth)) + "px",
        viewport: String(smallestViewport) + "px",
        expectedCorrection: "Allow the flex row to wrap or stack at the selected narrow viewport, reduce fixed child minimums, or declare intentional horizontal scrolling.",
        message: "Non-wrapping flex row " + parent.selector.slice(0, 120) + " requires at least " + Math.round(requiredWidth) + "px for " + childCount + " fixed-width children against the selected " + smallestViewport + "px viewport.",
      });
      break;
    }
  }
  return issues.slice(0, 8);
}

function responsivePositioningOverlapIssues(source, css, smallestViewport) {
  const blocks = cssRuleBlocks(css);
  const mobileBlocks = responsiveMediaRuleBlocks(css, smallestViewport);
  const parsePixels = (styles, propertyPattern) => {
    const match = styles.match(new RegExp("\\b(?:" + propertyPattern + ")\\s*:\\s*[\"']?(-?\\d+(?:\\.\\d+)?)(?:px)?\\b", "i"));
    return match ? Number(match[1]) : null;
  };
  const parseLengthToken = (value) => {
    const match = String(value || "").trim().match(/^(-?\d+(?:\.\d+)?)(?:px)?$/i);
    return match ? Number(match[1]) : null;
  };
  const topSpacing = (styles, propertyPattern) => {
    const direct = parsePixels(styles, propertyPattern + "Top|" + propertyPattern + "-top");
    if (Number.isFinite(direct)) return direct;
    const shorthand = styles.match(new RegExp("\\b(?:" + propertyPattern + ")\\s*:\\s*[\"']?([^;}]*)", "i"))?.[1]?.trim();
    if (!shorthand) return null;
    const values = shorthand.split(/\s+/).filter(Boolean).map(parseLengthToken);
    if (!values.length || values.some((value) => !Number.isFinite(value))) return null;
    return values[0];
  };
  const selectorMatchesElement = (selector, tagName, attributes) => {
    if (new RegExp("(?:^|[\\s>+~,])" + tagName + "(?:$|[\\s.#:[>+~])", "i").test(selector)) return true;
    const parsed = parseJsxAttributes(attributes);
    const classes = (parsed.className || "").split(/\s+/).filter(Boolean);
    if (classes.some((className) => selector.includes("." + className))) return true;
    return Boolean(parsed.id && selector.includes("#" + parsed.id));
  };
  const matchingRules = (tagName, attributes, rules = blocks) => rules
    .filter((block) => block.selector.split(",").some((selector) => selectorMatchesElement(selector.trim(), tagName, attributes)));
  const headers = [...source.matchAll(/<header\b([^>]*)>/gi)].map((match) => ({ attributes: match[1] || "", source: match[0] }));
  if (!headers.length) return [];
  const mainMatch = source.match(/<main\b([^>]*)>([\s\S]*?)<\/main\s*>/i);
  if (!mainMatch) return [];
  const firstHeading = mainMatch[2].match(/^\s*<(h[1-6])\b([^>]*)>/i);
  if (!firstHeading) return [];

  const issues = [];
  for (const header of headers) {
    const headerRules = matchingRules("header", header.attributes);
    const fixedHeader = headerRules.find((block) => /\bposition\s*:\s*fixed\b/i.test(block.body));
    if (!fixedHeader) continue;
    const top = parsePixels(fixedHeader.body, "top");
    let height = parsePixels(fixedHeader.body, "height");
    const zIndex = parsePixels(fixedHeader.body, "z-index|zIndex");
    if (top !== 0 || !Number.isFinite(height) || height <= 0 || !Number.isFinite(zIndex) || zIndex <= 0) continue;
    if (!/\bbackground(?:-color)?\s*:\s*(?!transparent\b|none\b)[^;]+/i.test(headerRules.map((block) => block.body).join(";"))) continue;

    const mobileHeader = mobileBlocks.find((block) => sameSelectorForPositioning(block.selector, fixedHeader.selector));
    if (mobileHeader && /\bposition\s*:\s*(?:static|relative)\b/i.test(mobileHeader.body)) continue;
    if (mobileHeader) {
      const mobileHeight = parsePixels(mobileHeader.body, "height");
      if (Number.isFinite(mobileHeight) && mobileHeight > 0) height = mobileHeight;
    }

    const mainAttributes = mainMatch[1] || "";
    const mainStyles = [...matchingRules("main", mainAttributes), ...matchingRules("main", mainAttributes, mobileBlocks)]
      .map((block) => block.body)
      .join(";");
    const headingAttributes = firstHeading[2] || "";
    const headingStyles = [...matchingRules(firstHeading[1].toLowerCase(), headingAttributes), ...matchingRules(firstHeading[1].toLowerCase(), headingAttributes, mobileBlocks)]
      .map((block) => block.body)
      .join(";");
    const mainPaddingTop = topSpacing(mainStyles, "padding");
    const mainMarginTop = topSpacing(mainStyles, "margin");
    const headingPaddingTop = topSpacing(headingStyles, "padding");
    const headingMarginTop = topSpacing(headingStyles, "margin");
    if (![mainPaddingTop, mainMarginTop, headingPaddingTop, headingMarginTop].every(Number.isFinite)) continue;

    const contentTop = mainPaddingTop + mainMarginTop + headingPaddingTop + headingMarginTop;
    if (contentTop >= height) continue;
    const headerAttributes = parseJsxAttributes(header.attributes);
    if (headerAttributes["data-overlay"] === "true" || headerAttributes["data-positioning"] === "intentional-overlay") continue;
    issues.push({
      code: "RESPONSIVE_POSITIONING_OVERLAP",
      selector: fixedHeader.selector.slice(0, 160),
      contentSelector: firstHeading[1].toLowerCase(),
      headerHeight: String(Math.round(height)) + "px",
      contentTop: String(Math.round(contentTop)) + "px",
      overlap: String(Math.round(height - contentTop)) + "px",
      viewport: String(smallestViewport) + "px",
      expectedCorrection: "Reserve top space for the fixed header before the first important content, or remove the fixed positioning when the content must remain in normal flow.",
      message: "Opaque fixed header " + fixedHeader.selector.slice(0, 120) + " covers approximately " + Math.round(height - contentTop) + "px of the first " + firstHeading[1].toLowerCase() + " at the selected " + smallestViewport + "px viewport.",
    });
    break;
  }
  return issues;
}

function sameSelectorForPositioning(left, right) {
  return left.trim().replace(/\s+/g, " ") === right.trim().replace(/\s+/g, " ");
}

function responsiveQualityIssues(source, css, devices, metadata = {}) {
  const selected = normalizeResponsiveDevices(devices);
  if (!selected.length) return [];

  const smallestViewport = Math.min(...selected.map((device) => RESPONSIVE_VIEWPORTS[device]));
  const blocks = cssRuleBlocks(css);
  const issues = [];
  const fixedWidthPattern = /(?:^|[;{])\s*(width|min-width|max-width|flex-basis)\s*:\s*(\d+(?:\.\d+)?)px/gi;
  const imageSelector = /(?:image|media|photo|avatar)/i;
  const imageClassNames = [...source.matchAll(/<img\b[^>]*\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\})/gi)]
    .flatMap((match) => (match[1] || match[2] || match[3] || "").split(/\s+/).filter(Boolean));
  const isImageRelatedSelector = (selector) => imageSelector.test(selector)
    || /(?:^|[\s>+~])img(?:$|[\s.#:[>+~])/i.test(selector)
    || imageClassNames.some((className) => new RegExp(`\\.${className.replace(/[^a-zA-Z0-9_-]/g, "\\$&")}(?=[\\s.#:[>+~]|$)`).test(selector));
  const hasInlineFluidImageSizing = /<img\b[^>]*\bstyle\s*=\s*(?:"[^"]*(?:max-width|width)\s*:\s*100%|'[^']*(?:max-width|width)\s*:\s*100%|\{[^}]*\b(?:maxWidth|max-width|width)\s*:\s*["']?100%)/i.test(source);

  for (const block of blocks) {
    for (const match of block.body.matchAll(fixedWidthPattern)) {
      const imageRule = isImageRelatedSelector(block.selector);
      const property = match[1];
      const width = Number(match[2]);
      if (width <= smallestViewport || (property === "max-width" && !imageRule)) continue;
      issues.push({
        code: imageRule ? "RESPONSIVE_IMAGE_OVERFLOW" : "RESPONSIVE_HORIZONTAL_OVERFLOW",
        selector: block.selector.slice(0, 160),
        message: `${imageRule ? "Image-related" : "Fixed"} sizing in ${block.selector.slice(0, 120)} uses ${width}px, which exceeds the smallest selected ${smallestViewport}px viewport. Use fluid sizing or a bounded responsive rule.`,
      });
      break;
    }
  }

  const inlineLayoutTagPattern = /<(main|section|header|footer|nav|article|form|table)\b([^>]*)>/gi;
  const inlineFixedWidthPattern = /\b(width|minWidth|min-width|flexBasis|flex-basis)\s*:\s*(?:(?:"|')(\d+(?:\.\d+)?)px(?:"|')|(\d+(?:\.\d+)?)(?=\s*[,}])|(\d+(?:\.\d+)?)px\b)/i;
  const parseInlineLength = (value) => {
    const match = String(value || "").trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
    return match ? Number(match[1]) : null;
  };
  const inlineDeclarationValue = (styleText, propertyPattern) => {
    const match = styleText.match(new RegExp("\\b(?:" + propertyPattern + ")\\s*:\\s*(?:[\"']([^\"']*)[\"']|([^,}]+))", "i"));
    return match ? (match[1] ?? match[2] ?? "").trim() : null;
  };
  const horizontalPadding = (styleText) => {
    let left = parseInlineLength(inlineDeclarationValue(styleText, "paddingLeft|padding-left"));
    let right = parseInlineLength(inlineDeclarationValue(styleText, "paddingRight|padding-right"));
    const shorthand = inlineDeclarationValue(styleText, "padding");
    if (shorthand !== null) {
      const values = shorthand.split(/\s+/).filter(Boolean).map(parseInlineLength);
      if (values.length && values.every((value) => Number.isFinite(value))) {
        const shorthandLeft = values.length === 1 ? values[0] : values.length === 2 || values.length === 3 ? values[1] : values[3];
        const shorthandRight = values.length === 1 ? values[0] : values.length === 2 || values.length === 3 ? values[1] : values[1];
        if (left === null) left = shorthandLeft;
        if (right === null) right = shorthandRight;
      }
    }
    return Number.isFinite(left) && Number.isFinite(right) ? left + right : null;
  };
  const hasReachableBorderBoxSizing = (tagName, attributes, styleText) => {
    if (/\b(?:boxSizing|box-sizing)\s*:\s*[\"']?border-box\b/i.test(styleText)) return true;
    const parsedAttributes = parseJsxAttributes(attributes);
    const classes = (parsedAttributes.className || "").split(/\s+/).filter(Boolean);
    const id = parsedAttributes.id || "";
    const selectorMatches = (selector) => {
      const candidate = selector.trim();
      if (candidate === "*" || candidate.startsWith("*::")) return true;
      if (new RegExp("(?:^|[\\s>+~,])" + tagName + "(?:$|[\\s.#:[>+~])", "i").test(candidate)) return true;
      if (classes.some((className) => candidate.includes("." + className))) return true;
      return Boolean(id && candidate.includes("#" + id));
    };
    return blocks.some((block) => /\bbox-sizing\s*:\s*border-box\b/i.test(block.body)
      && block.selector.split(",").some(selectorMatches));
  };
  for (const tagMatch of source.matchAll(inlineLayoutTagPattern)) {
    const tagName = tagMatch[1].toLowerCase();
    const attributes = tagMatch[2] || "";
    const styleMatch = attributes.match(/\bstyle\s*=\s*(\{\{[\s\S]*?\}\}|"[^"]*"|'[^']*')/i);
    if (!styleMatch) continue;
    const styleText = styleMatch[1];
    if (/\boverflow(?:X|-x)?\s*:\s*["']?(?:auto|scroll)\b/i.test(styleText)) continue;
    const explicitlyFullBleed = /\bdata-(?:full-bleed|layout)\s*=\s*(?:"full-bleed"|'full-bleed'|\{\s*["']full-bleed["']\s*\})/i.test(attributes);
    const fluidWidth = styleText.match(/\bwidth\s*:\s*(?:["']?)(100%|100vw)(?:["'])?/i);
    const padding = horizontalPadding(styleText);
    if (!explicitlyFullBleed
      && fluidWidth
      && padding !== null
      && padding > 0
      && ["main", "header", "footer"].includes(tagName)
      && !hasReachableBorderBoxSizing(tagName, attributes, styleText)) {
      const totalWidth = smallestViewport + padding;
      issues.push({
        code: "RESPONSIVE_HORIZONTAL_OVERFLOW",
        selector: "<" + tagName + ">",
        boxModel: { declaredWidth: fluidWidth[1], horizontalPadding: String(padding) + "px", totalWidth: String(totalWidth) + "px" },
        viewport: String(smallestViewport) + "px",
        expectedCorrection: "Use border-box sizing, reduce the fixed horizontal padding for the selected viewport, or preserve intentional horizontal scrolling explicitly.",
        message: "Inline " + fluidWidth[1] + " sizing on <" + tagName + "> adds " + padding + "px of horizontal padding under the default content-box model, producing " + totalWidth + "px against the selected " + smallestViewport + "px viewport.",
      });
    }
    const fixedWidth = styleText.match(inlineFixedWidthPattern);
    if (!fixedWidth) continue;
    const width = Number(fixedWidth[2] || fixedWidth[3] || fixedWidth[4]);
    if (!Number.isFinite(width) || width <= smallestViewport) continue;
    issues.push({
      code: "RESPONSIVE_HORIZONTAL_OVERFLOW",
      selector: "<" + tagName + ">",
      expectedCorrection: "Replace the inline fixed size with fluid sizing or an explicitly scrollable container for the selected narrow viewport.",
      message: `Inline fixed sizing on <${tagName}> uses ${width}px, which exceeds the smallest selected ${smallestViewport}px viewport. Use fluid sizing or preserve intentional horizontal scrolling explicitly.`,
    });
  }

  const inlineFormPattern = /<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi;
  const inlineFormControlPattern = /<(input|textarea|select|button)\b([^>]*)>/gi;
  for (const formMatch of source.matchAll(inlineFormPattern)) {
    const formAttributes = formMatch[1] || "";
    const formStyleMatch = formAttributes.match(/\bstyle\s*=\s*(\{\{[\s\S]*?\}\}|"[^"]*"|'[^']*')/i);
    const formStyle = formStyleMatch ? formStyleMatch[1] : "";
    const formHasFluidWidth = /\bwidth\s*:\s*(?:["']?)(100%|100vw)(?:["'])?/i.test(formStyle)
      || blocks.some((block) => /\b(?:form|\.form)\b/i.test(block.selector)
        && /\bwidth\s*:\s*(?:100%|100vw)\b/i.test(block.body));
    if (!formHasFluidWidth) continue;
    if (/\boverflow(?:X|-x)?\s*:\s*["']?(?:auto|scroll)\b/i.test(formStyle)
      || blocks.some((block) => /\bform\b/i.test(block.selector)
        && /\boverflow(?:-x|X)?\s*:\s*(?:auto|scroll)\b/i.test(block.body))) continue;

    for (const controlMatch of formMatch[2].matchAll(inlineFormControlPattern)) {
      const controlTag = controlMatch[1].toLowerCase();
      const controlAttributes = controlMatch[2] || "";
      if (/\btype\s*=\s*["']hidden["']/i.test(controlAttributes)) continue;
      const controlStyleMatch = controlAttributes.match(/\bstyle\s*=\s*(\{\{[\s\S]*?\}\}|"[^"]*"|'[^']*')/i);
      if (!controlStyleMatch) continue;
      const controlStyle = controlStyleMatch[1];
      if (!/\bwidth\s*:\s*(?:["']?)(100%|100vw)(?:["'])?/i.test(controlStyle)) continue;
      const padding = horizontalPadding(controlStyle);
      if (padding === null || padding <= 0 || hasReachableBorderBoxSizing(controlTag, controlAttributes, controlStyle)) continue;
      const totalWidth = smallestViewport + padding;
      issues.push({
        code: "RESPONSIVE_FORM_CONTROL_OVERFLOW",
        selector: "<" + controlTag + ">",
        formSelector: "<form>",
        declaredWidth: "100%",
        horizontalPadding: String(padding) + "px",
        totalWidth: String(totalWidth) + "px",
        viewport: String(smallestViewport) + "px",
        expectedCorrection: "Use border-box sizing for the control, reduce its fixed horizontal padding at the selected viewport, or preserve intentional horizontal scrolling explicitly.",
        message: "Full-width " + controlTag + " inside the mobile form adds " + padding + "px of horizontal padding under the default content-box model, producing " + totalWidth + "px against the selected " + smallestViewport + "px viewport.",
      });
      break;
    }
  }

  const inlineContentContainerPattern = /<(main|section|article|form|footer|div)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  const inlineHeightPattern = /\b(height|maxHeight|max-height)\s*:\s*(?:(?:"|')(\d+(?:\.\d+)?)px(?:"|')|(\d+(?:\.\d+)?)(?=\s*[,}])|(\d+(?:\.\d+)?)px\b)/i;
  for (const containerMatch of source.matchAll(inlineContentContainerPattern)) {
    const attributes = containerMatch[2] || "";
    if (/\b(?:dialog|modal|drawer|carousel|slider|media|image|video|table|scroll|panel|widget)\b/i.test(attributes)) continue;
    const styleMatch = attributes.match(/\bstyle\s*=\s*(\{\{[\s\S]*?\}\}|"[^"]*"|'[^']*')/i);
    if (!styleMatch || !/\boverflow(?:Y|-y)?\s*:\s*["']?(?:hidden|clip)\b/i.test(styleMatch[1])) continue;
    const heightMatch = styleMatch[1].match(inlineHeightPattern);
    if (!heightMatch) continue;
    const height = Number(heightMatch[2] || heightMatch[3] || heightMatch[4]);
    if (!Number.isFinite(height) || height > 180) continue;
    const content = containerMatch[3];
    const meaningfulUnits = (content.match(/<(?:h[1-6]|p|li|label|button|input|textarea|select|a)\b/gi) || []).length;
    const wordCount = content.replace(/<[^>]+>/g, " ").trim().split(/\s+/).filter(Boolean).length;
    const hasInteractiveContent = /<(?:button|input|textarea|select|a)\b/i.test(content);
    const containerTagName = containerMatch[1].toLowerCase();
    if (containerTagName === "div") {
      const parsedAttributes = parseJsxAttributes(attributes);
      const classes = (parsedAttributes.className || "").split(/\s+/).filter(Boolean);
      const isHeroContainer = classes.includes("hero") || classes.includes("hero-section") || parsedAttributes.id === "hero";
      if (!isHeroContainer) continue;
    }
    if (!((meaningfulUnits >= 4) || (hasInteractiveContent && wordCount >= 35))) continue;
    issues.push({
      code: "RESPONSIVE_CONTENT_CLIPPING",
      selector: `<${containerMatch[1].toLowerCase()}>`,
      height: `${height}px`,
      contentEvidence: { meaningfulUnits, wordCount },
      expectedCorrection: "Let meaningful content determine the container height, or provide an explicitly scrollable bounded panel for the selected narrow viewport.",
      message: `Inline ${height}px height with clipping overflow on <${containerMatch[1].toLowerCase()}> constrains ${wordCount} words and ${meaningfulUnits} content units at the selected narrow viewport.`,
    });
  }

  const navigationBlocks = blocks.filter((block) => /nav/i.test(block.selector));
  const hasNavigationLinks = (source.match(/<(?:a|NavLink)\b/gi) || []).length > 1;
  const hasResponsiveNavigationRule = /@media[^{]+\{[\s\S]{0,1200}(?:nav|\.\w*nav\w*)[\s\S]{0,600}(?:flex-wrap\s*:\s*wrap|flex-direction\s*:\s*column|display\s*:\s*(?:block|grid|none))/i.test(css);
  const navigationCanOverflow = navigationBlocks.some((block) => {
    const flexNavigation = /display\s*:\s*(?:inline-)?flex\b/i.test(block.body);
    const nowrap = /(?:flex-wrap|white-space)\s*:\s*nowrap/i.test(block.body);
    return ((flexNavigation && !/flex-wrap\s*:/i.test(block.body)) || nowrap) && !hasResponsiveNavigationRule;
  });
  if (hasNavigationLinks && navigationCanOverflow && selected.some((device) => device !== "Desktop")) {
    issues.push({
      code: "RESPONSIVE_NAVIGATION_OVERFLOW",
      path: metadata.navigationComponentPath || null,
      componentPath: metadata.navigationComponentPath || null,
      stylesheetPath: metadata.navigationStylesheetPath || null,
      selector: metadata.navigationSelector || navigationBlocks[0]?.selector?.slice(0, 160) || null,
      viewport: selected.filter((device) => device !== "Desktop").map((device) => `${device} (${RESPONSIVE_VIEWPORTS[device]}px)`),
      expectedCorrection: "Add a bounded mobile wrap, stack, or collapse strategy that applies to the selected narrow viewport.",
      message: `Navigation has multiple links but no wrapping or collapse rule for the selected ${selected.join(", ")} viewports.`,
    });
  }
  issues.push(...responsiveNavigationAccessibilityIssues(source, css, smallestViewport, metadata));

  const hasImages = /<img\b/i.test(source);
  const hasFluidImageRule = hasInlineFluidImageSizing
    || /(?:^|[,{]\s*)(?:[^{}]*\s)?(?:img|\*)\s*\{[^}]*max-width\s*:\s*100%/is.test(css)
    || blocks.some((block) => isImageRelatedSelector(block.selector) && /(?:width|max-width)\s*:\s*100%/i.test(block.body));
  if (hasImages && !hasFluidImageRule) {
    issues.push({
      code: "RESPONSIVE_IMAGE_OVERFLOW",
      message: "Generated images do not have a reachable max-width:100% or equivalent fluid sizing rule for the selected viewports.",
    });
  }
  if (selected.some((device) => device !== "Desktop")) {
    issues.push(...responsiveGridOverflowIssues(css, smallestViewport));
    issues.push(...responsiveFlexOverflowIssues(metadata.moduleSources || [source], css, smallestViewport));
    issues.push(...responsivePositioningOverlapIssues(source, css, smallestViewport));
    issues.push(...responsiveImageDistortionIssues(source, css, smallestViewport));
    issues.push(...responsiveTypographyIssues(source, css, smallestViewport));
  }

  if (selected.some((device) => device !== "Desktop")
    && /overflow\s*:\s*visible/i.test(css)
    && /(?:left|right|top|bottom)\s*:\s*[1-9]\d*px/i.test(css)
    && (hasImages || /<section\b|<main\b/i.test(source))) {
    issues.push({
      code: "RESPONSIVE_OFFSCREEN_CONTENT",
      message: "Visible overflow combined with positive decorative offsets can move content outside a selected narrow viewport; constrain the decoration within a fluid container.",
    });
  }

  return issues;
}

function normalizeRoutePath(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim().split(/[?#]/, 1)[0];
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || /[\u0000-\u001f]/.test(raw)) return null;
  const normalized = path.posix.normalize(raw);
  if (!normalized.startsWith("/") || normalized.includes("..")) return null;
  return normalized === "/" ? "/" : normalized.replace(/\/+$/, "");
}

function resolveStaticRelativeAnchorPath(value, routes) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || /^[/?#]/.test(raw) || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)
    || /[\\\s\u0000-\u001f]/.test(raw)) return null;
  if (!Array.isArray(routes) || !routes.length
    || routes.some((route) => typeof route !== "string" || /[:*]/.test(route))) return null;

  const resolved = new Set();
  for (const route of routes) {
    try {
      const target = new URL(raw, `https://devpilot.invalid${route}`);
      if (target.origin !== "https://devpilot.invalid") return null;
      const normalized = normalizeRoutePath(target.pathname);
      if (!normalized) return null;
      resolved.add(normalized);
    } catch {
      return null;
    }
  }
  return resolved.size === 1 ? [...resolved][0] : null;
}

function routePatternMatches(pattern, destination) {
  const routeSegments = pattern.split("/").filter(Boolean);
  const destinationSegments = destination.split("/").filter(Boolean);
  if (routeSegments.length !== destinationSegments.length) return false;
  return routeSegments.every((segment, index) => segment.startsWith(":") || segment === destinationSegments[index]);
}

function requestedPageRouteCandidates(pageName) {
  const normalizedName = typeof pageName === "string" ? pageName.trim() : "";
  if (!normalizedName) return [];
  const slug = normalizedName
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return [];
  const candidates = [`/${slug}`];
  if (["dashboard", "home", "homepage", "landing", "landing-page"].includes(slug)) candidates.unshift("/");
  return candidates;
}

function frontendImportBindings(filePath, ast, byPath) {
  const imports = new Map();
  for (const node of ast?.program?.body || []) {
    if (node.type !== "ImportDeclaration") continue;
    const source = typeof node.source?.value === "string" ? node.source.value : "";
    const resolvedPath = resolveImportPath(filePath, source, byPath);
    for (const specifier of node.specifiers || []) {
      if (!specifier.local?.name) continue;
      imports.set(specifier.local.name, {
        source,
        resolvedPath,
        importedName: specifier.type === "ImportDefaultSpecifier"
          ? "default"
          : specifier.type === "ImportSpecifier" ? (specifier.imported?.name || specifier.imported?.value) : "*",
      });
    }
  }
  return imports;
}

function frontendComponentAnalysis(filePath, source, byPath) {
  const ast = parseFrontendComposition(source);
  if (!ast) return null;
  const components = new Map();
  const bindings = new Set();
  const namedExports = new Map();
  let defaultExportName = null;
  let defaultExportUnsupported = false;
  let hasUnsupportedReExport = false;

  const registerDeclaration = (node) => {
    if (!node) return;
    if (node.type === "FunctionDeclaration" && node.id?.name) {
      components.set(node.id.name, node);
      bindings.add(node.id.name);
      return;
    }
    if (node.type === "ClassDeclaration" && node.id?.name) {
      bindings.add(node.id.name);
      return;
    }
    if (node.type !== "VariableDeclaration") return;
    for (const declaration of node.declarations || []) {
      if (declaration.id?.type !== "Identifier") continue;
      bindings.add(declaration.id.name);
      if (["ArrowFunctionExpression", "FunctionExpression"].includes(declaration.init?.type)) {
        components.set(declaration.id.name, declaration.init);
      }
    }
  };

  for (const node of ast.program.body || []) {
    if (node.type === "ImportDeclaration") continue;
    if (node.type === "ExportDefaultDeclaration") {
      const declaration = node.declaration;
      if (declaration?.type === "Identifier") {
        defaultExportName = declaration.name;
      } else if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(declaration?.type)) {
        const name = declaration.id?.name || "__default__";
        components.set(name, declaration);
        bindings.add(name);
        defaultExportName = name;
      } else {
        defaultExportUnsupported = true;
      }
      continue;
    }
    if (node.type === "ExportNamedDeclaration") {
      if (node.source) {
        hasUnsupportedReExport = true;
        continue;
      }
      registerDeclaration(node.declaration);
      if (node.declaration?.id?.name) namedExports.set(node.declaration.id.name, node.declaration.id.name);
      if (node.declaration?.type === "VariableDeclaration") {
        for (const declaration of node.declaration.declarations || []) {
          if (declaration.id?.type === "Identifier") namedExports.set(declaration.id.name, declaration.id.name);
        }
      }
      for (const specifier of node.specifiers || []) {
        const exportedName = specifier.exported?.name || specifier.exported?.value;
        const localName = specifier.local?.name || specifier.local?.value;
        if (!exportedName || !localName) continue;
        if (exportedName === "default") defaultExportName = localName;
        else namedExports.set(exportedName, localName);
      }
      continue;
    }
    if (node.type === "ExportAllDeclaration") {
      hasUnsupportedReExport = true;
      continue;
    }
    registerDeclaration(node);
  }

  return {
    path: filePath,
    ast,
    imports: frontendImportBindings(filePath, ast, byPath),
    components,
    bindings,
    namedExports,
    defaultExportName,
    defaultExportUnsupported,
    hasUnsupportedReExport,
  };
}

function exportedComponentResolution(target, importedName) {
  if (!target) return { status: "missing" };
  let localName = null;
  if (importedName === "default") {
    if (target.defaultExportUnsupported) return { status: "inconclusive" };
    localName = target.defaultExportName;
  } else if (typeof importedName === "string" && importedName !== "*") {
    localName = target.namedExports.get(importedName);
  } else {
    return { status: "inconclusive" };
  }
  if (!localName) return { status: target.hasUnsupportedReExport ? "inconclusive" : "missing" };
  if (target.components.has(localName)) {
    return { status: "resolved", analysis: target, componentName: localName, node: target.components.get(localName) };
  }
  return { status: "inconclusive" };
}

function componentResolution(analysis, requestedName, analyses) {
  if (!analysis || !requestedName) return { status: "missing" };
  if (analysis.components.has(requestedName)) {
    return { status: "resolved", analysis, componentName: requestedName, node: analysis.components.get(requestedName) };
  }
  if (analysis.bindings.has(requestedName)) return { status: "inconclusive" };

  const imported = analysis.imports.get(requestedName);
  if (!imported) return { status: "missing" };
  if (!imported.resolvedPath) {
    return { status: imported.source.startsWith(".") || imported.source.startsWith("@/") || imported.source.startsWith("/src/") ? "missing" : "external" };
  }
  const resolved = exportedComponentResolution(analyses.get(imported.resolvedPath), imported.importedName);
  return resolved.status === "resolved" ? { ...resolved, importedFrom: analysis.path } : resolved;
}

function addRenderedCompositionAmbiguity(evidence, code, filePath, componentName = null, reason = null) {
  if (!evidence || evidence.ambiguities.length >= 32) return;
  const item = {
    code,
    filePath: typeof filePath === "string" ? filePath : null,
    ...(typeof componentName === "string" && componentName ? { componentName } : {}),
    ...(typeof reason === "string" && reason ? { reason } : {}),
  };
  const key = JSON.stringify(item);
  if (evidence.ambiguityKeys.has(key)) return;
  evidence.ambiguityKeys.add(key);
  evidence.ambiguities.push(item);
}

function recordRenderedComponent(evidence, resolution, renderedName = null) {
  if (!evidence || resolution?.status !== "resolved" || !resolution.analysis?.path || !resolution.componentName) return;
  const key = `${resolution.analysis.path}:${resolution.componentName}`;
  const displayedName = renderedName || resolution.componentName;
  const hasCanonicalIdentity = resolution.componentName !== "__default__";
  evidence.files.add(resolution.analysis.path);
  if (!evidence.components.has(key)) {
    evidence.components.set(key, {
      name: displayedName,
      renderedName: displayedName,
      componentName: hasCanonicalIdentity ? resolution.componentName : null,
      identityStatus: hasCanonicalIdentity ? "resolved" : "uncertain",
      filePath: resolution.analysis.path,
    });
  }
  if (evidence.componentTargets && !evidence.componentTargets.has(key)) {
    evidence.componentTargets.set(key, {
      analysis: resolution.analysis,
      node: resolution.node,
      componentName: resolution.componentName,
      renderedName: displayedName,
    });
  }
}

function containsUnsupportedRouteSyntax(node) {
  let found = false;
  walkFrontendAst(node, (child) => {
    if (child.type === "JSXOpeningElement" && jsxIdentifierName(child.name) === "Route") found = true;
    if (child.type === "CallExpression" && child.callee?.type === "Identifier"
      && ["createBrowserRouter", "useRoutes"].includes(child.callee.name)) found = true;
  });
  return found;
}

function routeAttribute(openingElement, name) {
  return (openingElement.attributes || []).find((attribute) => attribute.type === "JSXAttribute" && attribute.name?.name === name);
}

function staticRouteAttributeValue(attribute) {
  if (!attribute) return null;
  if (attribute.value?.type === "StringLiteral") return attribute.value.value;
  const expression = attribute.value?.type === "JSXExpressionContainer" ? attribute.value.expression : null;
  return expression?.type === "StringLiteral" ? expression.value : null;
}

function isTransparentWrapper(binding) {
  return (binding?.source === "react" && ["StrictMode", "Fragment"].includes(binding.importedName))
    || (binding?.source === "react-router-dom" && ["BrowserRouter", "HashRouter", "MemoryRouter"].includes(binding.importedName));
}

function hasSupportedReactRouterBinding(analysis, localName, importedName) {
  const binding = analysis?.imports?.get(localName);
  return binding?.source === "react-router-dom" && binding.importedName === importedName;
}

function containsNestedReturn(node) {
  let found = false;
  const visit = (current) => {
    if (!current || typeof current !== "object" || found) return;
    if (["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(current.type)) return;
    if (current.type === "ReturnStatement") {
      found = true;
      return;
    }
    for (const [key, value] of Object.entries(current)) {
      if (["loc", "start", "end"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach((child) => visit(child));
      else if (value && typeof value === "object" && typeof value.type === "string") visit(value);
    }
  };
  visit(node);
  return found;
}

function preReturnWrapperStatus(statement) {
  if (!statement || typeof statement !== "object") return "clear";
  if (statement.type === "ThrowStatement") return "throws";
  if ([
    "DoWhileStatement", "ForInStatement", "ForOfStatement", "ForStatement", "IfStatement",
    "SwitchStatement", "TryStatement", "WhileStatement", "WithStatement",
  ].includes(statement.type)) return "inconclusive";
  if (statement.type === "LabeledStatement") return preReturnWrapperStatus(statement.body);
  if (statement.type !== "BlockStatement") return "clear";

  for (const child of statement.body || []) {
    if (["FunctionDeclaration", "ClassDeclaration"].includes(child.type)) continue;
    const status = preReturnWrapperStatus(child);
    if (status !== "clear") return status;
  }
  return "clear";
}

function supportedComponentReturn(node) {
  if (!node) return { status: "inconclusive" };
  if (node.type === "ArrowFunctionExpression" && node.body?.type !== "BlockStatement") {
    return ["JSXElement", "JSXFragment"].includes(node.body?.type)
      ? { status: "resolved", expression: node.body }
      : { status: "inconclusive" };
  }
  if (!["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)
    || node.body?.type !== "BlockStatement") return { status: "inconclusive" };

  const statements = node.body.body || [];
  const returns = statements.filter((statement) => statement.type === "ReturnStatement");
  const returnIndex = statements.findIndex((statement) => statement.type === "ReturnStatement");
  const preReturnStatuses = returnIndex >= 0
    ? statements.slice(0, returnIndex).map((statement) => preReturnWrapperStatus(statement))
    : [];
  const throwBeforeReturn = preReturnStatuses.includes("throws");
  const unsupportedControlFlow = throwBeforeReturn || preReturnStatuses.includes("inconclusive") || statements.some((statement) => [
    "DoWhileStatement", "ForInStatement", "ForOfStatement", "ForStatement", "IfStatement",
    "SwitchStatement", "TryStatement", "WhileStatement", "WithStatement",
  ].includes(statement.type) || (statement.type !== "ReturnStatement" && containsNestedReturn(statement)));
  if (returns.length !== 1 || unsupportedControlFlow) return { status: "inconclusive" };
  return ["JSXElement", "JSXFragment"].includes(returns[0].argument?.type)
    ? { status: "resolved", expression: returns[0].argument }
    : { status: "inconclusive" };
}

function mergeFragmentResolutions(results, ownerAnalysis) {
  const componentRefs = [...new Set(results.flatMap((result) => Array.isArray(result?.componentRefs) ? result.componentRefs : []))];
  if (results.some((result) => result.status === "inconclusive")) return { status: "inconclusive" };
  const incomplete = results.find((result) => result.status === "incomplete" && result.reason === "unresolved-element");
  if (incomplete) return { ...incomplete, componentRefs };
  if (results.some((result) => result.status === "implemented")) {
    return { status: "implemented", reason: "inline-jsx", elementName: "Fragment", elementPath: ownerAnalysis.path, componentRefs };
  }
  return { status: "incomplete", reason: "empty-element", elementName: "Fragment", componentRefs };
}

function unwrapStaticJsxExpression(expression) {
  let current = expression;
  while (["ParenthesizedExpression", "TSAsExpression", "TSTypeAssertion"].includes(current?.type)) {
    current = current.expression;
  }
  return current;
}

function mergeConditionalRouteResults(results) {
  const componentRefs = [...new Set(results.flatMap((result) => Array.isArray(result?.componentRefs) ? result.componentRefs : []))];
  if (results.some((result) => result.status === "inconclusive")) return { status: "inconclusive", componentRefs };
  if (results.some((result) => result.status !== "implemented")) return { status: "inconclusive", componentRefs };
  return { status: "implemented", reason: "conditional-jsx", componentRefs };
}

function resolveStaticRouteChildExpression(expression, ownerAnalysis, analyses, seen, evidence, unsupportedCode, unsupportedReason) {
  const inconclusive = () => {
    addRenderedCompositionAmbiguity(evidence, unsupportedCode, ownerAnalysis.path, null, unsupportedReason);
    return { status: "inconclusive" };
  };
  const current = unwrapStaticJsxExpression(expression);
  if (!current) return null;
  if (current.type === "JSXElement" || current.type === "JSXFragment") {
    return routeElementResolution(current, ownerAnalysis, analyses, seen, evidence);
  }
  if (current.type === "LogicalExpression" && current.operator === "&&") {
    const resolved = resolveStaticRouteChildExpression(current.right, ownerAnalysis, analyses, seen, evidence, unsupportedCode, unsupportedReason);
    return resolved || inconclusive();
  }
  if (current.type === "ConditionalExpression") {
    const branches = [current.consequent, current.alternate]
      .map((branch) => resolveStaticRouteChildExpression(branch, ownerAnalysis, analyses, seen, evidence, unsupportedCode, unsupportedReason));
    return branches.every(Boolean) ? mergeConditionalRouteResults(branches) : inconclusive();
  }
  if (current.type === "CallExpression"
    && current.callee?.type === "MemberExpression"
    && !current.callee.computed
    && current.callee.property?.type === "Identifier"
    && current.callee.property.name === "map") {
    const callback = current.arguments?.[0];
    if (!callback || !["ArrowFunctionExpression", "FunctionExpression"].includes(callback.type)) {
      return inconclusive();
    }
    let callbackBody = callback.body;
    if (callbackBody?.type === "BlockStatement") {
      const returns = (callbackBody.body || []).filter((statement) => statement.type === "ReturnStatement");
      if (returns.length !== 1 || (callbackBody.body || []).some((statement) => statement.type !== "ReturnStatement")) {
        return inconclusive();
      }
      callbackBody = returns[0].argument;
    }
    const resolved = resolveStaticRouteChildExpression(callbackBody, ownerAnalysis, analyses, seen, evidence, unsupportedCode, unsupportedReason);
    return resolved || inconclusive();
  }
  return null;
}

function routeElementChildResolutions(children, ownerAnalysis, analyses, seen, evidence, unsupportedCode, unsupportedReason) {
  const results = [];
  for (const child of children || []) {
    if (child.type === "JSXText") {
      if (child.value.trim()) results.push({ status: "implemented" });
      continue;
    }
    if (child.type === "JSXElement" || child.type === "JSXFragment") {
      results.push(routeElementResolution(child, ownerAnalysis, analyses, seen, evidence));
      continue;
    }
    if (child.type !== "JSXExpressionContainer" || child.expression?.type === "JSXEmptyExpression") continue;
    if (child.expression?.type === "NullLiteral"
      || (child.expression?.type === "BooleanLiteral" && child.expression.value === false)) continue;
    if (["StringLiteral", "NumericLiteral"].includes(child.expression?.type)) {
      if (String(child.expression.value).trim()) results.push({ status: "implemented" });
      continue;
    }
    if (["JSXElement", "JSXFragment"].includes(child.expression?.type)) {
      results.push(routeElementResolution(child.expression, ownerAnalysis, analyses, seen, evidence));
      continue;
    }
    const resolvedExpression = resolveStaticRouteChildExpression(
      child.expression,
      ownerAnalysis,
      analyses,
      seen,
      evidence,
      unsupportedCode,
      unsupportedReason,
    );
    if (resolvedExpression) {
      if (resolvedExpression.status === "inconclusive") {
        addRenderedCompositionAmbiguity(evidence, unsupportedCode, ownerAnalysis.path, null, unsupportedReason);
      }
      results.push(resolvedExpression);
      continue;
    }
    addRenderedCompositionAmbiguity(evidence, unsupportedCode, ownerAnalysis.path, null, unsupportedReason);
    results.push({ status: "inconclusive" });
  }
  return results;
}

// Some pages assign the view in a complete if/else chain and render that
// variable once. Require JSX in every branch, a concrete default view and
// no intervening statements that could change the selected content.
function assignedPageView(node, analysis, analyses) {
  const body = node.body?.body;
  if (!Array.isArray(body) || body.length < 3) return null;
  const [slot, branch, result] = body.slice(-3);
  if (slot.kind !== "let" || slot.declarations.length !== 1 || slot.declarations[0].init
    || branch.type !== "IfStatement" || result.type !== "ReturnStatement") return null;
  const name = slot.declarations[0].id.name;
  const root = result.argument;
  if (!name || root?.type !== "JSXElement" || !["div", "main", "section"].includes(jsxIdentifierName(root.openingElement.name))
    || root.openingElement.attributes.some((a) => a.type === "JSXSpreadAttribute" || ["hidden", "dangerouslySetInnerHTML"].includes(a.name?.name))) return null;
  const children = root.children.filter((n) => n.type !== "JSXText" || n.value.trim());
  if (children.length !== 1 || children[0].expression?.type !== "Identifier" || children[0].expression.name !== name
    || body.slice(0, -3).some((item) => !["VariableDeclaration", "ExpressionStatement"].includes(item.type))) return null;
  function assignment(statement) {
    const items = statement?.type === "BlockStatement" ? statement.body : [statement];
    if (items.slice(0, -1).some((item) => item.kind !== "const")) return null;
    const expr = items.at(-1)?.expression;
    return expr?.type === "AssignmentExpression" && expr.operator === "=" && expr.left.name === name
      && ["JSXElement", "JSXFragment"].includes(expr.right.type) ? expr.right : null;
  }
  let current = branch;
  while (current?.type === "IfStatement") {
    const view = assignment(current.consequent);
    const tag = jsxIdentifierName(view?.openingElement?.name);
    if (!tag || componentResolution(analysis, tag, analyses).status !== "resolved") return null;
    current = current.alternate;
  }
  return assignment(current);
}

// Resolve the base URL of a page with query-driven subviews. Both get()
// and has() are falsy when the requested URL has no query string.
function basePageReturn(resolved) {
  const { node, analysis } = resolved;
  const direct = supportedComponentReturn(node);
  if (direct.status === "resolved" || node.body?.type !== "BlockStatement") return direct;
  const statements = node.body.body;
  const index = statements.findIndex((item) => item.type === "IfStatement");
  const guard = statements[index];
  if (!guard || guard.alternate || guard.consequent.type !== "ReturnStatement"
    || guard.consequent.argument?.type !== "JSXElement") return direct;
  const declaration = statements.slice(0, index).flatMap((item) =>
    item.type === "VariableDeclaration" && item.kind === "const" ? item.declarations : []
  ).find(({ id, init }) => id.type === "ArrayPattern" && id.elements[0]?.type === "Identifier"
    && init?.type === "CallExpression" && !init.arguments.length && init.callee.type === "Identifier"
    && hasSupportedReactRouterBinding(analysis, init.callee.name, "useSearchParams")
    && !functionScopeBindsName(node, init.callee.name));
  if (!declaration || !statements.slice(0, index).every((item) => item.type === "VariableDeclaration")) return direct;
  const name = declaration.id.elements[0].name;
  const absent = (test) => test.type === "LogicalExpression" && test.operator === "||"
    ? absent(test.left) && absent(test.right)
    : test.type === "CallExpression" && test.callee.type === "MemberExpression"
      && !test.callee.computed && test.callee.object.name === name
      && ["has", "get"].includes(test.callee.property.name) && test.arguments.length === 1
      && test.arguments[0].type === "StringLiteral";
  if (!absent(guard.test) || bindingIsMutated(node, name)) return direct;
  return supportedComponentReturn({ ...node, body: { ...node.body, body: statements.filter((item) => item !== guard) } });
}

function routeElementResolution(expression, ownerAnalysis, analyses, seen = new Set(), evidence = null) {
  if (!expression || expression.type === "NullLiteral"
    || (expression.type === "BooleanLiteral" && expression.value === false)) {
    return { status: "incomplete", reason: expression?.type === "NullLiteral" ? "null-element" : "missing-element", elementName: null };
  }
  if (expression.type === "JSXFragment") {
    const results = routeElementChildResolutions(
      expression.children,
      ownerAnalysis,
      analyses,
      seen,
      evidence,
      "UNSUPPORTED_FRAGMENT_EXPRESSION",
      "Fragment content could not be resolved statically.",
    );
    return mergeFragmentResolutions(results, ownerAnalysis);
  }
  if (expression.type !== "JSXElement") {
    addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_ROUTE_ELEMENT", ownerAnalysis.path, null, "Route element is not supported direct JSX.");
    return { status: "inconclusive" };
  }
  const elementName = jsxIdentifierName(expression.openingElement?.name);
  if (!elementName) {
    addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_ROUTE_ELEMENT", ownerAnalysis.path, null, "Route element name could not be resolved.");
    return { status: "inconclusive" };
  }
  if (/^[a-z]/.test(elementName)) {
    const slot = expression.children.filter((item) => item.type !== "JSXText" || item.value.trim());
    if (elementName === "div" && slot.length === 1 && slot[0].type === "JSXElement"
      && expression.openingElement.attributes.every((attr) => attr.name?.name === "className" && attr.value?.type === "StringLiteral")
      && /^[A-Z]/.test(jsxIdentifierName(slot[0].openingElement.name) || "")) {
      return routeElementResolution(slot[0], ownerAnalysis, analyses, seen, evidence);
    }
    const childResults = routeElementChildResolutions(
      expression.children,
      ownerAnalysis,
      analyses,
      seen,
      evidence,
      "UNSUPPORTED_NATIVE_ELEMENT_CHILD",
      "Native route element children could not be resolved statically.",
    );
    if (childResults.some((result) => result.status === "incomplete" && result.reason === "unresolved-element")) {
      addRenderedCompositionAmbiguity(
        evidence,
        "UNRESOLVED_NATIVE_ELEMENT_CHILD",
        ownerAnalysis.path,
        null,
        "A component inside the native route element could not be resolved.",
      );
    }
    if (!childResults.length || childResults.every((result) => result.status === "incomplete")) {
      return {
        status: "incomplete",
        reason: "empty-element",
        elementName,
        elementPath: ownerAnalysis.path,
        componentRefs: [...new Set(childResults.flatMap((result) => Array.isArray(result?.componentRefs) ? result.componentRefs : []))],
      };
    }
    return {
      status: "implemented",
      reason: "inline-jsx",
      elementName,
      elementPath: ownerAnalysis.path,
      componentRefs: [...new Set(childResults.flatMap((result) => Array.isArray(result?.componentRefs) ? result.componentRefs : []))],
    };
  }

  const resolved = componentResolution(ownerAnalysis, elementName, analyses);
  if (resolved.status === "external" || resolved.status === "inconclusive") {
    addRenderedCompositionAmbiguity(evidence, "COMPONENT_RESOLUTION_INCONCLUSIVE", ownerAnalysis.path, elementName, "Route component resolution is unsupported or ambiguous.");
    return { status: "inconclusive" };
  }
  if (resolved.status !== "resolved") return { status: "incomplete", reason: "unresolved-element", elementName };
  recordRenderedComponent(evidence, resolved, elementName);
  const key = `${resolved.analysis.path}:${resolved.componentName}`;
  if (seen.has(key)) {
    addRenderedCompositionAmbiguity(evidence, "COMPONENT_CYCLE_UNSUPPORTED", resolved.analysis.path, elementName, "Rendered component cycle could not be resolved safely.");
    return { status: "inconclusive" };
  }
  const assigned = assignedPageView(resolved.node, resolved.analysis, analyses);
  const returned = assigned ? { status: "resolved", expression: assigned } : basePageReturn(resolved);
  if (returned.status !== "resolved") {
    addRenderedCompositionAmbiguity(evidence, "COMPONENT_RETURN_UNSUPPORTED", resolved.analysis.path, elementName, "Component does not have one supported direct JSX return.");
    return { status: "inconclusive" };
  }
  const componentResult = routeElementResolution(returned.expression, resolved.analysis, analyses, new Set([...seen, key]), evidence);
  if (componentResult.status !== "implemented") return componentResult;
  return {
    status: "implemented",
    reason: resolved.analysis.path === ownerAnalysis.path ? "local-component" : "imported-component",
    elementName,
    elementPath: resolved.analysis.path,
    componentRefs: [key, ...(Array.isArray(componentResult.componentRefs) ? componentResult.componentRefs : [])],
  };
}

function analyzeStaticRouteOpening(openingElement, ownerAnalysis, analyses, {
  conditional,
  insideRoutes,
  routeChildren = [],
  evidence = null,
}) {
  const routeLocalName = jsxIdentifierName(openingElement.name);
  const hasNestedContent = routeChildren.some((child) => child.type !== "JSXText" || child.value.trim());
  if (!insideRoutes || !hasSupportedReactRouterBinding(ownerAnalysis, routeLocalName, "Route") || conditional || hasNestedContent
    || (openingElement.attributes || []).some((attribute) => attribute.type === "JSXSpreadAttribute")) {
    return { ambiguous: true };
  }
  if (routeAttribute(openingElement, "index")) return { ambiguous: true };
  const pathAttribute = routeAttribute(openingElement, "path");
  const rawPath = staticRouteAttributeValue(pathAttribute);
  const route = normalizeRoutePath(rawPath);
  if (!route || route.split("/").some((segment) => segment.startsWith(":") || segment.includes("*"))) {
    return { ambiguous: true };
  }

  const elementAttribute = routeAttribute(openingElement, "element");
  const elementExpression = elementAttribute?.value?.type === "JSXExpressionContainer"
    ? elementAttribute.value.expression
    : null;
  const element = elementAttribute
    ? routeElementResolution(elementExpression, ownerAnalysis, analyses, new Set(), evidence)
    : { status: "incomplete", reason: "missing-element", elementName: null };
  if (element.status === "inconclusive") return { ambiguous: true };
  return {
    ambiguous: false,
    route: {
      route,
      sourceFile: ownerAnalysis.path,
      status: element.status,
      reason: element.reason,
      elementName: element.elementName || null,
      elementPath: element.elementPath || null,
      componentRefs: Array.isArray(element.componentRefs) ? [...new Set(element.componentRefs)] : [],
    },
  };
}

function jsxContainsComposition(expression) {
  let found = false;
  walkFrontendAst(expression, (node) => {
    if (node.type !== "JSXOpeningElement") return;
    const name = jsxIdentifierName(node.name);
    if (name && /^[A-Z]/.test(name)) found = true;
  });
  return found;
}

// Only follow children through a local, unconditional React context provider.
// A component name or a Provider suffix alone is not evidence of rendering.
// Follow unconditional child slots through fragments and ordinary layout tags. Traverse the shell
// separately so sibling components still participate in route analysis.
function forwardsLayoutChildren(resolution) {
  if (resolution.status !== "resolved") return false;
  const { node } = resolution;
  const props = node.params?.[0];
  if (props?.type !== "ObjectPattern" || props.properties.length !== 1
    || !props.properties[0].shorthand || props.properties[0].value?.name !== "children"
    || bindingIsMutated(node, "children")) return false;
  const returned = supportedComponentReturn(node);
  function slots(element) {
    if (element.type === "JSXExpressionContainer") {
      return Number(element.expression.type === "Identifier" && element.expression.name === "children");
    }
    if (element.type !== "JSXFragment") {
      if (element.type !== "JSXElement" || !["div", "main", "section", "article"].includes(jsxIdentifierName(element.openingElement.name))) return 0;
      if (element.openingElement.attributes.some((a) => a.type === "JSXSpreadAttribute"
        || ["dangerouslySetInnerHTML", "hidden", "children"].includes(a.name?.name))) return 0;
    }
    return element.children.reduce((count, child) => count + slots(child), 0);
  }
  return returned.status === "resolved" && slots(returned.expression) === 1;
}

function forwardsContextChildren(resolution) {
  if (resolution.status !== "resolved") return false;
  const { node, analysis } = resolution;
  const props = node.params?.[0];
  if (props?.type !== "ObjectPattern" || props.properties.length !== 1
    || !props.properties[0].shorthand || props.properties[0].value?.name !== "children") return false;
  const returned = supportedComponentReturn(node);
  const jsx = returned.expression;
  const tag = jsx?.openingElement?.name;
  if (returned.status !== "resolved" || tag?.type !== "JSXMemberExpression"
    || tag.property.name !== "Provider" || tag.object.type !== "JSXIdentifier") return false;
  const children = jsx.children.filter((child) => child.type !== "JSXText" || child.value.trim());
  if (children.length !== 1 || children[0].expression?.type !== "Identifier"
    || children[0].expression.name !== "children") return false;
  const name = tag.object.name;
  if (functionScopeBindsName(node, name) || bindingIsMutated(analysis.ast, name) || bindingIsMutated(node, "children")) return false;
  return analysis.ast.program.body.some((statement) => {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    return declaration?.type === "VariableDeclaration" && declaration.kind === "const"
      && declaration.declarations.some(({ id, init }) => {
        if (id.name !== name || init?.type !== "CallExpression" || init.callee.type !== "Identifier") return false;
        const binding = analysis.imports.get(init.callee.name);
        return binding?.source === "react" && binding.importedName === "createContext";
      });
  });
}

function inspectReturnedJsx(expression, ownerAnalysis, analyses, evidence = null, ownerComponentName = null) {
  const routes = [];
  const renderedComponents = new Set();
  let ambiguous = false;

  const visit = (node, state = { insideRoutes: false }) => {
    if (!node || typeof node !== "object" || ambiguous) return;
    if (node.type === "JSXFragment") {
      for (const child of node.children || []) visit(child, state);
      return;
    }
    if (node.type === "JSXText" || node.type === "JSXEmptyExpression") return;
    if (node.type === "JSXExpressionContainer") {
      if (node.expression?.type !== "JSXEmptyExpression"
        && (containsUnsupportedRouteSyntax(node.expression) || jsxContainsComposition(node.expression))) {
        addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_JSX_EXPRESSION", ownerAnalysis.path, ownerComponentName, "Conditional or expression-based component composition is unsupported.");
        ambiguous = true;
      }
      return;
    }
    if (node.type !== "JSXElement") return;

    const opening = node.openingElement;
    const name = jsxIdentifierName(opening?.name);
    if (!name) {
      if (opening?.name?.type === "JSXMemberExpression") {
        const objectName = jsxIdentifierName(opening.name.object);
        const propertyName = jsxIdentifierName(opening.name.property);
        const binding = ownerAnalysis.imports.get(objectName);
        if (binding?.source === "react" && ["default", "*"].includes(binding.importedName)
          && ["Fragment", "StrictMode"].includes(propertyName)) {
          for (const child of node.children || []) visit(child, state);
        } else {
          addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_JSX_MEMBER", ownerAnalysis.path, ownerComponentName, "JSX member composition could not be resolved.");
          ambiguous = true;
        }
      } else {
        addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_JSX_ELEMENT", ownerAnalysis.path, ownerComponentName, "JSX element name could not be resolved.");
        ambiguous = true;
      }
      return;
    }

    if (hasSupportedReactRouterBinding(ownerAnalysis, name, "Routes")) {
      for (const child of node.children || []) visit(child, { insideRoutes: true });
      return;
    }
    if (hasSupportedReactRouterBinding(ownerAnalysis, name, "Route")) {
      const result = analyzeStaticRouteOpening(opening, ownerAnalysis, analyses, {
        conditional: false,
        insideRoutes: state.insideRoutes,
        routeChildren: node.children || [],
        evidence,
      });
      if (result.ambiguous) {
        addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_ROUTE_COMPOSITION", ownerAnalysis.path, ownerComponentName, "Route composition is outside the supported static pattern.");
        ambiguous = true;
      }
      else routes.push(result.route);
      return;
    }
    const binding = ownerAnalysis.imports.get(name);
    const routerLink = hasSupportedReactRouterBinding(ownerAnalysis, name, "Link")
      || hasSupportedReactRouterBinding(ownerAnalysis, name, "NavLink");
    if (/^[a-z]/.test(name) || isTransparentWrapper(binding) || (routerLink && !state.insideRoutes)) {
      for (const child of node.children || []) visit(child, state);
      return;
    }
    if (/^[A-Z]/.test(name)) {
      const wrapper = componentResolution(ownerAnalysis, name, analyses);
      if (node.children.length && forwardsContextChildren(wrapper)) {
        recordRenderedComponent(evidence, wrapper, name);
        for (const child of node.children) visit(child, state);
        return;
      }
      renderedComponents.add(name);
      if (!state.insideRoutes && node.children.length && forwardsLayoutChildren(wrapper)
        && !opening.attributes.some((attr) => attr.type === "JSXSpreadAttribute" || attr.name?.name === "children")) {
        for (const child of node.children) visit(child, state);
        return;
      }
      if ((node.children || []).some((child) => containsUnsupportedRouteSyntax(child) || jsxContainsComposition(child))) {
        addRenderedCompositionAmbiguity(evidence, "UNSUPPORTED_COMPONENT_CHILD_COMPOSITION", ownerAnalysis.path, name, "Component children contain unsupported nested composition.");
        ambiguous = true;
      }
    }
  };
  visit(expression);
  return { routes, renderedComponents, ambiguous };
}

function supportedRootRenderExpression(entryAnalysis, expression) {
  if (expression?.type !== "CallExpression" || expression.callee?.type !== "MemberExpression"
    || expression.callee.computed || expression.callee.property?.name !== "render") return null;
  const rendered = expression.arguments?.[0];
  if (!rendered || !["JSXElement", "JSXFragment"].includes(rendered.type)) return null;

  const target = expression.callee.object;
  if (target?.type === "CallExpression") {
    const createRoot = target.callee;
    if (createRoot?.type === "Identifier") {
      const binding = entryAnalysis.imports.get(createRoot.name);
      if (binding?.source === "react-dom/client" && binding.importedName === "createRoot") return rendered;
    }
    if (createRoot?.type === "MemberExpression" && !createRoot.computed
      && createRoot.object?.type === "Identifier" && createRoot.property?.name === "createRoot") {
      const binding = entryAnalysis.imports.get(createRoot.object.name);
      if (binding?.source === "react-dom/client" && ["default", "*"].includes(binding.importedName)) return rendered;
    }
    return null;
  }

  if (target?.type === "Identifier") {
    const binding = entryAnalysis.imports.get(target.name);
    if (binding?.source === "react-dom" && ["default", "*"].includes(binding.importedName)) return rendered;
  }
  return null;
}

function analyzeRenderedFrontendComposition(sourceFiles, frontendEntrypoint) {
  const byPath = new Map((sourceFiles || []).map((file) => [file.path, file.content || ""]));
  const analyses = new Map();
  for (const [filePath, source] of byPath) {
    const analysis = frontendComponentAnalysis(filePath, source, byPath);
    if (analysis) analyses.set(filePath, analysis);
  }
  const entryPath = typeof frontendEntrypoint === "string" ? normalizeFrontendPath(frontendEntrypoint) : "";
  const evidence = {
    frontendEntrypoint: entryPath || null,
    files: new Set(),
    components: new Map(),
    componentTargets: new Map(),
    rootTarget: null,
    ambiguities: [],
    ambiguityKeys: new Set(),
  };
  const result = (routes, ambiguous) => ({
    routes,
    hasRouteDeclaration: routes.length > 0,
    ambiguous,
    evidence,
  });
  const entry = analyses.get(entryPath);
  if (!entry) {
    addRenderedCompositionAmbiguity(evidence, "FRONTEND_ENTRYPOINT_UNRESOLVED", entryPath || null, null, "Canonical frontend entrypoint is missing or could not be parsed.");
    return result([], true);
  }
  evidence.files.add(entryPath);

  const queue = [];
  const rootExpressions = (entry.ast.program.body || [])
    .filter((node) => node.type === "ExpressionStatement")
    .map((node) => supportedRootRenderExpression(entry, node.expression))
    .filter(Boolean);
  if (rootExpressions.length !== 1) {
    addRenderedCompositionAmbiguity(
      evidence,
      rootExpressions.length ? "REACT_ROOT_AMBIGUOUS" : "REACT_ROOT_UNSUPPORTED",
      entryPath,
      null,
      rootExpressions.length ? "Multiple supported React render roots were found." : "No supported direct React render root was found.",
    );
    return result([], true);
  }
  evidence.rootTarget = { analysis: entry, expression: rootExpressions[0] };

  let ambiguous = false;
  const rootInspection = inspectReturnedJsx(rootExpressions[0], entry, analyses, evidence);
  if (rootInspection.ambiguous) ambiguous = true;
  for (const name of rootInspection.renderedComponents) {
    const resolved = componentResolution(entry, name, analyses);
    if (resolved.status === "resolved") {
      recordRenderedComponent(evidence, resolved, name);
      queue.push(resolved);
    } else if (resolved.status !== "external") {
      const targetPath = entry.imports.get(name)?.resolvedPath || entry.path;
      addRenderedCompositionAmbiguity(evidence, "COMPONENT_RESOLUTION_INCONCLUSIVE", targetPath, name, "Rendered root component could not be resolved through a supported direct export.");
      ambiguous = true;
    }
  }
  const routes = [...rootInspection.routes];
  if (!queue.length && !routes.length) {
    addRenderedCompositionAmbiguity(evidence, "RENDERED_COMPOSITION_EMPTY", entryPath, null, "The supported render root did not expose a resolvable local component or static route composition.");
    ambiguous = true;
  }
  if (ambiguous) return result(routes, true);

  const visited = new Set();
  while (queue.length && !ambiguous) {
    const resolution = queue.shift();
    const key = `${resolution.analysis.path}:${resolution.componentName}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const returned = supportedComponentReturn(resolution.node);
    if (returned.status !== "resolved") {
      addRenderedCompositionAmbiguity(evidence, "COMPONENT_RETURN_UNSUPPORTED", resolution.analysis.path, resolution.componentName, "Component does not have one supported direct JSX return.");
      ambiguous = true;
      break;
    }
    const inspected = inspectReturnedJsx(returned.expression, resolution.analysis, analyses, evidence, resolution.componentName);
    routes.push(...inspected.routes);
    if (inspected.ambiguous) {
      ambiguous = true;
      break;
    }
    for (const name of inspected.renderedComponents) {
      const resolved = componentResolution(resolution.analysis, name, analyses);
      if (resolved.status === "resolved") {
        recordRenderedComponent(evidence, resolved, name);
        queue.push(resolved);
      }
      else if (resolved.status !== "external") {
        const targetPath = resolution.analysis.imports.get(name)?.resolvedPath || resolution.analysis.path;
        addRenderedCompositionAmbiguity(evidence, "COMPONENT_RESOLUTION_INCONCLUSIVE", targetPath, name, "Rendered component could not be resolved through a supported direct export.");
        ambiguous = true;
        break;
      }
    }
  }
  return result(routes, ambiguous);
}

function collectRenderedStaticRoutes(sourceFiles, frontendEntrypoint) {
  const composition = analyzeRenderedFrontendComposition(sourceFiles, frontendEntrypoint);
  return {
    routes: composition.routes,
    hasRouteDeclaration: composition.hasRouteDeclaration,
    ambiguous: composition.ambiguous,
  };
}

function normalizeRenderedPageDefinitions(pageDefinitions) {
  return Array.isArray(pageDefinitions)
    ? pageDefinitions
      .filter((page) => typeof page?.id === "string" && page.id.trim() && typeof page?.name === "string" && page.name.trim())
      .map((page) => ({ id: page.id, name: page.name }))
    : [];
}

function collectRenderedOwnershipEvidence(pageOwnership, renderedFiles, pageDefinitions) {
  if (!Array.isArray(pageOwnership) || pageOwnership.length === 0) {
    return {
      status: "unresolved",
      confidence: "inconclusive",
      source: "no-authoritative-page-ownership",
      reason: Array.isArray(pageOwnership)
        ? "Authoritative staged page ownership contained no entries."
        : "Authoritative staged page ownership was not supplied.",
      entries: [],
      pageAssociations: [],
    };
  }

  const pages = normalizeRenderedPageDefinitions(pageDefinitions);
  const pageByName = new Map(pages.map((page) => [page.name.trim().toLowerCase(), page]));
  const renderedPathSet = new Set(renderedFiles);
  const entries = [];
  const pageAssociations = new Map();
  let unresolved = false;
  for (const ownership of pageOwnership) {
    const filePath = typeof ownership?.path === "string" ? ownership.path : "";
    if (!filePath) {
      unresolved = true;
      continue;
    }
    const rendered = renderedPathSet.has(filePath);
    const role = ownership.role === "shared" ? "shared" : ownership.role === "page" ? "page" : null;
    const pageNames = Array.isArray(ownership.pages)
      ? ownership.pages.filter((page) => typeof page === "string" && page.trim())
      : [];
    const resolvedPages = pageNames.map((pageName) => pageByName.get(pageName.trim().toLowerCase()) || null);
    if (!pageNames.length || resolvedPages.some((page) => !page)) unresolved = true;
    entries.push({
      filePath,
      role,
      pageNames,
      pageIds: resolvedPages.filter(Boolean).map((page) => page.id),
      pagePairs: pageNames.map((pageName, index) => ({
        pageName,
        pageId: resolvedPages[index]?.id || null,
      })),
      rendered,
      confidence: pageNames.length && !resolvedPages.some((page) => !page) ? "proven" : "inconclusive",
    });
    if (!role) unresolved = true;
    if (ownership.role !== "page" || !rendered) continue;
    for (const page of resolvedPages.filter(Boolean)) {
      const existing = pageAssociations.get(page.id) || {
        pageId: page.id,
        pageName: page.name,
        filePaths: [],
        confidence: "proven",
      };
      if (!existing.filePaths.includes(filePath)) existing.filePaths.push(filePath);
      pageAssociations.set(page.id, existing);
    }
  }
  const pageOrder = new Map(pages.map((page, index) => [page.id, index]));
  const orderedPageAssociations = [...pageAssociations.values()]
    .sort((left, right) => (pageOrder.get(left.pageId) ?? Number.MAX_SAFE_INTEGER)
      - (pageOrder.get(right.pageId) ?? Number.MAX_SAFE_INTEGER));
  return {
    status: unresolved ? "unresolved" : "proven",
    confidence: unresolved ? "inconclusive" : "proven",
    source: "stage-a-pageOwnership",
    ...(unresolved ? { reason: "One or more explicit ownership entries could not be resolved to canonical pages." } : {}),
    entries,
    pageAssociations: orderedPageAssociations,
  };
}

function collectFrontendRenderedCompositionEvidence(sourceFiles, frontendEntrypoint, options = {}) {
  const composition = analyzeRenderedFrontendComposition(sourceFiles, frontendEntrypoint);
  const components = [...composition.evidence.components.values()]
    .sort((left, right) => `${left.filePath}:${left.name}`.localeCompare(`${right.filePath}:${right.name}`));
  const ambiguities = [...composition.evidence.ambiguities]
    .sort((left, right) => `${left.filePath || ""}:${left.componentName || ""}:${left.code}`
      .localeCompare(`${right.filePath || ""}:${right.componentName || ""}:${right.code}`));
  const componentsByKey = new Map([...composition.evidence.components.entries()]);
  const ownership = collectRenderedOwnershipEvidence(
    options?.pageOwnership,
    [...composition.evidence.files],
    options?.pageDefinitions,
  );
  const ownershipByPath = new Map(ownership.entries
    .filter((entry) => entry.role === "page" && entry.rendered)
    .map((entry) => [entry.filePath, entry]));
  const canonicalPageOrder = new Map(normalizeRenderedPageDefinitions(options?.pageDefinitions)
    .map((page, index) => [page.id, index]));
  const routes = composition.routes.map((route) => {
    const renderedComponents = (Array.isArray(route.componentRefs) ? route.componentRefs : [])
      .map((key) => componentsByKey.get(key))
      .filter(Boolean);
    const routePageEntries = renderedComponents
      .map((component) => ownershipByPath.get(component.filePath))
      .filter(Boolean);
    const ownedPages = [...new Map(routePageEntries
      .filter(Boolean)
      .flatMap((entry) => entry.pagePairs.filter((pair) => pair.pageId).map((pair) => [pair.pageId, pair.pageName]))).entries()];
    const orderedOwnedPages = ownedPages.sort((left, right) => {
      return (canonicalPageOrder.get(left[0]) ?? Number.MAX_SAFE_INTEGER)
        - (canonicalPageOrder.get(right[0]) ?? Number.MAX_SAFE_INTEGER);
    });
    return {
      ...route,
      renderedComponents,
      pageIds: orderedOwnedPages.map(([pageId]) => pageId),
      pageNames: orderedOwnedPages.map(([, pageName]) => pageName),
      pageStatus: orderedOwnedPages.length && routePageEntries.every((entry) => entry.confidence === "proven") ? "proven" : "unresolved",
    };
  }).map(({ componentRefs, ...route }) => route);
  const pageAssociations = ownership.pageAssociations.map((association) => ({
    ...association,
    components: components.filter((component) => association.filePaths.includes(component.filePath)),
  }));
  return {
    frontendEntrypoint: composition.evidence.frontendEntrypoint,
    files: [...composition.evidence.files].sort(),
    components,
    routes,
    ownership,
    pageAssociations,
    complete: !composition.ambiguous && ambiguities.length === 0,
    ambiguities,
  };
}

const FRONTEND_REQUEST_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

function addFrontendRequestAmbiguity(state, item) {
  if (!state || !item?.code || state.ambiguities.length >= 32) return;
  const normalized = {
    code: item.code,
    filePath: item.filePath || null,
    ...(item.componentName ? { componentName: item.componentName } : {}),
    ...(item.renderedName ? { renderedName: item.renderedName } : {}),
    ...(item.handlerName ? { handlerName: item.handlerName } : {}),
    ...(item.reason ? { reason: item.reason } : {}),
  };
  const key = JSON.stringify(normalized);
  if (state.ambiguityKeys.has(key)) return;
  state.ambiguityKeys.add(key);
  state.ambiguities.push(normalized);
}

function bindingPatternHasName(pattern, name) {
  if (!pattern || !name) return false;
  if (pattern.type === "Identifier") return pattern.name === name;
  if (pattern.type === "RestElement") return bindingPatternHasName(pattern.argument, name);
  if (pattern.type === "AssignmentPattern") return bindingPatternHasName(pattern.left, name);
  if (pattern.type === "ObjectPattern") {
    return (pattern.properties || []).some((property) => bindingPatternHasName(property.value || property.argument, name));
  }
  if (pattern.type === "ArrayPattern") return (pattern.elements || []).some((element) => bindingPatternHasName(element, name));
  return false;
}

function collectBindingPatternNames(pattern, names) {
  if (!pattern || !names) return;
  if (pattern.type === "Identifier") {
    names.add(pattern.name);
    return;
  }
  if (pattern.type === "RestElement") {
    collectBindingPatternNames(pattern.argument, names);
    return;
  }
  if (pattern.type === "AssignmentPattern") {
    collectBindingPatternNames(pattern.left, names);
    return;
  }
  if (pattern.type === "ObjectPattern") {
    (pattern.properties || []).forEach((property) => collectBindingPatternNames(property.value || property.argument, names));
    return;
  }
  if (pattern.type === "ArrayPattern") {
    (pattern.elements || []).forEach((element) => collectBindingPatternNames(element, names));
  }
}

function unresolvedJsxComponentIssues(sourceFiles, byPath) {
  const issues = [];
  for (const filePath of sourceFiles || []) {
    const ast = parseFrontendComposition(byPath.get(filePath) || "");
    if (!ast) continue;

    const bindings = new Set();
    const renderedComponents = new Set();
    walkFrontendAst(ast, (node) => {
      if (node.type === "ImportDeclaration") {
        (node.specifiers || []).forEach((specifier) => {
          if (specifier.local?.name) bindings.add(specifier.local.name);
        });
        return;
      }
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"].includes(node.type)) {
        if (node.id?.name) bindings.add(node.id.name);
        (node.params || []).forEach((parameter) => collectBindingPatternNames(parameter, bindings));
      } else if (["ClassDeclaration", "ClassExpression", "TSEnumDeclaration", "TSModuleDeclaration"].includes(node.type)) {
        if (node.id?.name) bindings.add(node.id.name);
      } else if (node.type === "VariableDeclarator") {
        collectBindingPatternNames(node.id, bindings);
      } else if (node.type === "CatchClause") {
        collectBindingPatternNames(node.param, bindings);
      }

      if (node.type !== "JSXOpeningElement" || node.name?.type !== "JSXIdentifier") return;
      const componentName = node.name.name;
      if (/^[A-Z]/.test(componentName) && !componentName.includes("-")) renderedComponents.add(componentName);
    });

    for (const componentName of renderedComponents) {
      if (bindings.has(componentName)) continue;
      issues.push({
        code: "UNRESOLVED_JSX_COMPONENT",
        path: filePath,
        componentName: componentName.slice(0, 160),
        message: `The reachable frontend file ${filePath} renders <${componentName} /> without an import, declaration, or parameter binding.`,
      });
      if (issues.length >= 5) return issues;
    }
  }
  return issues;
}

function declarationBindsName(node, name) {
  if (!node) return false;
  if (["FunctionDeclaration", "ClassDeclaration"].includes(node.type)) return node.id?.name === name;
  if (node.type !== "VariableDeclaration") return false;
  return (node.declarations || []).some((declaration) => bindingPatternHasName(declaration.id, name));
}

function functionScopeBindsName(node, name) {
  let found = false;
  walkFrontendAst(node, (current) => {
    if (found) return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(current.type)) {
      if (current.id?.name === name || (current.params || []).some((param) => bindingPatternHasName(param, name))) found = true;
      return;
    }
    if (current.type === "VariableDeclarator" && bindingPatternHasName(current.id, name)) found = true;
    if (current.type === "ClassDeclaration" && current.id?.name === name) found = true;
    if (current.type === "CatchClause" && bindingPatternHasName(current.param, name)) found = true;
  });
  return found;
}

function bindingIsMutated(ast, name) {
  let mutated = false;
  walkFrontendAst(ast, (node) => {
    if (mutated) return;
    if (node.type === "AssignmentExpression" && bindingPatternHasName(node.left, name)) mutated = true;
    if (node.type === "UpdateExpression" && node.argument?.type === "Identifier" && node.argument.name === name) mutated = true;
  });
  return mutated;
}

function globalFetchIsReassigned(ast) {
  let reassigned = false;
  walkFrontendAst(ast, (node) => {
    if (reassigned || node.type !== "AssignmentExpression" || node.left?.type !== "MemberExpression") return;
    const objectName = node.left.object?.type === "Identifier" ? node.left.object.name : null;
    const propertyName = node.left.computed
      ? (node.left.property?.type === "StringLiteral" ? node.left.property.value : null)
      : node.left.property?.name;
    if (["window", "globalThis"].includes(objectName) && propertyName === "fetch") reassigned = true;
  });
  return reassigned;
}

function requestBindingIsSafe(analysis, componentNode, handlerNode, name, expectedImport = null) {
  const imported = analysis.imports.get(name);
  if (expectedImport) {
    if (imported?.source !== expectedImport || !["default", "*"].includes(imported.importedName)) return false;
  } else if (imported) return false;

  for (const statement of analysis.ast?.program?.body || []) {
    if (statement.type === "ImportDeclaration") continue;
    const declaration = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? statement.declaration
      : statement;
    if (declarationBindsName(declaration, name) && declaration !== componentNode && declaration !== handlerNode) return false;
  }
  if (componentNode && functionScopeBindsName(componentNode, name)) return false;
  if (handlerNode && handlerNode !== componentNode && functionScopeBindsName(handlerNode, name)) return false;
  if (name === "fetch" && !expectedImport && globalFetchIsReassigned(analysis.ast)) return false;
  return !bindingIsMutated(analysis.ast, name);
}

function directFunctionCandidates(statements, name) {
  const candidates = [];
  for (const statement of statements || []) {
    const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? statement.declaration
      : statement;
    if (node?.type === "FunctionDeclaration" && node.id?.name === name) candidates.push(node);
    if (node?.type !== "VariableDeclaration") continue;
    for (const declaration of node.declarations || []) {
      if (declaration.id?.type === "Identifier" && declaration.id.name === name
        && ["ArrowFunctionExpression", "FunctionExpression"].includes(declaration.init?.type)) {
        candidates.push(declaration.init);
      }
    }
  }
  return candidates;
}

function directIdentifierAliasTargets(statements, name) {
  const targets = [];
  for (const statement of statements || []) {
    const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? statement.declaration
      : statement;
    if (node?.type !== "VariableDeclaration") continue;
    for (const declaration of node.declarations || []) {
      if (declaration.id?.type === "Identifier" && declaration.id.name === name
        && declaration.init?.type === "Identifier") targets.push(declaration.init.name);
    }
  }
  return targets;
}

function directBindingDeclarations(statements, name) {
  const declarations = [];
  for (const statement of statements || []) {
    const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? statement.declaration
      : statement;
    if (["FunctionDeclaration", "ClassDeclaration"].includes(node?.type) && node.id?.name === name) {
      declarations.push(node);
      continue;
    }
    if (node?.type !== "VariableDeclaration") continue;
    for (const declaration of node.declarations || []) {
      if (bindingPatternHasName(declaration.id, name)) declarations.push(declaration);
    }
  }
  return declarations;
}

function hasNestedBinding(statements, name) {
  let found = false;
  const visit = (node) => {
    if (!node || typeof node !== "object" || found) return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
      if (node.id?.name === name) found = true;
      return;
    }
    if (node.type === "VariableDeclarator" && bindingPatternHasName(node.id, name)) {
      found = true;
      return;
    }
    if (node.type === "ClassDeclaration" && node.id?.name === name) {
      found = true;
      return;
    }
    if (node.type === "CatchClause" && bindingPatternHasName(node.param, name)) {
      found = true;
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach((child) => visit(child));
      else if (value && typeof value === "object" && typeof value.type === "string") visit(value);
    }
  };
  for (const statement of statements || []) {
    const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
      ? statement.declaration
      : statement;
    if (declarationBindsName(node, name)) continue;
    visit(node);
  }
  return found;
}

function resolveAttachedHandler(target, handlerName) {
  if (!handlerName || target.analysis.imports.has(handlerName)) return { status: "inconclusive", reason: "imported-handler" };
  const componentStatements = target.node?.body?.type === "BlockStatement" ? target.node.body.body : [];
  if ((target.node?.params || []).some((param) => bindingPatternHasName(param, handlerName))) {
    return { status: "inconclusive", reason: "shadowed-handler-parameter" };
  }

  const localDeclarations = directBindingDeclarations(componentStatements, handlerName);
  if (localDeclarations.length) {
    const localCandidates = directFunctionCandidates(componentStatements, handlerName);
    if (localDeclarations.length !== 1 || localCandidates.length !== 1
      || bindingIsMutated(target.analysis.ast, handlerName)) {
      return {
        status: "inconclusive",
        reason: localDeclarations.length > 1 || localCandidates.length > 1
          ? "ambiguous-handler"
          : "unsupported-or-reassigned-local-handler",
      };
    }
    const declaration = localDeclarations[0];
    if (declaration.type === "VariableDeclarator") {
      const returned = supportedComponentReturn(target.node);
      if (returned.status !== "resolved" || !Number.isInteger(declaration.end)
        || !Number.isInteger(returned.expression?.start) || declaration.end >= returned.expression.start) {
        return { status: "inconclusive", reason: "handler-initialized-after-return" };
      }
    }
    return { status: "resolved", node: localCandidates[0] };
  }
  if (hasNestedBinding(componentStatements, handlerName)) {
    return { status: "inconclusive", reason: "conditional-or-nested-handler" };
  }

  const moduleStatements = target.analysis.ast?.program?.body || [];
  const moduleDeclarations = directBindingDeclarations(moduleStatements, handlerName)
    .filter((node) => node !== target.node);
  const moduleCandidates = directFunctionCandidates(moduleStatements, handlerName)
    .filter((node, index, values) => values.indexOf(node) === index && node !== target.node);
  if (moduleDeclarations.length !== 1 || moduleCandidates.length !== 1
    || bindingIsMutated(target.analysis.ast, handlerName)) {
    return {
      status: "inconclusive",
      reason: moduleDeclarations.length > 1 || moduleCandidates.length > 1
        ? "ambiguous-handler"
        : "unresolved-or-reassigned-handler",
    };
  }
  return { status: "resolved", node: moduleCandidates[0] };
}

function literalApiPath(node) {
  if (node?.type !== "StringLiteral") return { status: "inconclusive" };
  const value = node.value;
  if (!(value === "/api" || value.startsWith("/api/"))) return { status: "irrelevant" };
  const requestPath = value.split(/[?#]/, 1)[0];
  if (!requestPath || requestPath.includes("\\") || /\s/.test(requestPath)) return { status: "inconclusive" };
  return { status: "resolved", path: requestPath };
}

function fetchMethod(argumentsList) {
  if (argumentsList.length === 1) return { status: "resolved", method: "GET" };
  if (argumentsList.length !== 2 || argumentsList[1]?.type !== "ObjectExpression") return { status: "inconclusive" };
  const methodValues = [];
  for (const property of argumentsList[1].properties || []) {
    if (property.type !== "ObjectProperty" || property.computed || property.type === "SpreadElement") return { status: "inconclusive" };
    const propertyName = property.key?.type === "Identifier" ? property.key.name
      : property.key?.type === "StringLiteral" ? property.key.value : null;
    if (propertyName !== "method") continue;
    if (property.value?.type !== "StringLiteral") return { status: "inconclusive" };
    methodValues.push(property.value.value.toUpperCase());
  }
  if (methodValues.length > 1) return { status: "inconclusive" };
  const method = methodValues[0] || "GET";
  return FRONTEND_REQUEST_METHODS.has(method) ? { status: "resolved", method } : { status: "inconclusive" };
}

function requestTargetIdentity(target) {
  const componentName = target.componentName && target.componentName !== "__default__" ? target.componentName : null;
  return {
    filePath: target.analysis.path,
    componentName,
    renderedName: target.renderedName || componentName,
  };
}

function addFrontendRequest(state, call, target, handler, method, requestPath, sourceType) {
  const identity = requestTargetIdentity(target);
  const fact = {
    method,
    path: requestPath,
    filePath: identity.filePath,
    componentName: identity.componentName,
    renderedName: identity.renderedName,
    sourceType,
    handlerType: handler.type,
    ...(handler.name ? { handlerName: handler.name } : {}),
    ...(Number.isInteger(call.loc?.start?.line) ? { line: call.loc.start.line } : {}),
  };
  const key = `${fact.filePath}:${call.start}:${fact.method}:${fact.path}`;
  if (state.requestKeys.has(key)) return;
  state.requestKeys.add(key);
  state.requests.push(fact);
}

function requestLikeCall(node, analysis) {
  if (node?.type !== "CallExpression") return null;
  if (node.callee?.type === "Identifier") {
    if (node.callee.name === "fetch") return "fetch";
    if (analysis.imports.get(node.callee.name)?.source === "axios") return "axios-callable";
    return null;
  }
  if (node.callee?.type !== "MemberExpression") return null;
  const objectName = node.callee.object?.type === "Identifier" ? node.callee.object.name : null;
  const methodName = !node.callee.computed && node.callee.property?.type === "Identifier" ? node.callee.property.name : null;
  if (objectName && analysis.imports.get(objectName)?.source === "axios") {
    if (!methodName) return "axios-computed";
    return FRONTEND_REQUEST_METHODS.has(methodName.toUpperCase()) ? "axios" : "axios-unsupported";
  }
  if (methodName && FRONTEND_REQUEST_METHODS.has(methodName.toUpperCase())
    && literalApiPath(node.arguments?.[0]).status === "resolved") return "custom-client";
  return null;
}

function containsRequestLikeCall(node, analysis) {
  let found = false;
  walkFrontendAst(node, (current) => {
    if (!found && requestLikeCall(current, analysis)) found = true;
  });
  return found;
}

function localFunctionContainsRequest(statements, name, analysis) {
  if (!name || bindingIsMutated(analysis.ast, name)) return false;
  const candidates = directFunctionCandidates(statements, name);
  return candidates.length === 1 && containsRequestLikeCall(candidates[0], analysis);
}

function analyzeDirectHandlerExpression(expression, target, handler, state) {
  let current = expression;
  while (["AwaitExpression", "TSAsExpression", "TSTypeAssertion"].includes(current?.type)) current = current.argument || current.expression;
  if (current?.type === "AssignmentExpression") current = current.right;
  if (current?.type !== "CallExpression") {
    if (containsRequestLikeCall(current, target.analysis)) {
      addFrontendRequestAmbiguity(state, {
        ...requestTargetIdentity(target),
        code: "UNSUPPORTED_REQUEST_CONTROL_FLOW",
        handlerName: handler.name,
        reason: "A potential request appears inside unsupported handler control flow.",
      });
    }
    return;
  }

  const kind = requestLikeCall(current, target.analysis);
  if (!kind) {
    const helperName = current.callee?.type === "Identifier" ? current.callee.name : null;
    const resolvedHelper = helperName ? resolveAttachedHandler(target, helperName) : null;
    const resolvedHelperContainsRequest = resolvedHelper?.status === "resolved"
      && containsRequestLikeCall(resolvedHelper.node, target.analysis);
    const handlerLocalContainsRequest = localFunctionContainsRequest(
      handler.localStatements,
      helperName,
      target.analysis,
    );
    const aliasTargets = helperName && !bindingIsMutated(target.analysis.ast, helperName)
      ? directIdentifierAliasTargets(handler.localStatements, helperName)
      : [];
    const handlerAliasContainsRequest = aliasTargets.length === 1
      && localFunctionContainsRequest(handler.localStatements, aliasTargets[0], target.analysis);
    const memberHelperName = current.callee?.type === "MemberExpression"
      && current.callee.object?.type === "Identifier" ? current.callee.object.name : null;
    const memberMethod = current.callee?.type === "MemberExpression" && !current.callee.computed
      ? current.callee.property?.name : null;
    const handlerMemberContainsRequest = ["call", "apply", "bind"].includes(memberMethod)
      && localFunctionContainsRequest(handler.localStatements, memberHelperName, target.analysis);
    if ((helperName && target.analysis.imports.has(helperName))
      || resolvedHelperContainsRequest
      || handlerLocalContainsRequest
      || handlerAliasContainsRequest
      || handlerMemberContainsRequest
      || containsRequestLikeCall(current.callee, target.analysis)
      || containsRequestLikeCall(current.arguments, target.analysis)) {
      addFrontendRequestAmbiguity(state, {
        ...requestTargetIdentity(target),
        code: "UNSUPPORTED_REQUEST_HELPER_CHAIN",
        handlerName: handler.name,
        reason: "A helper or callback chain may contain a request but is outside the supported one-hop handler scope.",
      });
    }
    return;
  }

  if (["axios-callable", "axios-computed", "axios-unsupported", "custom-client"].includes(kind)) {
    addFrontendRequestAmbiguity(state, {
      ...requestTargetIdentity(target),
      code: "UNSUPPORTED_REQUEST_CLIENT",
      handlerName: handler.name,
      reason: "The request uses an unsupported client or computed request method.",
    });
    return;
  }

  const requestPath = literalApiPath(current.arguments?.[0]);
  if (requestPath.status === "irrelevant") return;
  if (requestPath.status !== "resolved") {
    addFrontendRequestAmbiguity(state, {
      ...requestTargetIdentity(target),
      code: "DYNAMIC_REQUEST_URL",
      handlerName: handler.name,
      reason: "The request URL is not a supported literal same-origin API path.",
    });
    return;
  }

  if (kind === "fetch") {
    if (!requestBindingIsSafe(target.analysis, target.node, handler.node, "fetch")) {
      addFrontendRequestAmbiguity(state, {
        ...requestTargetIdentity(target),
        code: "UNRESOLVED_FETCH_BINDING",
        handlerName: handler.name,
        reason: "The fetch binding is imported, shadowed, declared, or reassigned.",
      });
      return;
    }
    const method = fetchMethod(current.arguments || []);
    if (method.status !== "resolved") {
      addFrontendRequestAmbiguity(state, {
        ...requestTargetIdentity(target),
        code: "DYNAMIC_REQUEST_METHOD",
        handlerName: handler.name,
        reason: "The fetch options do not expose one supported static HTTP method.",
      });
      return;
    }
    addFrontendRequest(state, current, target, handler, method.method, requestPath.path, "fetch");
    return;
  }

  const axiosBinding = current.callee.object.name;
  if (!requestBindingIsSafe(target.analysis, target.node, handler.node, axiosBinding, "axios")) {
    addFrontendRequestAmbiguity(state, {
      ...requestTargetIdentity(target),
      code: "UNRESOLVED_AXIOS_BINDING",
      handlerName: handler.name,
      reason: "The Axios binding is unsupported, shadowed, or reassigned.",
    });
    return;
  }
  addFrontendRequest(state, current, target, handler, current.callee.property.name.toUpperCase(), requestPath.path, "axios");
}

function containsHandlerTerminator(node) {
  let found = false;
  const visit = (current) => {
    if (!current || typeof current !== "object" || found) return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(current.type)) return;
    if (["ReturnStatement", "ThrowStatement"].includes(current.type)) {
      found = true;
      return;
    }
    for (const [key, value] of Object.entries(current)) {
      if (["loc", "start", "end"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach((child) => visit(child));
      else if (value && typeof value === "object" && typeof value.type === "string") visit(value);
    }
  };
  visit(node);
  return found;
}

function analyzeAttachedHandler(handlerNode, target, handler, state) {
  const expressions = [];
  const localStatements = handlerNode.body?.type === "BlockStatement" ? handlerNode.body.body : [];
  if (handlerNode.type === "ArrowFunctionExpression" && handlerNode.body?.type !== "BlockStatement") {
    expressions.push(handlerNode.body);
  } else if (handlerNode.body?.type === "BlockStatement") {
    for (let index = 0; index < localStatements.length; index += 1) {
      const statement = localStatements[index];
      if (statement.type === "ReturnStatement" || statement.type === "ThrowStatement") {
        if (statement.argument) expressions.push(statement.argument);
        break;
      }
      if (containsHandlerTerminator(statement)) {
        if (containsRequestLikeCall(statement, target.analysis)
          || containsRequestLikeCall(localStatements.slice(index + 1), target.analysis)) {
          addFrontendRequestAmbiguity(state, {
            ...requestTargetIdentity(target),
            code: "UNSUPPORTED_REQUEST_CONTROL_FLOW",
            handlerName: handler.name,
            reason: "A potential request follows conditional or unsupported handler termination.",
          });
        }
        break;
      }
      if (statement.type === "ExpressionStatement") expressions.push(statement.expression);
      else if (statement.type === "VariableDeclaration") {
        for (const declaration of statement.declarations || []) {
          if (declaration.init && !["ArrowFunctionExpression", "FunctionExpression"].includes(declaration.init.type)) expressions.push(declaration.init);
        }
      } else if (!["EmptyStatement", "FunctionDeclaration"].includes(statement.type)
        && containsRequestLikeCall(statement, target.analysis)) {
        addFrontendRequestAmbiguity(state, {
          ...requestTargetIdentity(target),
          code: "UNSUPPORTED_REQUEST_CONTROL_FLOW",
          handlerName: handler.name,
          reason: "A potential request appears inside unsupported handler control flow.",
        });
      }
    }
  }
  for (const expression of expressions) {
    analyzeDirectHandlerExpression(expression, target, { ...handler, node: handlerNode, localStatements }, state);
  }
}

function inspectRenderedEventAttributes(openingElement, target, state) {
  for (const attribute of openingElement.attributes || []) {
    if (attribute.type !== "JSXAttribute" || !/^on[A-Z]/.test(attribute.name?.name || "")) continue;
    const expression = attribute.value?.type === "JSXExpressionContainer" ? attribute.value.expression : null;
    if (["ArrowFunctionExpression", "FunctionExpression"].includes(expression?.type)) {
      analyzeAttachedHandler(expression, target, { type: "inline", name: null }, state);
      continue;
    }
    if (expression?.type === "Identifier") {
      const resolved = resolveAttachedHandler(target, expression.name);
      if (resolved.status === "resolved") {
        analyzeAttachedHandler(resolved.node, target, { type: "named", name: expression.name }, state);
      } else {
        addFrontendRequestAmbiguity(state, {
          ...requestTargetIdentity(target),
          code: "UNRESOLVED_EVENT_HANDLER",
          handlerName: expression.name,
          reason: `The directly attached handler is ${resolved.reason}.`,
        });
      }
      continue;
    }
    if (expression && expression.type !== "JSXEmptyExpression") {
      addFrontendRequestAmbiguity(state, {
        ...requestTargetIdentity(target),
        code: "UNSUPPORTED_EVENT_HANDLER",
        reason: "The rendered event handler uses unsupported indirection.",
      });
    }
  }
}

function inspectRenderedJsxRequests(expression, target, state) {
  const visit = (node, routeState = { insideRoutes: false }) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXFragment") {
      for (const child of node.children || []) visit(child, routeState);
      return;
    }
    if (["JSXText", "JSXEmptyExpression", "JSXExpressionContainer"].includes(node.type)) return;
    if (node.type !== "JSXElement") return;
    const opening = node.openingElement;
    const name = jsxIdentifierName(opening?.name);
    if (!name) {
      if (opening?.name?.type === "JSXMemberExpression") {
        const objectName = jsxIdentifierName(opening.name.object);
        const propertyName = jsxIdentifierName(opening.name.property);
        const binding = target.analysis.imports.get(objectName);
        if (binding?.source === "react" && ["default", "*"].includes(binding.importedName)
          && ["Fragment", "StrictMode"].includes(propertyName)) {
          for (const child of node.children || []) visit(child, routeState);
        }
      }
      return;
    }
    if (hasSupportedReactRouterBinding(target.analysis, name, "Routes")) {
      for (const child of node.children || []) visit(child, { insideRoutes: true });
      return;
    }
    if (hasSupportedReactRouterBinding(target.analysis, name, "Route")) {
      const hasNestedContent = (node.children || []).some((child) => child.type !== "JSXText" || child.value.trim());
      const pathValue = normalizeRoutePath(staticRouteAttributeValue(routeAttribute(opening, "path")));
      const elementAttribute = routeAttribute(opening, "element");
      const elementExpression = elementAttribute?.value?.type === "JSXExpressionContainer" ? elementAttribute.value.expression : null;
      if (routeState.insideRoutes && !hasNestedContent && !routeAttribute(opening, "index")
        && !(opening.attributes || []).some((attribute) => attribute.type === "JSXSpreadAttribute")
        && pathValue && !pathValue.split("/").some((segment) => segment.startsWith(":") || segment.includes("*"))
        && ["JSXElement", "JSXFragment"].includes(elementExpression?.type)) {
        visit(elementExpression, routeState);
      }
      return;
    }
    const binding = target.analysis.imports.get(name);
    if (/^[a-z]/.test(name)) inspectRenderedEventAttributes(opening, target, state);
    if (/^[a-z]/.test(name) || isTransparentWrapper(binding)) {
      for (const child of node.children || []) visit(child, routeState);
    }
  };
  visit(expression);
}

// A dynamic UI subtree cannot hide a supported request if every source module
// parses and the entire frontend has no request primitives or API destinations.
function isClientOnlyRouteTree(sourceFiles, composition) {
  if (!composition.routes.some((route) => route.status === "implemented")) return false;
  const uiAmbiguities = new Set(["UNSUPPORTED_ROUTE_COMPOSITION", "UNSUPPORTED_NATIVE_ELEMENT_CHILD", "COMPONENT_RESOLUTION_INCONCLUSIVE"]);
  if (composition.evidence.ambiguities.some((item) => !uiAmbiguities.has(item.code))) return false;
  const modules = new Map(sourceFiles.filter((file) => /^frontend\/.*\.[cm]?[jt]sx?$/i.test(file.path))
    .map((file) => [file.path, file.content]));
  for (const [filePath, source] of modules) {
    if (/\b(?:fetch|axios|XMLHttpRequest|WebSocket|EventSource|sendBeacon|action|formAction|require|eval)\b|\/api\b|\bimport\s*\(/i.test(source)) return false;
    const analysis = frontendComponentAnalysis(filePath, source, modules);
    if (!analysis || containsRequestLikeCall(analysis.ast, analysis)) return false;
    for (const node of analysis.ast.program.body) {
      if (!node.source) continue;
      const specifier = node.source.value;
      if (!resolveImportPath(filePath, specifier, modules) && !specifier.endsWith(".css")
        && !["react", "react-dom/client", "react-router-dom", "lucide-react"].includes(specifier)) return false;
    }
  }
  return modules.size > 0;
}

// A shared API module may sit behind context or hook calls. For route
// compatibility only, inventory every direct fetch in the source tree. This
// over-approximates calls and does not establish that a feature is reachable.
// A locally declared helper returning only { signal } cannot override method.
// Reject shadowing, aliases, other keys, unknown spreads and reassignment.
function signalOnlySpread(property, ast) {
  const call = property.argument;
  if (property.type !== "SpreadElement" || call?.type !== "CallExpression" || call.callee.type !== "Identifier") return false;
  const name = call.callee.name;
  const fn = ast.program.body.find((n) => n.type === "FunctionDeclaration" && n.id?.name === name);
  if (!fn || fn.async || fn.generator || fn.body.body.length !== 1 || bindingIsMutated(ast, name)) return false;
  const [statement] = fn.body.body;
  if (statement.type !== "ReturnStatement" || statement.argument?.type !== "ObjectExpression"
    || statement.argument.properties.length !== 1) return false;
  const [field] = statement.argument.properties;
  if (field.type !== "ObjectProperty" || field.computed || field.key.name !== "signal") return false;
  const knownCalls = new Set();
  walkFrontendAst(ast, (n) => {
    if (n.type === "CallExpression" && n.callee.name === name) knownCalls.add(n.callee);
  });
  let unsafe = false;
  walkFrontendAst(ast, (n) => {
    if (n.type === "Identifier" && n.name === name && n !== fn.id && n !== call.callee) {
      // Multiple direct invocations are fine, other bindings are not.
      if (!knownCalls.has(n)) unsafe = true;
    }
  });
  return !unsafe;
}

function staticModuleRequests(files, composition, state) {
  if (!composition.routes.some((route) => route.status === "implemented")
    || composition.evidence.ambiguities.some(({ code }) =>
      !["UNSUPPORTED_NATIVE_ELEMENT_CHILD", "COMPONENT_RESOLUTION_INCONCLUSIVE",
        "UNSUPPORTED_ROUTE_COMPOSITION", "COMPONENT_RETURN_UNSUPPORTED", "UNRESOLVED_NATIVE_ELEMENT_CHILD",
        "UNSUPPORTED_JSX_EXPRESSION"].includes(code))) return false;
  const { byPath, reached, unresolved } = findReachableFrontendFiles(files);
  if (unresolved.length) return false;
  const calls = [];
  for (const [filePath, source] of byPath) {
    if (!/^frontend\/.*\.[cm]?[jt]sx?$/i.test(filePath)) continue;
    if (/\b(?:axios|XMLHttpRequest|WebSocket|EventSource|sendBeacon|eval)\b|\bimport\s*\(/i.test(source)) return false;
    const analysis = frontendComponentAnalysis(filePath, source, byPath);
    if (!analysis || !requestBindingIsSafe(analysis, null, null, "fetch")) return false;
    for (const node of analysis.ast.program.body) {
      const specifier = node.source?.value;
      if (filePath === "frontend/vite.config.js" && !reached.has(filePath) && ["vite", "@vitejs/plugin-react"].includes(specifier)) continue;
      if (specifier && !resolveImportPath(filePath, specifier, byPath)
        && !["react", "react-dom/client", "react-router-dom", "lucide-react"].includes(specifier)) return false;
    }
    let references = 0;
    let unsupported = false;
    const start = calls.length;
    walkFrontendAst(analysis.ast, (node) => {
      if (node.type === "JSXOpeningElement" && /^[a-z]/.test(jsxIdentifierName(node.name) || "")
        && node.attributes.some((attr) => /^(?:action|formAction)$/i.test(attr.name?.name))) unsupported = true;
      const kind = requestLikeCall(node, analysis);
      if ((kind && kind !== "fetch") || (node.type === "Identifier" && node.name === "require")) unsupported = true;
      if (node.type === "Identifier" && node.name === "fetch") references++;
      if (node.type !== "CallExpression" || node.callee.type !== "Identifier" || node.callee.name !== "fetch") return;
      const url = node.arguments[0];
      // Substitution is safe only after the query separator.
      const prefix = url?.type === "TemplateLiteral" ? url.quasis[0].value.cooked : null;
      const path = url?.type === "StringLiteral" ? url.value.split("?")[0]
        : prefix?.includes("?") ? prefix.split("?")[0] : null;
      const [target, options] = node.arguments;
      const method = node.arguments.length === 2 && options.type === "ObjectExpression"
        ? fetchMethod([target, { ...options, properties: options.properties.filter((property) => !signalOnlySpread(property, analysis.ast)) }])
        : fetchMethod(node.arguments);
      if (!path || !/^\/api(?:\/[a-zA-Z0-9_-]+)+$/.test(path) || method.status !== "resolved"
        || !reached.has(filePath) || !/\.[cm]?[jt]s$/.test(filePath)) return;
      calls.push({ node, analysis, method: method.method, path });
    });
    if (unsupported || references !== calls.length - start || references !== (source.match(/\bfetch\b/g) || []).length) return false;
  }
  for (const { node, analysis, method, path } of calls) {
    addFrontendRequest(state, node, { analysis }, { type: "module" }, method, path, "fetch");
  }
  return calls.length > 0;
}

function collectFrontendRequestFacts(sourceFiles, frontendEntrypoint) {
  const composition = analyzeRenderedFrontendComposition(sourceFiles, frontendEntrypoint);
  const state = {
    requests: [],
    requestKeys: new Set(),
    ambiguities: [],
    ambiguityKeys: new Set(),
  };
  if (composition.evidence.rootTarget) {
    inspectRenderedJsxRequests(composition.evidence.rootTarget.expression, {
      analysis: composition.evidence.rootTarget.analysis,
      node: null,
      componentName: null,
      renderedName: null,
    }, state);
  }
  for (const target of composition.evidence.componentTargets.values()) {
    const returned = supportedComponentReturn(target.node);
    if (returned.status === "resolved") inspectRenderedJsxRequests(returned.expression, target, state);
  }
  const onlyForwardedHandlers = state.ambiguities.every((issue) =>
    issue.code === "UNRESOLVED_EVENT_HANDLER" && issue.reason === "The directly attached handler is shadowed-handler-parameter.");
  const requestsAccountedFor = !state.requests.length && onlyForwardedHandlers && composition.evidence.ambiguities.length > 0
    && ((!state.ambiguities.length && isClientOnlyRouteTree(sourceFiles, composition))
      || staticModuleRequests(sourceFiles, composition, state));
  if (requestsAccountedFor) state.ambiguities.length = 0;
  for (const ambiguity of requestsAccountedFor ? [] : composition.evidence.ambiguities) {
    addFrontendRequestAmbiguity(state, {
      code: ambiguity.code,
      filePath: ambiguity.filePath,
      componentName: ambiguity.componentName,
      reason: ambiguity.reason,
    });
  }
  state.requests.sort((left, right) => `${left.filePath}:${left.line || 0}:${left.method}:${left.path}`
    .localeCompare(`${right.filePath}:${right.line || 0}:${right.method}:${right.path}`));
  state.ambiguities.sort((left, right) => `${left.filePath || ""}:${left.componentName || ""}:${left.code}`
    .localeCompare(`${right.filePath || ""}:${right.componentName || ""}:${right.code}`));
  return {
    frontendEntrypoint: composition.evidence.frontendEntrypoint,
    requests: state.requests,
    ambiguities: state.ambiguities,
    complete: (requestsAccountedFor || !composition.ambiguous) && state.ambiguities.length === 0,
  };
}

function findRequestedPageCompletionIssues(sourceFiles, requestedPages, frontendEntrypoint, options = {}) {
  const pages = [...new Set((Array.isArray(requestedPages) ? requestedPages : [])
    .filter((page) => typeof page === "string" && page.trim())
    .map((page) => page.trim()))];
  if (!pages.length) return [];

  const composition = collectRenderedStaticRoutes(sourceFiles, frontendEntrypoint);
  const routes = composition.routes;
  const hasRouteDeclaration = composition.hasRouteDeclaration;
  const hasAmbiguousRouteDeclaration = composition.ambiguous;

  if (options.requirePageEvidence === true && pages.length > 1
    && (!hasRouteDeclaration || hasAmbiguousRouteDeclaration)) {
    // A catch-all or dynamic sibling can make the overall tree inconclusive.
    // Only accept direct, distinct page imports mounted at the requested paths.
    const matchedPaths = new Set();
    const matchedFiles = new Set();
    const allPagesMounted = pages.every((page) => {
      const candidates = requestedPageRouteCandidates(page);
      const matches = routes.filter((entry) => candidates.includes(entry.route));
      if (matches.length !== 1) return false;
      const entry = matches[0];
      if (entry.status !== "implemented" || entry.reason !== "imported-component" || !entry.elementPath
        || matchedPaths.has(entry.route) || matchedFiles.has(entry.elementPath)) return false;
      matchedPaths.add(entry.route);
      matchedFiles.add(entry.elementPath);
      return true;
    });
    if (allPagesMounted) return [];

    const renderedEvidence = options.renderedCompositionEvidence;
    const associatedPageNames = new Set((Array.isArray(renderedEvidence?.pageAssociations)
      ? renderedEvidence.pageAssociations
      : [])
      .map((association) => typeof association?.pageName === "string" ? association.pageName.trim().toLowerCase() : "")
      .filter(Boolean));
    const missingPages = pages.filter((page) => !associatedPageNames.has(page.toLowerCase()));
    const evidenceIsSufficient = renderedEvidence?.complete === true
      && renderedEvidence?.ownership?.status === "proven"
      && missingPages.length === 0;
    if (!evidenceIsSufficient) {
      const ambiguityFiles = (Array.isArray(renderedEvidence?.ambiguities) ? renderedEvidence.ambiguities : [])
        .map((ambiguity) => ambiguity?.filePath)
        .filter((filePath) => typeof filePath === "string" && filePath.trim());
      const affectedFiles = [...new Set([
        frontendEntrypoint,
        ...ambiguityFiles,
        ...(Array.isArray(renderedEvidence?.files) ? renderedEvidence.files : []),
      ].filter((filePath) => typeof filePath === "string" && filePath.trim()))].slice(0, 12);
      return [{
        code: "REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE",
        path: affectedFiles[0] || frontendEntrypoint || null,
        affectedFiles,
        pages: missingPages.length ? missingPages : pages,
        expectedRoutes: (missingPages.length ? missingPages : pages).flatMap(requestedPageRouteCandidates),
        routeCompleteness: "inconclusive",
        evidenceStatus: renderedEvidence?.complete === true ? "ownership-inconclusive" : "composition-inconclusive",
        ...(Array.isArray(renderedEvidence?.ambiguities) && renderedEvidence.ambiguities.length
          ? { ambiguities: renderedEvidence.ambiguities.slice(0, 8) } : {}),
        message: `The generated frontend could not prove that every requested page is represented in a complete rendered composition. Provide concrete route declarations or authoritative page composition evidence for: ${(missingPages.length ? missingPages : pages).join(", ")}.`,
      }];
    }
    return [];
  }

  if (!hasRouteDeclaration || hasAmbiguousRouteDeclaration) return [];
  const implementedRoutes = routes.filter((entry) => entry.status === "implemented");
  const distinctRoutes = [...new Set(implementedRoutes.map(({ route }) => route))];
  const matchedRoutes = new Set();
  const unmatchedPages = pages.filter((page) => {
    const candidates = requestedPageRouteCandidates(page);
    const matchedRoute = candidates.find((candidate) => distinctRoutes.includes(candidate) && !matchedRoutes.has(candidate));
    if (!matchedRoute) return true;
    matchedRoutes.add(matchedRoute);
    return false;
  });
  const unassignedRouteCount = distinctRoutes.length - matchedRoutes.size;
  const missingPages = unmatchedPages.slice(Math.min(unassignedRouteCount, unmatchedPages.length));
  if (!missingPages.length) return [];
  const routeImplementations = missingPages.flatMap((page) => {
    const candidates = requestedPageRouteCandidates(page);
    return routes
      .filter((entry) => candidates.includes(entry.route) && entry.status !== "implemented")
      .map((entry) => ({
        page,
        routePath: entry.route,
        declarationFile: entry.sourceFile,
        elementName: entry.elementName,
        reason: entry.reason,
      }));
  });
  const relevantRouteFiles = routeImplementations.map((entry) => entry.declarationFile);
  const affectedFiles = [...new Set(relevantRouteFiles.length
    ? relevantRouteFiles
    : routes.map(({ sourceFile }) => sourceFile))];
  const implementationSummary = routeImplementations.length
    ? ` Static route declarations for ${routeImplementations.map((entry) => `${entry.page} (${entry.routePath} in ${entry.declarationFile})`).join(", ")} do not have a concrete resolvable route element.`
    : "";
  return [{
    code: "REQUESTED_PAGE_DESTINATION_MISSING",
    path: affectedFiles[0] || null,
    affectedFiles,
    pages: missingPages,
    expectedRoutes: missingPages.flatMap(requestedPageRouteCandidates),
    ...(routeImplementations.length ? { routeImplementations } : {}),
    message: `The generated route tree has ${distinctRoutes.length} distinct implemented static destinations for ${pages.length} explicitly requested pages. Add concrete mounted destinations for the remaining requested page scope: ${missingPages.join(", ")}.${implementationSummary}`,
  }];
}

function duplicatePageCompositionIssues(files, pageCompositions, pageOwnership, reached) {
  if (!Array.isArray(pageCompositions) || !pageCompositions.length || !Array.isArray(pageOwnership) || !pageOwnership.length) return [];
  const plans = new Map();
  for (const pagePlan of pageCompositions) {
    const page = typeof pagePlan?.page === "string" ? pagePlan.page.trim() : "";
    const sections = Array.isArray(pagePlan?.sections) ? pagePlan.sections : [];
    if (!page || !sections.length) continue;
    const signature = JSON.stringify(sections.map((section) => ({
      id: section?.id || null,
      purpose: section?.purpose || null,
      layout: section?.layout || null,
      content: section?.content || null,
      treatment: section?.treatment || null,
    })));
    plans.set(page.toLowerCase(), { page, signature });
  }
  if (plans.size < 2) return [];

  const pageRenderers = [];
  for (const ownership of pageOwnership) {
    if (ownership?.role !== "page" || !Array.isArray(ownership.pages) || ownership.pages.length !== 1) continue;
    const path = typeof ownership.path === "string" ? ownership.path.trim().replace(/\\/g, "/") : "";
    const pageName = typeof ownership.pages[0] === "string" ? ownership.pages[0].trim() : "";
    if (!path || !pageName || !plans.has(pageName.toLowerCase()) || !reached.has(path)) continue;
    const file = (files || []).find((entry) => entry?.path === path);
    if (!file || !/^frontend\/.+\.(?:jsx?|tsx?)$/i.test(path) || typeof file.content !== "string") continue;
    pageRenderers.push({
      path,
      page: plans.get(pageName.toLowerCase()).page,
      plan: plans.get(pageName.toLowerCase()),
      content: file.content.trim(),
    });
  }

  const issues = [];
  for (let index = 0; index < pageRenderers.length; index += 1) {
    for (let next = index + 1; next < pageRenderers.length; next += 1) {
      const left = pageRenderers[index];
      const right = pageRenderers[next];
      if (left.path === right.path || left.plan.signature === right.plan.signature || left.content !== right.content) continue;
      issues.push({
        code: "DUPLICATE_PAGE_COMPOSITION",
        path: left.path,
        pages: [left.page, right.page],
        pageRendererFiles: [left.path, right.path],
        affectedFiles: [left.path, right.path],
        message: `Distinct Stage A page compositions for ${left.page} and ${right.page} resolve to identical page renderer source. Keep page-specific composition in the page-owned renderers, or declare an intentionally shared renderer in Stage A.`,
      });
    }
  }
  return issues;
}

function routeCompletenessEvidence(sourceFiles, frontendEntrypoint) {
  let hasRouteTag = false;
  let complete = true;
  const hasLexicalRouteTag = (sourceFiles || []).some((file) => typeof file?.content === "string" && /<Route\b/i.test(file.content));
  if (typeof frontendEntrypoint === "string" && frontendEntrypoint.trim()) {
    const composition = analyzeRenderedFrontendComposition(sourceFiles, frontendEntrypoint);
    hasRouteTag = composition.hasRouteDeclaration || hasLexicalRouteTag;
    const compositionRoutes = Array.isArray(composition.routes) ? composition.routes : [];
    return {
      hasRouteTag,
      complete: Boolean(composition.hasRouteDeclaration
        && !composition.ambiguous
        && compositionRoutes.length > 0
        && compositionRoutes.every((route) => route?.status === "implemented")),
    };
  }
  for (const file of sourceFiles || []) {
    if (!file || typeof file.content !== "string") continue;
    const routeTags = [...file.content.matchAll(/<Route\b[^>]*>/gi)].map((match) => match[0]);
    if (!routeTags.length) continue;
    hasRouteTag = true;
    const ast = parseFrontendComposition(file.content);
    if (!ast) {
      for (const tagText of routeTags) {
        const pathMatch = tagText.match(/\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']+)["']\s*\})/i);
        const rawPath = pathMatch?.[1] ?? pathMatch?.[2] ?? pathMatch?.[3] ?? null;
        const route = normalizeRoutePath(rawPath);
        if (!pathMatch || !rawPath || !route || route.split("/").includes("*")
          || /[*?()[\]\\+{}^$|]/.test(route)
          || /\{\s*\.\.\./.test(tagText)) {
          complete = false;
        }
      }
      continue;
    }
    let foundInAst = false;
    walkFrontendAst(ast, (node) => {
      if (node.type !== "JSXOpeningElement" || jsxIdentifierName(node.name) !== "Route") return;
      foundInAst = true;
      hasRouteTag = true;
      const pathAttribute = routeAttribute(node, "path");
      const rawPath = staticRouteAttributeValue(pathAttribute);
      const route = normalizeRoutePath(rawPath);
      if (!pathAttribute || !rawPath || !route || route.split("/").includes("*")
        || /[*?()[\]\\+{}^$|]/.test(route)
        || (node.attributes || []).some((attribute) => attribute.type === "JSXSpreadAttribute")) {
        complete = false;
      }
    });
    if (!foundInAst) complete = false;
  }
  return { hasRouteTag, complete: hasRouteTag && complete };
}

function findRouteCompletenessIssues(sourceFiles, frontendEntrypoint) {
  const routes = [];
  const destinations = [];
  const relativeAnchors = [];
  let hasRouteDeclaration = false;
  const routeEvidence = routeCompletenessEvidence(sourceFiles, frontendEntrypoint);
  for (const file of sourceFiles || []) {
    if (!file || typeof file.content !== "string") continue;
    for (const match of file.content.matchAll(/<Route\b[^>]*\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']+)["']\s*\})/gi)) {
      hasRouteDeclaration = true;
      const route = normalizeRoutePath(match[1] || match[2] || match[3]);
      if (route && !route.split("/").includes("*")) routes.push(route);
    }
    for (const match of file.content.matchAll(/<(a|Link|NavLink)\b[^>]*\b(href|to)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']+)["']\s*\})/gi)) {
      const value = (match[3] || match[4] || match[5] || "").trim();
      if (!value || value.startsWith("#") || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) continue;
      const destination = normalizeRoutePath(value);
      if (destination) destinations.push({ destination, sourceFile: file.path });
      else if (match[1].toLowerCase() === "a" && match[2].toLowerCase() === "href" && !value.startsWith("?")) {
        relativeAnchors.push({ value, sourceFile: file.path });
      }
    }
  }
  if (!hasRouteDeclaration) return [];
  const uniqueRoutes = [...new Set(routes)];
  if (routeEvidence.complete) {
    for (const anchor of relativeAnchors) {
      const destination = resolveStaticRelativeAnchorPath(anchor.value, uniqueRoutes);
      if (destination) destinations.push({ destination, sourceFile: anchor.sourceFile });
    }
  }
  const seen = new Set();
  return destinations
    .filter(({ destination }) => !uniqueRoutes.some((route) => routePatternMatches(route, destination)))
    .filter(({ destination, sourceFile }) => {
      const key = `${sourceFile}:${destination}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8)
    .map(({ destination, sourceFile }) => ({
      code: "MISSING_INTERNAL_ROUTE",
      routeCompleteness: routeEvidence.complete ? "complete" : "inconclusive",
      path: sourceFile,
      destination,
      message: `Internal navigation destination "${destination}" in ${sourceFile} has no matching declared React route.`,
    }));
}

function parseJsxAttributes(tagText) {
  const attributes = {};
  for (const match of tagText.matchAll(/\b([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\})/g)) {
    attributes[match[1]] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attributes;
}

function hasMeaningfulStyleFor(tagName, attributes, css, rawTag = "") {
  if (attributes.style !== undefined || /\bstyle\s*=/.test(rawTag)) return true;
  const selectors = [tagName, attributes.className, attributes.id]
    .filter(Boolean)
    .flatMap((value, index) => index === 0 ? [value] : value.split(/\s+/).filter(Boolean).map((name) => index === 1 ? `.${name}` : `#${name}`));
  const meaningfulDeclaration = /\b(?:padding|margin|border|background(?:-color)?|color|font(?:-[\w-]+)?|line-height|width|height|display|appearance|border-radius|box-shadow|outline)\s*:/i;
  return cssRuleBlocks(css).some((block) => meaningfulDeclaration.test(block.body)
    && selectors.some((selector) => selector === tagName
      ? new RegExp(`(?:^|[\\s>+~,.])${tagName}(?=$|[\\s.#:[>+~,.])`, "i").test(block.selector)
      : block.selector.split(",").some((candidate) => candidate.includes(selector))));
}

function formQualityIssues(source, css, sourcePath) {
  const issues = [];
  const emptySubmitIssues = [];
  const ast = parseFrontendComposition(source);
  if (ast) {
    const visit = (node) => {
      if (!node || typeof node !== "object" || emptySubmitIssues.length >= 8) return;
      if (node.type === "JSXElement") {
        const openingElement = node.openingElement;
        if (jsxIdentifierName(openingElement?.name) === "form") {
          const onSubmit = jsxAttributeByName(openingElement, "onSubmit")[0];
          const hasNativeAction = jsxAttributeByName(openingElement, "action").length > 0;
          if (onSubmit && !hasNativeAction && objectivelyEmptyEventHandler(onSubmit)) {
            emptySubmitIssues.push({
              code: "INTERACTION_FUNCTIONALITY_WARNING",
              path: sourcePath,
              message: "Form has an objectively empty onSubmit handler and no native action. Implement meaningful submission behavior, use a supported delegated handler, or remove the form.",
            });
          }
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (["loc", "start", "end"].includes(key)) continue;
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object" && typeof value.type === "string") visit(value);
      }
    };
    visit(ast);
  }
  issues.push(...emptySubmitIssues);
  for (const formMatch of source.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    const body = formMatch[2];
    const controls = [...body.matchAll(/<(input|textarea|select)\b([^>]*)\/?>/gi)]
      .map((match) => ({ tagName: match[1].toLowerCase(), attributes: parseJsxAttributes(match[2]), source: match[0] }))
      .filter(({ tagName, attributes }) => !(tagName === "input" && (attributes.type || "text").toLowerCase() === "hidden"));
    const pushWarning = (message) => issues.push({ code: "FORM_QUALITY_WARNING", path: sourcePath, message });

    if (!controls.length) {
      if (/<[A-Z][\w.]*/.test(body)) continue;
      pushWarning("Form has no identifiable native controls; its semantic structure could not be verified.");
      continue;
    }

    const labels = [...body.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label\s*>/gi)]
      .map((match) => ({ attributes: parseJsxAttributes(match[1]), content: match[2] }));
    for (const control of controls) {
      const id = control.attributes.id;
      const hasLabel = Boolean(control.attributes["aria-label"] || control.attributes["aria-labelledby"])
        || labels.some((label) => (id && label.attributes.htmlFor === id) || new RegExp(`<${control.tagName}\\b`, "i").test(label.content));
      if (!hasLabel) pushWarning(`Form ${control.tagName} has no identifiable label or accessible name.`);
      if (!hasMeaningfulStyleFor(control.tagName, control.attributes, css, control.source)) {
        pushWarning(`Form ${control.tagName} has no identifiable meaningful styling.`);
      }
    }

    const submitControl = /<(?:button|input)\b[^>]*\b(?:type\s*=\s*["']?submit\b|type\s*=\s*["']?image\b)/i.test(body)
      || /<button\b(?![^>]*\btype\s*=)[^>]*>/i.test(body);
    if (!submitControl && !/\bonSubmit\s*=|\baction\s*=/i.test(formMatch[1])) {
      pushWarning("Form has no identifiable submit mechanism.");
    }

    const submitButtons = [...body.matchAll(/<(button|input)\b([^>]*)>/gi)]
      .filter((match) => match[1].toLowerCase() === "button"
        ? !(parseJsxAttributes(match[2]).type || "submit").toLowerCase().includes("button")
        : /\btype\s*=\s*["']?(?:submit|image)\b/i.test(match[2]))
      .map((match) => ({ tagName: match[1].toLowerCase(), attributes: parseJsxAttributes(match[2]), source: match[0] }));
    for (const button of submitButtons) {
      if (!hasMeaningfulStyleFor(button.tagName, button.attributes, css, button.source)) {
        pushWarning("Form submit button has no identifiable meaningful styling.");
      }
    }
  }
  return issues;
}

function responsiveDesignWarningIssues(source, css, devices, existingIssues = []) {
  const selected = normalizeResponsiveDevices(devices);
  if (!selected.some((device) => device !== "Desktop")) return [];
  const smallestViewport = Math.min(...selected.map((device) => RESPONSIVE_VIEWPORTS[device]));
  const blocks = cssRuleBlocks(css);
  const warnings = [];
  const majorSelector = /(?:^|[\s.#>])(?:body|main|section|header|footer|\.?(?:page|app|layout|container|wrapper|hero))(?:$|[\s.#:[>+~])/i;
  const existingSelectors = new Set(existingIssues.map((issue) => issue.selector).filter(Boolean));
  const addWarning = (selector, message) => {
    if (existingSelectors.has(selector) || warnings.some((issue) => issue.selector === selector && issue.message === message)) return;
    warnings.push({ code: "RESPONSIVE_LAYOUT_WARNING", selector: selector.slice(0, 160), message });
  };

  for (const block of blocks) {
    if (!majorSelector.test(block.selector) || /@media/i.test(block.selector)) continue;
    const minWidth = block.body.match(/\bmin-width\s*:\s*(\d+(?:\.\d+)?)px/i);
    if (minWidth && Number(minWidth[1]) > smallestViewport && !/max-width\s*:\s*100%/i.test(block.body)) {
      addWarning(block.selector, `${block.selector.slice(0, 120)} sets min-width to ${minWidth[1]}px without an evident fluid constraint for the selected narrow viewport.`);
    }
    const fixedPosition = /\bposition\s*:\s*(?:fixed|absolute)\b/i.test(block.body)
      && /\b(?:width|left|right)\s*:\s*\d+(?:\.\d+)?px/i.test(block.body);
    if (fixedPosition && !/max-width\s*:\s*100%/i.test(block.body)) {
      addWarning(block.selector, `${block.selector.slice(0, 120)} combines fixed positioning with pixel sizing and may escape a narrow viewport.`);
    }
  }

  const gridSelectorTokens = (selector) => selector.match(/[.#][A-Za-z_][\w-]*/g) || [];
  const gridBlocks = blocks.filter((block) => /display\s*:\s*(?:inline-)?grid\b/i.test(block.body)
    && /grid-template-columns\s*:\s*repeat\(\s*\d+\s*,/i.test(block.body)
    && !/auto-fit|auto-fill|minmax\(/i.test(block.body)
    && !/@media/i.test(block.selector)
    && gridSelectorTokens(block.selector).length);
  const mediaBlocks = mediaRuleBlocks(css);
  const mediaRuleTargetsGrid = (mediaBlock, gridBlock) => {
    if (!/grid-template-columns|display\s*:/i.test(mediaBlock.body)) return false;
    const gridTokens = gridSelectorTokens(gridBlock.selector);
    if (!gridTokens.length) return false;
    const mediaTokens = gridSelectorTokens(mediaBlock.selector);
    return gridTokens.some((token) => mediaTokens.includes(token));
  };
  for (const gridBlock of gridBlocks) {
    const adapted = mediaBlocks.some((mediaBlock) => mediaRuleTargetsGrid(mediaBlock, gridBlock));
    if (!adapted) {
      warnings.push({ code: "RESPONSIVE_LAYOUT_WARNING", selector: gridBlock.selector.slice(0, 160), message: `A fixed-column grid has no identifiable narrow-viewport adaptation for the selected ${selected.join(", ")} targets.` });
    }
  }

  return warnings;
}

function isNeutralHardcodedValue(property, value) {
  const normalized = value.trim().toLowerCase().replace(/\s*!important\s*$/, "");
  if (["white", "black", "transparent", "inherit", "currentcolor", "none", "auto"].includes(normalized)) return true;
  if (["padding", "margin", "gap", "font-size", "line-height"].includes(property) && /^0(?:[a-z%]+)?$/.test(normalized)) return true;
  if (!/^(?:color|background(?:-color)?)$/.test(property)) return false;
  const hex = normalized.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    const value = hex[1];
    const channels = value.length <= 4 ? [value[0], value[1], value[2]].map((part) => parseInt(part + part, 16)) : [value.slice(0, 2), value.slice(2, 4), value.slice(4, 6)].map((part) => parseInt(part, 16));
    return channels[0] === channels[1] && channels[1] === channels[2];
  }
  const rgb = normalized.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,[^)]*)?\)$/i);
  return Boolean(rgb && rgb[1] === rgb[2] && rgb[2] === rgb[3]);
}

function visualConsistencyIssues(css) {
  const warnings = [];
  const trackedProperties = ["font-family", "font-size", "line-height", "padding", "margin", "gap"];
  const bySelector = new Map();
  for (const block of cssRuleBlocks(css)) {
    if (!block.selector || /@media/i.test(block.selector)) continue;
    const declarations = [...block.body.matchAll(/\b(font-family|font-size|line-height|padding|margin|gap)\s*:\s*([^;]+)/gi)];
    if (!declarations.length) continue;
    const values = bySelector.get(block.selector) || new Map();
    for (const [, property, value] of declarations) {
      if (!trackedProperties.includes(property.toLowerCase())) continue;
      const normalizedValue = value.trim().replace(/\s*!important\s*$/i, "");
      const propertyValues = values.get(property.toLowerCase()) || new Set();
      propertyValues.add(normalizedValue);
      values.set(property.toLowerCase(), propertyValues);
    }
    bySelector.set(block.selector, values);
  }
  for (const [selector, values] of bySelector) {
    for (const [property, propertyValues] of values) {
      if (propertyValues.size > 1) {
        warnings.push({
          code: "VISUAL_CONSISTENCY_WARNING",
          selector: selector.slice(0, 160),
          message: `${selector.slice(0, 120)} assigns conflicting ${property} values; keep repeated component styling consistent or scope the variation explicitly.`,
        });
      }
    }
  }
  const hasTokens = /--[\w-]+\s*:/i.test(css);
  if (hasTokens) {
    const tokenizedProperties = new Set();
    const hardcodedProperties = new Set();
    for (const block of cssRuleBlocks(css)) {
      for (const match of block.body.matchAll(/\b(font-family|font-size|line-height|padding|margin|gap|color|background(?:-color)?)\s*:\s*([^;]+)/gi)) {
        const property = match[1].toLowerCase();
        if (/\bvar\(\s*--/.test(match[2])) tokenizedProperties.add(property);
        else if (!isNeutralHardcodedValue(property, match[2])) hardcodedProperties.add(property);
      }
    }
    const mixed = [...tokenizedProperties].filter((property) => hardcodedProperties.has(property));
    if (mixed.length) {
      warnings.push({ code: "VISUAL_CONSISTENCY_WARNING", message: `Declared design tokens are mixed with hardcoded ${mixed.join(", ")} values.` });
    }
  }
  return warnings;
}

function designTokenUsageCategory(property) {
  const normalized = String(property || "").trim().toLowerCase();
  if (/^(?:font(?:-.+)?|line-height|letter-spacing)$/.test(normalized)) return "typography";
  if (/^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?-color|outline-color|text-decoration-color|caret-color|fill|stroke)$/.test(normalized)) return "color";
  if (/^(?:(?:margin|padding)(?:-.+)?|gap|row-gap|column-gap|width|min-width|max-width)$/.test(normalized)) return "spacing";
  return null;
}

function isGlobalDesignTokenSelector(selector) {
  return /^(?::root|html(?::root)?|body)$/i.test(String(selector || "").trim());
}

function conflictingGlobalDesignTokenIssues(stylesheets, byPath, sharedDesignSystem) {
  const colors = sharedDesignSystem?.colors;
  const authoritative = sharedDesignSystem
    && typeof sharedDesignSystem === "object"
    && !Array.isArray(sharedDesignSystem)
    && colors
    && typeof colors === "object"
    && !Array.isArray(colors)
    && ["primary", "secondary", "background", "surface"].every((key) => typeof colors[key] === "string" && colors[key].trim())
    && ["typography", "spacing", "layout"].every((key) => typeof sharedDesignSystem[key] === "string" && sharedDesignSystem[key].trim());
  if (!authoritative) return [];
  const definitions = new Map();
  const globalPropertyDefinitions = new Map();
  const usages = new Map();

  for (const filePath of (Array.isArray(stylesheets) ? stylesheets : []).slice(0, 40)) {
    const source = byPath.get(filePath);
    if (typeof source !== "string" || !source.trim()) continue;
    let root;
    try {
      root = postcss.parse(source, { from: filePath });
    } catch {
      continue;
    }

    root.walkRules((rule) => {
      if (rule.parent?.type !== "root" || !(rule.selectors || []).some(isGlobalDesignTokenSelector)) return;
      for (const node of rule.nodes || []) {
        if (node.type !== "decl") continue;
        const property = String(node.prop || "").toLowerCase();
        const propertyCategory = designTokenUsageCategory(property);
        if (propertyCategory) {
          const normalizedValue = String(node.value || "").trim().replace(/\s+/g, " ").toLowerCase();
          if (normalizedValue) {
            const byFile = globalPropertyDefinitions.get(property) || new Map();
            const fileValues = byFile.get(filePath) || new Set();
            fileValues.add(normalizedValue);
            byFile.set(filePath, fileValues);
            globalPropertyDefinitions.set(property, byFile);
          }
        }
        if (!/^--[A-Za-z0-9_-]{1,80}$/.test(node.prop || "")) continue;
        const token = node.prop.toLowerCase();
        const normalizedValue = String(node.value || "").trim().replace(/\s+/g, " ").toLowerCase();
        if (!normalizedValue) continue;
        const byFile = definitions.get(token) || new Map();
        const fileValues = byFile.get(filePath) || new Set();
        fileValues.add(normalizedValue);
        byFile.set(filePath, fileValues);
        definitions.set(token, byFile);
      }
    });

    root.walkDecls((declaration) => {
      const category = designTokenUsageCategory(declaration.prop);
      if (!category || typeof declaration.value !== "string") return;
      for (const match of declaration.value.matchAll(/var\(\s*(--[A-Za-z0-9_-]{1,80})(?=\s*[,)]|\s*$)/gi)) {
        const token = match[1].toLowerCase();
        const categories = usages.get(token) || new Set();
        categories.add(category);
        usages.set(token, categories);
      }
    });
  }

  const issues = [];
  for (const [token, byFile] of definitions) {
    if (byFile.size < 2 || !usages.has(token)) continue;
    const values = new Set([...byFile.values()].flatMap((fileValues) => [...fileValues]));
    if (values.size < 2) continue;
    const affectedFiles = [...byFile.keys()].slice(0, 8);
    issues.push({
      code: "CONFLICTING_GLOBAL_DESIGN_TOKEN",
      path: affectedFiles[0],
      affectedFiles,
      token,
      tokenCategories: [...usages.get(token)].sort().slice(0, 3),
      message: `The global design token "${token}" has conflicting definitions across reachable stylesheets despite the accepted shared Stage A design system. Keep one global definition and use scoped custom properties for intentional page-specific variation.`,
    });
    if (issues.length >= 8) break;
  }
  if (issues.length < 8) {
    for (const [property, byFile] of globalPropertyDefinitions) {
      const values = new Set([...byFile.values()].flatMap((fileValues) => [...fileValues]));
      if (values.size < 2) continue;
      const affectedFiles = [...byFile.keys()].slice(0, 8);
      issues.push({
        code: "CONFLICTING_GLOBAL_DESIGN_TOKEN",
        path: affectedFiles[0],
        affectedFiles,
        token: property,
        tokenCategories: [designTokenUsageCategory(property)],
        message: `The global design property "${property}" has conflicting declarations across reachable stylesheets despite the accepted shared Stage A design system. Keep one global definition and use scoped declarations for intentional page-specific variation.`,
      });
      if (issues.length >= 8) break;
    }
  }
  return issues;
}

const BUTTON_ACTIVATION_HANDLERS = new Set([
  "onClick", "onClickCapture", "onDoubleClick",
  "onKeyDown", "onKeyUp",
  "onMouseDown", "onMouseUp",
  "onPointerDown", "onPointerUp",
  "onTouchEnd", "onTouchStart",
]);

function jsxAttributeByName(openingElement, name) {
  return (openingElement?.attributes || []).filter((attribute) => attribute.type === "JSXAttribute"
    && attribute.name?.name === name);
}

function staticJsxAttributeString(attribute) {
  if (!attribute) return { known: true, value: null };
  if (attribute.value?.type === "StringLiteral") return { known: true, value: attribute.value.value };
  const expression = attribute.value?.type === "JSXExpressionContainer" ? attribute.value.expression : null;
  if (expression?.type === "StringLiteral") return { known: true, value: expression.value };
  return { known: false, value: null };
}

function sideEffectFreeHandlerResult(expression) {
  let current = expression;
  while (["ParenthesizedExpression", "TSAsExpression", "TSTypeAssertion"].includes(current?.type)) {
    current = current.expression;
  }
  if (["NullLiteral", "BooleanLiteral", "NumericLiteral", "StringLiteral"].includes(current?.type)) return true;
  return current?.type === "UnaryExpression"
    && current.operator === "void"
    && ["NullLiteral", "BooleanLiteral", "NumericLiteral", "StringLiteral"].includes(current.argument?.type);
}

function objectivelyEmptyEventHandler(attribute) {
  if (!attribute || attribute.value === null) return true;
  if (attribute.value.type === "StringLiteral") return attribute.value.value.trim() === "";
  if (attribute.value.type !== "JSXExpressionContainer") return false;
  const expression = attribute.value.expression;
  if (!expression || expression.type === "JSXEmptyExpression") return true;
  if (sideEffectFreeHandlerResult(expression)) return true;
  if (!["ArrowFunctionExpression", "FunctionExpression"].includes(expression.type)) return false;
  if (expression.body?.type !== "BlockStatement") return sideEffectFreeHandlerResult(expression.body);
  const statements = expression.body.body || [];
  if (!statements.length) return true;
  return statements.length === 1
    && statements[0].type === "ReturnStatement"
    && (!statements[0].argument || sideEffectFreeHandlerResult(statements[0].argument));
}

function explicitlyDisabledControl(openingElement) {
  const disabled = jsxAttributeByName(openingElement, "disabled")[0];
  if (disabled) {
    if (disabled.value === null || disabled.value.type === "StringLiteral") return true;
    const expression = disabled.value.type === "JSXExpressionContainer" ? disabled.value.expression : null;
    if (expression?.type === "BooleanLiteral") return expression.value;
    return true;
  }
  const ariaDisabled = jsxAttributeByName(openingElement, "aria-disabled")[0];
  if (!ariaDisabled) return false;
  if (ariaDisabled.value?.type === "StringLiteral") return ariaDisabled.value.value.toLowerCase() === "true";
  const expression = ariaDisabled.value?.type === "JSXExpressionContainer" ? ariaDisabled.value.expression : null;
  return expression?.type === "BooleanLiteral" && expression.value;
}

function meaningfulActivationHandler(openingElement, excludedAttribute = null) {
  return (openingElement?.attributes || []).some((attribute) => attribute !== excludedAttribute
    && attribute.type === "JSXAttribute"
    && BUTTON_ACTIVATION_HANDLERS.has(attribute.name?.name)
    && !objectivelyEmptyEventHandler(attribute));
}

function emptyButtonInteractionIssues(source, sourcePath) {
  const ast = parseFrontendComposition(source);
  if (!ast) return [];
  const issues = [];

  const visit = (node, jsxAncestors = []) => {
    if (!node || typeof node !== "object" || issues.length >= 8) return;
    if (node.type === "JSXElement") {
      const openingElement = node.openingElement;
      const name = jsxIdentifierName(openingElement?.name);
      if (name === "button" && !explicitlyDisabledControl(openingElement)) {
        const typeAttribute = jsxAttributeByName(openingElement, "type")[0];
        const buttonType = staticJsxAttributeString(typeAttribute);
        const insideForm = jsxAncestors.some((ancestor) => jsxIdentifierName(ancestor?.name) === "form");
        const linkedForm = jsxAttributeByName(openingElement, "form").length > 0;
        const hasNativeFormAction = linkedForm
          || (insideForm && (!typeAttribute || (buttonType.known && ["submit", "reset"].includes(buttonType.value?.toLowerCase()))));
        const eligibleButton = buttonType.known
          && !hasNativeFormAction
          && (!typeAttribute || buttonType.value?.toLowerCase() === "button");
        const delegatedClick = jsxAncestors.some((ancestor) => jsxAttributeByName(ancestor, "onClick")
          .some((attribute) => !objectivelyEmptyEventHandler(attribute)));
        if (eligibleButton && !delegatedClick) {
          const clickAttributes = jsxAttributeByName(openingElement, "onClick");
          const emptyClick = clickAttributes.find((attribute) => objectivelyEmptyEventHandler(attribute));
          if (emptyClick && !meaningfulActivationHandler(openingElement, emptyClick)) {
            issues.push({
              code: "INTERACTION_FUNCTIONALITY_WARNING",
              path: sourcePath,
              message: "Enabled button has an objectively empty inline onClick handler and no other identifiable activation behavior. Implement the action, use native form behavior, disable the control explicitly, or remove it.",
            });
          }
        }
      }
      const nextAncestors = [...jsxAncestors, openingElement];
      (node.children || []).forEach((child) => visit(child, nextAncestors));
      return;
    }
    if (node.type === "JSXFragment") {
      (node.children || []).forEach((child) => visit(child, jsxAncestors));
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach((child) => visit(child, jsxAncestors));
      else if (value && typeof value === "object" && typeof value.type === "string") visit(value, jsxAncestors);
    }
  };

  visit(ast);
  return issues;
}

function componentIntegrationWarningIssues(sourceFiles, css) {
  const issues = [];
  const cssBlocks = cssRuleBlocks(css);

  for (const file of sourceFiles) {
    const source = file.content || "";
    const pushInteractionWarning = (code, message) => {
      if (issues.filter((issue) => issue.code === code).length >= 8) return;
      issues.push({ code, path: file.path, message });
    };
    const imageTags = [...source.matchAll(/<img\b[^>]*>/gi)].map((match) => match[0]);
    const missingAltCount = imageTags.filter((tag) => !/\balt\s*=/i.test(tag) && !/\{\s*\.\.\./.test(tag)).length;
    if (missingAltCount) {
      issues.push({
        code: "IMAGE_IMPLEMENTATION_WARNING",
        path: file.path,
        message: `${missingAltCount} generated image element${missingAltCount === 1 ? " is" : "s are"} missing an explicit alt attribute. Use contextual alt text, or alt="" only when the image is genuinely decorative.`,
      });
    }

    const navTags = [...source.matchAll(/<nav\b[^>]*>/gi)].map((match) => match[0]);
    const navClassValues = navTags.map((tag) => tag.match(/\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["']([^"']*)["']\s*\})/i))
      .filter(Boolean)
      .map((match) => match[1] || match[2] || match[3] || "");
    if (navClassValues.some((value) => /desktop/i.test(value)) && navClassValues.some((value) => /mobile/i.test(value))) {
      issues.push({
        code: "NAVIGATION_COMPOSITION_WARNING",
        path: file.path,
        message: "Separate desktop and mobile navigation trees are rendered in the same component. Prefer one accessible navigation structure with a responsive toggle or layout state.",
      });
    }

    const hasNavigationList = /<nav\b[\s\S]{0,2400}<ul\b/i.test(source);
    const hasInlineNavigationListReset = /<ul\b[^>]*\bstyle\s*=\s*\{[^}]*\blistStyle(?:Type)?\s*:/i.test(source);
    const navigationClasses = navClassValues.flatMap((value) => value.split(/\s+/).filter(Boolean));
    const hasAuthoredNavigationListReset = cssBlocks.some((block) => {
      if (!/list-style(?:-type)?\s*:\s*none/i.test(block.body)) return false;
      if (/^(?:ul|ol)(?:\b|[.#:\[])/i.test(block.selector) || /\bnav\b[^,{]*\b(?:ul|ol)\b/i.test(block.selector)) return true;
      return navigationClasses.some((className) => {
        const escaped = className.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
        return new RegExp(`\\.${escaped}(?:\\b|[.#:\\[])[^,{]*\\b(?:ul|ol)\\b`, "i").test(block.selector);
      });
    });
    if (hasNavigationList && !hasAuthoredNavigationListReset && !hasInlineNavigationListReset) {
      issues.push({
        code: "NAVIGATION_COMPOSITION_WARNING",
        path: file.path,
        message: "Navigation uses a list without an identifiable list-style reset, so browser-default bullets may remain visible.",
      });
    }

    for (const navMatch of source.matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav\s*>/gi)) {
      for (const linkMatch of navMatch[1].matchAll(/<(a|Link|NavLink)\b([^>]*)>/gi)) {
        const tag = linkMatch[0];
        const attributes = parseJsxAttributes(linkMatch[2]);
        const hasDestinationAttribute = /\b(?:href|to)\s*=/i.test(tag);
        const hasAction = /\bonClick\s*=|\brole\s*=\s*["']button["']/i.test(tag);
        const literalDestination = attributes.href ?? attributes.to;
        const emptyDestination = literalDestination !== undefined
          && (!literalDestination.trim() || literalDestination.trim() === "#");
        if (hasDestinationAttribute && emptyDestination && !hasAction) {
          pushInteractionWarning("INTERACTION_FUNCTIONALITY_WARNING", "Navigation control has no identifiable destination or action. Provide a real href/to value or an explicit interaction handler.");
        }
      }
    }

    for (const buttonMatch of source.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button\s*>|<button\b([^>]*)\/>/gi)) {
      const tagAttributes = buttonMatch[1] || buttonMatch[3] || "";
      const attributes = parseJsxAttributes(tagAttributes);
      const buttonIndex = buttonMatch.index || 0;
      const formStart = source.lastIndexOf("<form", buttonIndex);
      const formEnd = source.lastIndexOf("</form", buttonIndex);
      const insideForm = formStart > formEnd;
      const type = (attributes.type || "").toLowerCase();
      const hasAction = /\bonClick\s*=|\bform\s*=|\baria-controls\s*=|\baria-expanded\s*=/i.test(tagAttributes)
        || ["submit", "reset"].includes(type)
        || insideForm
        || /\bdisabled(?:\s*=|\s|\/?>)/i.test(tagAttributes);
      if (!hasAction) {
        pushInteractionWarning("INTERACTION_FUNCTIONALITY_WARNING", "Button has no identifiable action. Add an interaction handler, form action, or an explicitly disabled state, or remove the decorative control.");
      }

      const body = buttonMatch[2] || "";
      const hasAccessibleName = /\b(?:aria-label|aria-labelledby|title)\s*=/i.test(tagAttributes)
        || /\S/.test(body);
      if (!hasAccessibleName && !/\{[\s\S]*\}/.test(body)) {
        pushInteractionWarning("ACCESSIBLE_CONTROL_WARNING", "Button has no identifiable accessible name. Add visible text, aria-label, aria-labelledby, or a title.");
      }
    }

    for (const issue of emptyButtonInteractionIssues(source, file.path)) {
      pushInteractionWarning(issue.code, issue.message);
    }

    if (!hasCssInJsStyling(source) && !/\bstyle\s*=/.test(source)) {
      const structuralClasses = [...new Set(classNames(source)
        .filter((name) => /(?:^|[-_])(?:nav|hero|gallery|portfolio|card|button|btn|footer|header|form)(?:$|[-_])/i.test(name))
        .filter((name) => !cssHasClassRule(css, name)))].slice(0, 8);
      if (structuralClasses.length) {
        issues.push({
          code: "COMPONENT_STYLE_COVERAGE_WARNING",
          path: file.path,
          affectedClasses: structuralClasses,
          message: `Structural component classes have no matching reachable authored CSS rules: ${structuralClasses.join(", ")}. Align JSX class names with the generated stylesheet.`,
        });
      }
    }
  }

  return issues;
}

function motionAccessibilityIssues(css, stylesheetPath = null) {
  const hasSubstantialMotion = /\banimation(?:-name)?\s*:/i.test(css)
    || /\btransition\s*:[^;]*(?:0\.[4-9]\d*s|[1-9](?:\.\d+)?s|[4-9]\d{2,}ms|[1-9]\d{3,}ms)/i.test(css);
  if (!hasSubstantialMotion || /@media[^{}]*prefers-reduced-motion\s*:\s*reduce/i.test(css)) return [];
  return [{
    code: "MOTION_ACCESSIBILITY_WARNING",
    path: stylesheetPath,
    message: "The generated stylesheet contains substantial animation or transition without an identifiable prefers-reduced-motion: reduce fallback. Disable or reduce nonessential motion for users who request reduced motion.",
  }];
}

function externalImageAttributionIssues(sourceFiles, assetManifest = []) {
  const issues = [];
  const sourceEntries = sourceFiles.map((file) => ({ path: file.path, source: file.content || "" }));
  for (const asset of Array.isArray(assetManifest) ? assetManifest : []) {
    if (asset?.source !== "unsplash" || typeof asset.trustedReference !== "string" || !asset.trustedReference.trim()) continue;
    const matchingFiles = sourceEntries.filter(({ source }) => source.includes(asset.trustedReference));
    if (!matchingFiles.length) continue;
    const photographer = typeof asset.photographerName === "string" ? asset.photographerName.trim() : "";
    const attributionText = typeof asset.attributionText === "string" ? asset.attributionText.trim() : "";
    const attributionUrl = typeof asset.attributionUrl === "string" ? asset.attributionUrl.trim() : "";
    const sourcePageUrl = typeof asset.sourcePageUrl === "string" ? asset.sourcePageUrl.trim() : "";
    const hasAttribution = matchingFiles.some(({ source }) => {
      const hasPhotographer = Boolean((photographer && source.includes(photographer)) || (attributionText && source.includes(attributionText)));
      const hasApprovedLink = Boolean((attributionUrl && source.includes(attributionUrl)) || (sourcePageUrl && source.includes(sourcePageUrl)));
      const hasDynamicAttributionContract = /(?:photographerName|photographerProfileUrl|attributionUrl|sourcePageUrl|Photo by|Unsplash)/i.test(source)
        && /<(?:a|figcaption)\b|\battribution\b|\bphoto-?credit\b/i.test(source);
      return (hasPhotographer && hasApprovedLink) || hasDynamicAttributionContract;
    });
    if (!hasAttribution) {
      issues.push({
        code: "EXTERNAL_IMAGE_ATTRIBUTION_WARNING",
        path: matchingFiles[0].path,
        assetId: typeof asset.assetId === "string" ? asset.assetId.slice(0, 160) : null,
        message: "An externally sourced image is rendered without an identifiable photographer credit and source link near the image. Add a readable linked attribution using the supplied metadata.",
      });
    }
  }
  return issues;
}

function validateFrontendQuality(files, options = {}) {
  const { byPath, reached, unresolved, caseMismatches } = findReachableFrontendFiles(files);
  const sourceFiles = [...reached].filter((filePath) => /\.(?:jsx?|tsx?)$/i.test(filePath));
  const source = sourceFiles.map((filePath) => byPath.get(filePath) || "").join("\n");
  const stylesheets = [...reached].filter((filePath) => filePath.endsWith(".css"));
  const css = stylesheets.map((filePath) => byPath.get(filePath) || "").join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const navigationComponentPath = sourceFiles.find((filePath) => /<nav\b|\bNavLink\b/i.test(byPath.get(filePath) || "")) || null;
  const navigationStylesheetPath = stylesheets.find((filePath) => /(?:^|[.#\s])[^{}]*nav[^{}]*\{/i.test(byPath.get(filePath) || "")) || null;
  const navigationSelector = navigationStylesheetPath
    ? cssRuleBlocks(byPath.get(navigationStylesheetPath) || "").find((block) => /nav/i.test(block.selector))?.selector?.slice(0, 160) || null
    : null;
  const issues = [];
  issues.push(...sharedShellOwnershipIssues(files, reached, {
    sharedNavigationRequired: typeof options.sharedShell?.navigation === "string"
      && options.sharedShell.navigation.trim().length > 0,
  }));
  const hasCssDeclarations = /\{[^{}]*[a-z-]+\s*:\s*[^{};]+;?[^{}]*\}/i.test(css);
  const hasCssInJs = hasCssInJsStyling(source);

  unresolved.slice(0, 5).forEach(({ importer, specifier, failure, candidates, expectedPath }) => {
    issues.push({ code: "UNRESOLVED_LOCAL_IMPORT", path: importer, specifier, failure, candidates, expectedPath, message: `The frontend import "${specifier}" from ${importer} does not match a generated local file. Expected candidates: ${candidates.join(", ")}.` });
  });
  caseMismatches.slice(0, 5).forEach(({ importer, specifier, actualPath }) => {
    issues.push({ code: "IMPORT_CASE_MISMATCH", path: importer, specifier, actualPath, message: `The import "${specifier}" from ${importer} differs in letter case from generated file ${actualPath}; imports must match for Linux/Vercel builds.` });
  });
  issues.push(...unresolvedJsxComponentIssues(sourceFiles, byPath));

  if (/@import\s+["']tailwindcss["']|@tailwind\s+(?:base|components|utilities)/i.test(css)) {
    issues.push({ code: "UNSUPPORTED_TAILWIND_PIPELINE", message: "The isolated preview does not compile Tailwind directives. Replace utility-only styling with authored CSS that is imported by the frontend entry point." });
  }

  const hasNavigation = /<nav\b/i.test(source);
  const hasInlineOrEmbeddedStyle = /<style\b|\bstyle\s*=|\bstyle\s*=\s*\{/i.test(source);
  if (hasNavigation && !hasCssDeclarations && !hasInlineOrEmbeddedStyle && !hasCssInJs) {
    issues.push({ code: "UNSTYLED_NAVIGATION", path: navigationComponentPath, message: "The generated navigation has no reachable stylesheet or inline styles. Add and import real CSS for navigation, links, and responsive layout." });
  }

  const classBasedFiles = sourceFiles.filter((filePath) => classNames(byPath.get(filePath) || "").length > 0);
  if (classBasedFiles.length && !hasCssDeclarations && !hasInlineOrEmbeddedStyle && !hasCssInJs && !hasNavigation) {
    issues.push({
      code: "UNSTYLED_CLASS_BASED_LAYOUT",
      path: classBasedFiles[0],
      affectedFiles: classBasedFiles.slice(0, 8),
      message: `Class-based frontend layout in ${classBasedFiles[0]} has no reachable authored CSS, inline styling, or recognizable CSS-in-JS styling. Declare and import a stylesheet, or use a valid supported styling approach.`,
    });
  }

  const utilities = [...new Set(classNames(source).filter((name) => UTILITY_CLASS.test(name) && !cssHasClassRule(css, name)))].slice(0, 8);
  if (utilities.length) {
    issues.push({ code: "UNCOMPILED_UTILITY_CLASSES", message: `These utility classes have no matching generated CSS rules and are not compiled in preview: ${utilities.join(", ")}. Add authored CSS rules or remove the unsupported utility classes.` });
  }

  issues.push(...responsiveQualityIssues(source, css, options.devices, {
    moduleSources: sourceFiles.map((path) => byPath.get(path) || ""),
    navigationComponentPath,
    navigationStylesheetPath,
    navigationSelector,
    sharedNavigationRequired: typeof options.sharedShell?.navigation === "string"
      && options.sharedShell.navigation.trim().length > 0,
  }));
  const responsiveIssues = issues.filter((issue) => issue.code.startsWith("RESPONSIVE_"));
  issues.push(...responsiveDesignWarningIssues(source, css, options.devices, responsiveIssues));
  const motionStylesheetPath = stylesheets.find((filePath) => {
    const stylesheet = byPath.get(filePath) || "";
    return /\banimation(?:-name)?\s*:/i.test(stylesheet)
      || /\btransition\s*:[^;]*(?:0\.[4-9]\d*s|[1-9](?:\.\d+)?s|[4-9]\d{2,}ms|[1-9]\d{3,}ms)/i.test(stylesheet);
  }) || null;
  issues.push(...motionAccessibilityIssues(css, motionStylesheetPath));
  issues.push(...visualConsistencyIssues(css));
  issues.push(...conflictingGlobalDesignTokenIssues(stylesheets, byPath, options.sharedDesignSystem));

  const routeCompletenessAnalyzer = typeof options.routeCompletenessAnalyzer === "function"
    ? options.routeCompletenessAnalyzer
    : findRouteCompletenessIssues;
  try {
    issues.push(...routeCompletenessAnalyzer(sourceFiles.map((filePath) => ({
      path: filePath,
      content: byPath.get(filePath) || "",
    })), options.frontendEntrypoint));
  } catch {
    if (options.requireRequestedPageEvidence === true) {
      issues.push({
        code: "ROUTE_COMPLETENESS_ANALYSIS_INCONCLUSIVE",
        status: "inconclusive",
        affectedFiles: sourceFiles.slice(0, 8),
        message: "Required route completeness analysis failed; the generated project cannot be accepted without reliable route evidence.",
      });
    }
  }
  issues.push(...findRequestedPageCompletionIssues((files || []).filter((file) => file
    && typeof file.path === "string"
    && typeof file.content === "string"
    && /^frontend\/.+\.(?:jsx?|tsx?)$/i.test(file.path)), options.requestedPages, options.frontendEntrypoint, {
    requirePageEvidence: options.requireRequestedPageEvidence === true,
    renderedCompositionEvidence: options.renderedCompositionEvidence,
  }));
  issues.push(...duplicatePageCompositionIssues(files, options.pageCompositions, options.pageOwnership, reached));
  sourceFiles.forEach((filePath) => {
    issues.push(...formQualityIssues(byPath.get(filePath) || "", css, filePath));
  });
  issues.push(...componentIntegrationWarningIssues(sourceFiles.map((filePath) => ({
    path: filePath,
    content: byPath.get(filePath) || "",
  })), css));
  issues.push(...externalImageAttributionIssues(sourceFiles.map((filePath) => ({
    path: filePath,
    content: byPath.get(filePath) || "",
  })), options.assetManifest));

  return issues;
}

module.exports = { validateFrontendQuality, collectFrontendRenderedCompositionEvidence, collectFrontendRequestFacts, findReachableFrontendFiles, resolveImportPath, importedSpecifiers, responsiveQualityIssues, findRouteCompletenessIssues, findRequestedPageCompletionIssues, responsiveDesignWarningIssues, visualConsistencyIssues, componentIntegrationWarningIssues, externalImageAttributionIssues, sharedShellOwnershipIssues };
