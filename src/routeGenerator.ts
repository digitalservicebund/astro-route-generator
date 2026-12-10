import type { AstroIntegration } from "astro";
import fs, { type Dirent } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createModuleLoader,
  generateInNestedDevServer,
  getNestedDevServerHandle,
  onServerReady,
} from "./routeGeneration/devServer";
import {
  type DynamicPage,
  isDynamicRoutePath,
  type ModuleLoader,
  FRONTMATTER_EXPORT,
  resolveDynamicRoutes,
} from "./routeGeneration/dynamicRoutes";
import {
  extractMeta,
  hasAstroExport,
} from "./routeGeneration/extractRouteMeta";

type Options = {
  pagesDir: string;
  output?: string;
  downloadsDir?: string;
  downloadsOutput?: string;
};

export type RouteMeta = {
  title: string;
  sitemap: boolean;
  isStagingOnly: boolean;
  navOrder?: number;
  navLabel?: string;
  navEyebrow?: string;
};

export type Route = RouteMeta & {
  path: string;
  key: string;
  parentKey: string | null;
};

export type DownloadRoute = {
  path: string;
};

type DownloadEntry = {
  key: string;
  path: string;
};

const SUPPORTED_EXTENSIONS = ["astro", "md", "mdx", "html"];
const SUPPORTED_EXTENSIONS_REGEXP = new RegExp(
  String.raw`\.(${SUPPORTED_EXTENSIONS.join("|")})$`,
);

// Registers the route generation hook with Astro.
export function generateRoutes({
  pagesDir,
  output = "src/config/routes.ts",
  downloadsDir,
  downloadsOutput = "src/config/downloads.ts",
}: Options): AstroIntegration {
  let baseUrl = "";
  let publicDir = "";
  let root = process.cwd();

  const generateDownloadsIfConfigured = () => {
    if (downloadsDir) {
      generateDownloads(downloadsDir, downloadsOutput, baseUrl, publicDir);
    }
  };

  return {
    name: "generate-routes",
    hooks: {
      "astro:config:done": ({ config }) => {
        baseUrl = config.base;
        publicDir = fileURLToPath(config.publicDir);
        root = fileURLToPath(config.root);
      },
      "astro:server:setup": ({ server, logger }) => {
        const load = createModuleLoader(server);

        // Inside the nested dev server started during `astro build` (see
        // generateInNestedDevServer), only generate the routes once and report back.
        const nestedHandle = getNestedDevServerHandle();
        if (nestedHandle) {
          nestedHandle.started = true;
          onServerReady(server, () => {
            generate(pagesDir, output, baseUrl, load).then(
              () => nestedHandle.resolve(),
              nestedHandle.reject,
            );
          });
          return;
        }

        // Assume dynamic pages until a generation succeeded, so that fixing
        // e.g. a content file after a failed generation triggers a new one.
        let hasDynamicPages = true;
        let pendingGeneration = Promise.resolve();
        let debounceTimer: ReturnType<typeof setTimeout> | undefined;

        // Runs one generation at a time, so concurrent runs can't interleave writes.
        const generateRoutesModule = (reason: string) => {
          pendingGeneration = pendingGeneration
            .then(() => generate(pagesDir, output, baseUrl, load))
            .then((result) => {
              hasDynamicPages = result.hasDynamicPages;
              if (result.changed) logger.info(`Routes regenerated (${reason})`);
            })
            .catch((error: unknown) => {
              logger.error(
                `Route generation failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
        };

        // Debounced, so that Astro's content layer has picked up changed
        // content files before getStaticPaths() of dynamic pages runs again.
        const scheduleRouteGeneration = (reason: string) => {
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(
            () => generateRoutesModule(reason),
            REGENERATION_DEBOUNCE_MS,
          );
        };

        onServerReady(server, () => generateRoutesModule("initial"));
        generateDownloadsIfConfigured();

        const outputFiles = new Set([
          path.resolve(output),
          path.resolve(downloadsOutput),
        ]);

        // Watch for changes, additions, or deletions in the watched directories.
        server.watcher.on("all", (event, file) => {
          const isRelevantEvent = ["add", "unlink", "change"].includes(event);
          if (!isRelevantEvent || outputFiles.has(file)) return;

          const isPageFile =
            file.startsWith(path.resolve(pagesDir)) &&
            SUPPORTED_EXTENSIONS_REGEXP.test(file);
          // Dynamic routes can depend on any module or content file, so they
          // are regenerated on every change (only written if the output changed).
          if (isPageFile || hasDynamicPages) {
            scheduleRouteGeneration(path.relative(root, file));
          }

          const isDownloadFile =
            downloadsDir && file.startsWith(path.resolve(downloadsDir));
          if (isDownloadFile) {
            logger.info(`Download registry generation triggered for ${file}`);
            generateDownloads(
              downloadsDir,
              downloadsOutput,
              baseUrl,
              publicDir,
            );
          }
        });
      },
      "astro:build:start": async () => {
        // getStaticPaths() of dynamic pages can only be executed through Vite,
        // which isn't available yet at this point of the build.
        const pages = collectPages(pagesDir);
        if (pages?.dynamicPages.length) {
          await generateInNestedDevServer(root);
        } else {
          await generate(pagesDir, output, baseUrl, undefined, pages);
        }
        generateDownloadsIfConfigured();
      },
    },
  };
}

const REGENERATION_DEBOUNCE_MS = 300;

type CollectedPages = {
  routes: Route[];
  dynamicPages: DynamicPage[];
};

// Reads all page files: static pages become routes directly, dynamic pages
// that export `frontmatter` are returned for resolution via getStaticPaths().
function collectPages(pagesDir: string): CollectedPages | null {
  const absoluteDir = path.resolve(pagesDir);
  if (!fs.existsSync(absoluteDir)) return null;

  const routes: Route[] = [];
  const dynamicPages: DynamicPage[] = [];

  for (const file of getFiles(absoluteDir)) {
    const content = fs.readFileSync(file, "utf-8");
    const routePath =
      file
        .replace(absoluteDir, "")
        .replace(SUPPORTED_EXTENSIONS_REGEXP, "")
        .replace(/\/index$/, "") || "/";

    if (isDynamicRoutePath(routePath)) {
      // Dynamic pages without a frontmatter export are skipped.
      if (
        file.endsWith(".astro") &&
        hasAstroExport(file, content, FRONTMATTER_EXPORT)
      ) {
        dynamicPages.push({ file, pattern: routePath });
      }
      continue;
    }

    const meta = extractMeta(file, content);
    if (meta) routes.push(createRoute(routePath, meta));
  }

  return { routes, dynamicPages };
}

function createRoute(routePath: string, meta: RouteMeta): Route {
  return {
    key: toRouteKey(routePath),
    path: routePath,
    parentKey: getParentRouteKey(routePath),
    ...meta,
  };
}

type GenerationResult = {
  changed: boolean;
  hasDynamicPages: boolean;
};

// Generates the routes module from the page files. Dynamic pages are resolved
// by executing their getStaticPaths() and frontmatter() via `load`.
export async function generate(
  pagesDir: string,
  outputFile: string,
  baseUrl: string,
  load?: ModuleLoader,
  // 1. Collect static routes and dynamic pages from the pages directory
  pages = collectPages(pagesDir),
): Promise<GenerationResult> {
  if (!pages) return { changed: false, hasDynamicPages: false };

  // 2. Expand dynamic pages into one route per getStaticPaths() entry
  const routes = [...pages.routes];
  for (const page of pages.dynamicPages) {
    if (!load) {
      throw new Error(
        `${page.file}: dynamic pages can only be resolved through a Vite dev server.`,
      );
    }
    for (const { path: routePath, ...meta } of await resolveDynamicRoutes(
      page,
      load,
    )) {
      routes.push(createRoute(routePath, meta));
    }
  }

  // 3. Validate keys and parent references
  validateRoutes(routes);

  // 4. Serialize the routes module
  const changed = writeFileIfChanged(
    path.resolve(outputFile),
    serializeRoutesModule(routes, baseUrl),
  );
  return { changed, hasDynamicPages: pages.dynamicPages.length > 0 };
}

function validateRoutes(routes: Route[]) {
  const routesByKey = new Map<string, Route>();
  for (const route of routes) {
    const existing = routesByKey.get(route.key);
    if (existing) {
      throw new Error(
        `Routes "${existing.path}" and "${route.path}" both normalize to the key "${route.key}".`,
      );
    }
    routesByKey.set(route.key, route);
  }

  for (const route of routes) {
    if (route.parentKey && !routesByKey.has(route.parentKey)) {
      throw new Error(
        `Route "${route.key}" references parent "${route.parentKey}" which does not exist in the route registry.`,
      );
    }
  }
}

// Writes the file only if its content changed, to avoid needless HMR updates
// (and rebuild loops) in dev. Returns whether the file was written.
function writeFileIfChanged(file: string, content: string): boolean {
  if (readFileIfExists(file) === content) return false;
  fs.writeFileSync(file, content);
  return true;
}

function readFileIfExists(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch {
    return undefined;
  }
}

// Generates the downloads registry module from the files in the downloads directory.
function generateDownloads(
  downloadsDir: string,
  outputFile: string,
  baseUrl: string,
  publicDir: string,
) {
  const absoluteDir = path.resolve(downloadsDir);
  if (!fs.existsSync(absoluteDir)) return;

  // 1. Get all files from the downloads directory
  const allFiles = getAllFiles(absoluteDir);

  // 2. Process the list into download entries
  const downloads: DownloadEntry[] = allFiles.map((file) => {
    const keyRelativePath = file.replace(absoluteDir, "");
    const servedPath = `/${path.relative(publicDir, file).replaceAll("\\", "/")}`;

    return {
      key: toDownloadKey(keyRelativePath),
      path: servedPath,
    };
  });

  // 3. Validate that every download key is unique
  const seenKeys = new Set<string>();
  for (const download of downloads) {
    if (seenKeys.has(download.key)) {
      throw new Error(
        `Download key "${download.key}" is not unique — multiple files normalize to the same key.`,
      );
    }
    seenKeys.add(download.key);
  }

  // 4. Serialize the downloads module
  fs.writeFileSync(
    path.resolve(outputFile),
    serializeDownloadsModule(downloads, baseUrl),
  );
}

// Recursively retrieves all files from a directory and its subdirectories that match the supported file extensions.
function getFiles(dir: string): string[] {
  // Read directory entries (files and folders) as Dirent objects to easily check types
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry: Dirent<string>) => {
      const full = path.join(dir, entry.name);

      // If the entry is a directory, recurse into it and flatten the resulting array
      if (entry.isDirectory()) {
        return getFiles(full);
      }

      // Only return the file path if it matches our allowed extensions
      // Otherwise, return an empty array (which flatMap will remove)
      const isPageFile = SUPPORTED_EXTENSIONS_REGEXP.test(entry.name);
      return isPageFile ? [full] : [];
    });
}

// Recursively retrieves every file from a directory and its subdirectories.
function getAllFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry: Dirent<string>) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? getAllFiles(full) : [full];
    });
}

const GERMAN_TRANSLITERATIONS: Record<string, string> = {
  ä: "ae",
  ö: "oe",
  ü: "ue",
  Ä: "Ae",
  Ö: "Oe",
  Ü: "Ue",
  ß: "ss",
};

// Transliterate German umlauts/ß to their ASCII digraphs so they survive as
// letters instead of being silently dropped by the character filter below.
function transliterateGerman(input: string): string {
  return input.replaceAll(
    /[äöüÄÖÜß]/g,
    (char) => GERMAN_TRANSLITERATIONS[char],
  );
}

export function toRouteKey(input: string): string {
  if (input === "/") return "home";

  return (
    input
      // Keep nested route boundaries visible in the generated key.
      .split("/")
      .filter(Boolean)
      .map((segment) =>
        transliterateGerman(segment)
          .replaceAll(/[^a-zA-Z0-9-_]/g, "")
          // Normalize each path segment independently before joining nested segments with `_`.
          .split(/[-_]/)
          .filter(Boolean)
          .map((part, i) => {
            const lower = part.toLowerCase();
            return i === 0 ? lower : lower[0].toUpperCase() + lower.slice(1);
          })
          .join(""),
      )
      .join("_")
  );
}

export function getParentRouteKey(routePath: string): string | null {
  const segments = routePath.split("/").filter(Boolean);
  return segments.length <= 1
    ? null
    : toRouteKey(segments.slice(0, -1).join("/"));
}

export function toDownloadKey(relativePath: string): string {
  const extensionMatch = relativePath.match(/\.([^./]+)$/);
  if (!extensionMatch) return toRouteKey(relativePath);

  // Keep the extension as its own lowercase, underscore-joined suffix
  // instead of dropping it, so files like "test.json" and "test.csv"
  // don't collide on the same key.
  const base = relativePath.slice(0, -extensionMatch[0].length);
  return `${toRouteKey(base)}_${extensionMatch[1].toLowerCase()}`;
}

const ROUTE_TYPE = `export type Route = {
  readonly key: string;
  readonly path: string;
  readonly title: string;
  readonly parent: Route | null;
  readonly sitemap: boolean;
  readonly isStagingOnly: boolean;
  readonly navOrder?: number;
  readonly navLabel?: string;
  readonly navEyebrow?: string;
};`;

export function serializeRoutesModule(routes: Route[], baseUrl: string) {
  const sortedRoutes = routes.toSorted(({ key: keyA }, { key: keyB }) =>
    keyA.localeCompare(keyB),
  );

  const exports = sortedRoutes
    .map(
      ({
        key,
        path,
        title,
        parentKey,
        sitemap,
        isStagingOnly,
        navOrder,
        navLabel,
        navEyebrow,
      }) => {
        const lines = [
          `  key: ${escapeStringLiteral(key)},`,
          `  path: ${escapeStringLiteral(buildRoutePath(path, baseUrl))},`,
          `  title: ${escapeStringLiteral(title)},`,
          `  parent: ${parentKey ? toExportName(parentKey) : "null"},`,
          `  sitemap: ${sitemap},`,
          `  isStagingOnly: ${isStagingOnly},`,
          // Optional fields are omitted when not set in the frontmatter
          navOrder !== undefined && `  navOrder: ${navOrder},`,
          navLabel !== undefined &&
            `  navLabel: ${escapeStringLiteral(navLabel)},`,
          navEyebrow !== undefined &&
            `  navEyebrow: ${escapeStringLiteral(navEyebrow)},`,
        ].filter(Boolean);
        return `export const ${toExportName(key)} = {\n${lines.join("\n")}\n} as const;`;
      },
    )
    .join("\n\n");

  const allRoutesList = sortedRoutes
    .map(({ key }) => toExportName(key))
    .join(",\n  ");

  return `// ⚠️ This file is auto-generated — do not edit manually. ⚠️

${ROUTE_TYPE}

${exports}

export const allRoutes = [
  ${allRoutesList},
] as const;
`;
}

// Ensure the key is a valid JS identifier for use as an export name.
export function toExportName(routeKey: string): string {
  return /^[A-Za-z_$]/.test(routeKey) ? routeKey : `_${routeKey}`;
}

// Serialize values as JS string literals.
export function escapeStringLiteral(input: string): string {
  return `"${input.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function removeTrailingSlash(path: string): string {
  return path.replace(/\/$/, "").replace(/^$/, "/");
}

function buildRoutePath(href: string, baseUrl = ""): string {
  const normalizedBaseUrl = removeTrailingSlash(baseUrl);
  return normalizedBaseUrl === "/" ? href : `${normalizedBaseUrl}${href}`;
}

const DOWNLOAD_TYPE = `export type DownloadRoute = {
  readonly path: string;
};`;

export function serializeDownloadsModule(
  downloads: DownloadEntry[],
  baseUrl: string,
) {
  const sortedDownloads = downloads.toSorted(({ key: keyA }, { key: keyB }) =>
    keyA.localeCompare(keyB),
  );

  const exports = sortedDownloads
    .map(
      ({ key, path }) =>
        `export const ${toExportName(key)}: DownloadRoute = {
  path: ${escapeStringLiteral(buildRoutePath(path, baseUrl))},
} as const;`,
    )
    .join("\n\n");

  return `// ⚠️ This file is auto-generated — do not edit manually. ⚠️

${DOWNLOAD_TYPE}

${exports}
`;
}
