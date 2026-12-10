import { describe, expect, it } from "vitest";
import { extractMeta, hasAstroExport } from "./extractRouteMeta";

describe("extractMeta", () => {
  it("reads literal route metadata from Astro frontmatter", () => {
    const meta = extractMeta(
      "src/pages/example.astro",
      `---
export const frontmatter = {
  title: "Example",
  sitemap: true,
  isStagingOnly: true,
  navOrder: 20,
  navLabel: "Navigation label",
  navEyebrow: "Step 1",
};
---
`,
    );

    expect(meta).toEqual({
      title: "Example",
      sitemap: true,
      isStagingOnly: true,
      navOrder: 20,
      navLabel: "Navigation label",
      navEyebrow: "Step 1",
    });
  });

  it("skips non-literal Astro frontmatter values", () => {
    const meta = extractMeta(
      "src/pages/example.astro",
      `---
const title = "Example";
export const frontmatter = {
  title: title,
};
---
`,
    );

    expect(meta).toBeNull();
  });

  it("keeps literal Astro frontmatter values when other entries are non-literal", () => {
    const meta = extractMeta(
      "src/pages/example.astro",
      `---
const title = "Example";
export const frontmatter = {
  title: "Example",
  seoTitle: title,
};
---
`,
    );

    expect(meta).toEqual({
      title: "Example",
      sitemap: true,
      isStagingOnly: false,
    });
  });

  it("ignores unrelated literal Astro frontmatter fields", () => {
    const meta = extractMeta(
      "src/pages/example.astro",
      `---
export const frontmatter = {
  title: "Example",
  seoTitle: "SEO Example",
};
---
`,
    );

    expect(meta).toEqual({
      title: "Example",
      sitemap: true,
      isStagingOnly: false,
    });
  });

  it("throws error if Astro frontmatter is not an object literal", () => {
    const badAstro = `---
const frontmatter = "not-an-object";
---`;
    expect(() => extractMeta("bad.astro", badAstro)).toThrow();
  });

  it.each(["src/pages/example.md", "src/pages/example.mdx"])(
    "reads route metadata from %s YAML frontmatter",
    (file) => {
      const meta = extractMeta(
        file,
        `---
title: Example
sitemap: false
isStagingOnly: true
navOrder: 5
navLabel: Navigation label
navEyebrow: Step 1
---
`,
      );

      expect(meta).toEqual({
        title: "Example",
        sitemap: false,
        isStagingOnly: true,
        navOrder: 5,
        navLabel: "Navigation label",
        navEyebrow: "Step 1",
      });
    },
  );

  it.each(["src/pages/example.md", "src/pages/example.mdx"])(
    "returns null for %s with no frontmatter",
    (file) => {
      expect(extractMeta(file, "# Hello world\n")).toBeNull();
    },
  );

  it.each(["src/pages/example.md", "src/pages/example.mdx"])(
    "returns null for %s with frontmatter but no title",
    (file) => {
      expect(extractMeta(file, `---\nnavOrder: 1\n---\n`)).toBeNull();
    },
  );
});

describe("extractMeta with type-only wrappers and functions", () => {
  const astroPage = (frontmatter: string) => `---\n${frontmatter}\n---\n`;

  it.each([
    ["satisfies", '{ title: "Example", navOrder: 2 } satisfies Frontmatter'],
    ["as const", '{ title: "Example", navOrder: 2 } as const'],
    [
      "satisfies and as const",
      '({ title: "Example", navOrder: 2 }) as const satisfies Frontmatter',
    ],
  ])("reads Astro frontmatter wrapped in %s", (_, expression) => {
    expect(
      extractMeta(
        "src/pages/example.astro",
        astroPage(`export const frontmatter = ${expression};`),
      ),
    ).toEqual({
      title: "Example",
      navOrder: 2,
      sitemap: true,
      isStagingOnly: false,
    });
  });

  it.each([
    ["an arrow function", 'export const frontmatter = () => ({ title: "A" });'],
    [
      "a typed arrow function",
      'export const frontmatter: FrontmatterFn = () => ({ title: "A" });',
    ],
    [
      "a function expression",
      'export const frontmatter = function () { return { title: "A" }; };',
    ],
    [
      "a function declaration",
      'export function frontmatter() { return { title: "A" }; }',
    ],
  ])("throws for %s on a static page", (_, declaration) => {
    expect(() =>
      extractMeta("src/pages/example.astro", astroPage(declaration)),
    ).toThrow(/only supported on dynamic pages/);
  });

  it("still requires an object literal", () => {
    expect(() =>
      extractMeta(
        "src/pages/example.astro",
        astroPage("export const frontmatter = sharedFrontmatter;"),
      ),
    ).toThrow(/must be declared as a plain object literal/);
  });
});

describe("hasAstroExport", () => {
  const page = (frontmatter: string) => `---\n${frontmatter}\n---\n<p />`;

  it.each([
    ["an exported const", "export const frontmatter = () => ({});"],
    ["an exported function", "export function frontmatter() { return {}; }"],
    ["an exported object", 'export const frontmatter = { title: "A" };'],
    [
      "a named export",
      "const meta = () => ({});\nexport { meta as frontmatter };",
    ],
    [
      "a re-export from another module",
      'export { frontmatter } from "./meta";',
    ],
  ])("detects %s", (_, source) => {
    expect(
      hasAstroExport("src/pages/[id].astro", page(source), "frontmatter"),
    ).toBe(true);
  });

  it.each([
    ["a non-exported const", "const frontmatter = () => ({});"],
    ["a differently named export", "export const meta = () => ({});"],
  ])("ignores %s", (_, source) => {
    expect(
      hasAstroExport("src/pages/[id].astro", page(source), "frontmatter"),
    ).toBe(false);
  });

  it("returns false for pages without frontmatter", () => {
    expect(hasAstroExport("src/pages/[id].astro", "<p />", "frontmatter")).toBe(
      false,
    );
  });
});
