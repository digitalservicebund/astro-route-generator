import { load } from "js-yaml";
import ts from "typescript";
import type { RouteMeta } from "../routeGenerator";

type RouteMetaKey = keyof RouteMeta;
type RouteMetaValue = string | boolean | number;
type RouteMetaInput = Partial<Record<RouteMetaKey, RouteMetaValue>>;

// this is the same Regex Astro uses internally to extract frontmatter
const frontmatterRE =
  /(?:^\uFEFF?|^\s*\n)(?:---|\+\+\+)([\s\S]*?\n)(?:---|\+\+\+)/;

function parseFrontmatter(raw: string): Record<string, unknown> {
  const match = frontmatterRE.exec(raw);
  if (!match) return {};
  const parsed = load(match[1]);
  return parsed && typeof parsed === "object"
    ? (parsed as Record<string, unknown>)
    : {};
}

const ROUTE_META_KEYS = [
  "title",
  "sitemap",
  "isStagingOnly",
  "navOrder",
  "navLabel",
  "navEyebrow",
] as const satisfies RouteMetaKey[];

function isRouteMetaKey(key: string): key is RouteMetaKey {
  return ROUTE_META_KEYS.includes(key as RouteMetaKey);
}

export function extractMeta(file: string, raw: string): RouteMeta | null {
  const data = file.endsWith(".astro")
    ? extractAstroRouteMeta(file, raw)
    : (parseFrontmatter(raw) as RouteMetaInput);
  return toRouteMeta(data);
}

// Normalizes raw metadata into a RouteMeta, or null if the title is missing.
// Values of the wrong type are ignored.
export function toRouteMeta(data: Record<string, unknown>): RouteMeta | null {
  const title = typeof data.title === "string" ? data.title : undefined;
  if (!title) return null;

  return {
    title,
    sitemap: data.sitemap !== false,
    isStagingOnly: !!data.isStagingOnly,
    // Optional, so routes without them (and hand-built ones) can omit them
    ...(typeof data.navOrder === "number" && { navOrder: data.navOrder }),
    ...(typeof data.navLabel === "string" && { navLabel: data.navLabel }),
    ...(typeof data.navEyebrow === "string" && { navEyebrow: data.navEyebrow }),
  };
}

function parseAstroFrontmatter(
  file: string,
  raw: string,
): ts.SourceFile | null {
  const frontmatterBlock = frontmatterRE.exec(raw)?.[1];
  if (!frontmatterBlock) return null;

  return ts.createSourceFile(file, frontmatterBlock, ts.ScriptTarget.Latest);
}

function isExported(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
  );
}

// Checks whether an Astro page exports a function or value under `name`
// (`export const name = …`, `export function name() {}`, `export { x as name }`
// or `export { name } from "…"`).
export function hasAstroExport(
  file: string,
  raw: string,
  name: string,
): boolean {
  const sourceFile = parseAstroFrontmatter(file, raw);
  if (!sourceFile) return false;

  return sourceFile.statements.some((statement) => {
    if (ts.isVariableStatement(statement) && isExported(statement)) {
      return statement.declarationList.declarations.some(
        (declaration) =>
          ts.isIdentifier(declaration.name) && declaration.name.text === name,
      );
    }
    if (ts.isFunctionDeclaration(statement) && isExported(statement)) {
      return statement.name?.text === name;
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      return statement.exportClause.elements.some(
        (element) => element.name.text === name,
      );
    }
    return false;
  });
}

// Strips type-only wrappers, e.g. `{ … } satisfies Frontmatter` or `{ … } as const`.
function unwrapExpression(expression: ts.Expression): ts.Expression {
  while (
    ts.isSatisfiesExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isParenthesizedExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

function functionFrontmatterError(file: string) {
  return new Error(
    `${file}: a function \`frontmatter\` is only supported on dynamic pages (e.g. [slug].astro).`,
  );
}

function extractAstroRouteMeta(file: string, raw: string): RouteMetaInput {
  const sourceFile = parseAstroFrontmatter(file, raw);
  if (!sourceFile) return {};

  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === "frontmatter"
    ) {
      throw functionFrontmatterError(file);
    }
    if (!ts.isVariableStatement(statement)) continue;

    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.name.text !== "frontmatter"
      ) {
        continue;
      }

      const initializer =
        declaration.initializer && unwrapExpression(declaration.initializer);
      if (
        initializer &&
        (ts.isArrowFunction(initializer) ||
          ts.isFunctionExpression(initializer))
      ) {
        throw functionFrontmatterError(file);
      }
      if (!initializer || !ts.isObjectLiteralExpression(initializer)) {
        throw new Error(
          `${file}: \`frontmatter\` must be declared as a plain object literal.`,
        );
      }

      return readAstroRouteMetaObject(initializer);
    }
  }

  return {};
}

function readAstroRouteMetaObject(
  objectLiteral: ts.ObjectLiteralExpression,
): RouteMetaInput {
  const meta: RouteMetaInput = {};

  for (const property of objectLiteral.properties) {
    if (!ts.isPropertyAssignment(property)) continue;

    const key =
      ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
        ? property.name.text
        : null;
    if (!key || !isRouteMetaKey(key)) continue;

    const value = readLiteralValue(property.initializer);
    if (value === null) continue;

    meta[key] = value;
  }

  return meta;
}

function readLiteralValue(value: ts.Expression): RouteMetaValue | null {
  if (ts.isStringLiteralLike(value)) return value.text;
  if (ts.isNumericLiteral(value)) return Number(value.text);
  if (value.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (value.kind === ts.SyntaxKind.FalseKeyword) return false;

  return null;
}
