import type { RouteMeta } from "../routeGenerator";
import { toRouteMeta } from "./extractRouteMeta";

// Export that holds the route metadata of a page. Dynamic pages that export it
// are expanded into one route per getStaticPaths() entry.
export const FRONTMATTER_EXPORT = "frontmatter";

// Imports a page module (with Astro's Vite pipeline, so `astro:content` etc. work).
export type ModuleLoader = (file: string) => Promise<Record<string, unknown>>;

export type DynamicPage = {
  file: string;
  // Route path with bracket segments, e.g. "/prinzipien/[principleId]"
  pattern: string;
};

export type ResolvedDynamicRoute = RouteMeta & { path: string };

const PARAM_RE = /\[(\.\.\.)?([^\]]+)\]/g;

export function isDynamicRoutePath(routePath: string): boolean {
  return /\[[^\]]+\]/.test(routePath);
}

// Replaces the bracket segments of a route pattern with concrete param values,
// following Astro's semantics: `[param]` needs a value, `[...rest]` may be
// undefined, which drops the segment.
export function expandRoutePattern(
  pattern: string,
  params: Record<string, unknown>,
): string {
  const expanded = pattern.replaceAll(PARAM_RE, (_, rest, name: string) => {
    const value = params[name];
    if (rest && value === undefined) return "";
    if (typeof value !== "string" && typeof value !== "number") {
      throw new Error(
        `Missing or invalid param "${name}" for route "${pattern}" (got ${JSON.stringify(value)}).`,
      );
    }
    return String(value);
  });

  const normalized = expanded.replaceAll(/\/{2,}/g, "/").replace(/\/$/, "");
  return normalized || "/";
}

function paginate(): never {
  throw new Error(
    "astro-route-generator does not support paginate() in getStaticPaths() of pages that export frontmatter.",
  );
}

function hasParams(entry: unknown): entry is {
  params: Record<string, unknown>;
  props?: Record<string, unknown>;
} {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "params" in entry &&
    typeof entry.params === "object" &&
    entry.params !== null
  );
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

// Executes getStaticPaths() of a dynamic page and calls its `frontmatter`
// function for every entry, returning one route per entry.
export async function resolveDynamicRoutes(
  page: DynamicPage,
  load: ModuleLoader,
): Promise<ResolvedDynamicRoute[]> {
  const mod = await load(page.file);
  const { getStaticPaths } = mod;
  const frontmatter = mod[FRONTMATTER_EXPORT];

  if (typeof getStaticPaths !== "function") {
    throw new Error(
      `${page.file}: dynamic pages that export \`frontmatter\` must also export \`getStaticPaths\`.`,
    );
  }
  if (typeof frontmatter !== "function") {
    throw new Error(
      `${page.file}: \`frontmatter\` of a dynamic page must be a function that returns the metadata of each route (see FrontmatterFn).`,
    );
  }

  const result: unknown = await getStaticPaths({
    paginate,
    routePattern: page.pattern,
  });
  if (!Array.isArray(result)) {
    throw new Error(`${page.file}: getStaticPaths() must return an array.`);
  }

  // Astro flattens the result as well (e.g. for arrays returned by paginate()).
  const entries: unknown[] = result.flat();

  return entries.map((entry) => {
    if (!hasParams(entry)) {
      throw new Error(
        `${page.file}: every getStaticPaths() entry needs a \`params\` object.`,
      );
    }

    const path = expandRoutePattern(page.pattern, entry.params);
    const data: unknown = frontmatter({
      params: entry.params,
      props: entry.props ?? {},
    });
    if (isPromiseLike(data)) {
      throw new Error(
        `${page.file}: frontmatter() must return the metadata synchronously (for "${path}").`,
      );
    }
    if (typeof data !== "object" || data === null) {
      throw new Error(
        `${page.file}: frontmatter() must return an object (for "${path}").`,
      );
    }

    const meta = toRouteMeta(data as Record<string, unknown>);
    if (!meta) {
      throw new Error(
        `${page.file}: frontmatter() must return a title (for "${path}").`,
      );
    }

    return { ...meta, path };
  });
}
