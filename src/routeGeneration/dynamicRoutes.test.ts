import { describe, expect, it, vi } from "vitest";
import {
  type DynamicPage,
  expandRoutePattern,
  isDynamicRoutePath,
  type ModuleLoader,
  resolveDynamicRoutes,
} from "./dynamicRoutes";

describe("isDynamicRoutePath", () => {
  it.each(["/[slug]", "/blog/[slug]", "/[lang]/about", "/[...rest]", "/v[id]"])(
    "detects %s as dynamic",
    (routePath) => {
      expect(isDynamicRoutePath(routePath)).toBe(true);
    },
  );

  it.each(["/", "/blog", "/blog/post", "/[]"])(
    "detects %s as static",
    (routePath) => {
      expect(isDynamicRoutePath(routePath)).toBe(false);
    },
  );
});

describe("expandRoutePattern", () => {
  it("replaces a single param", () => {
    expect(expandRoutePattern("/blog/[slug]", { slug: "hello" })).toBe(
      "/blog/hello",
    );
  });

  it("replaces several params, also within one segment", () => {
    expect(
      expandRoutePattern("/[lang]/docs/[name]-v[version]", {
        lang: "de",
        name: "guide",
        version: 2,
      }),
    ).toBe("/de/docs/guide-v2");
  });

  it("allows rest params to span several segments", () => {
    expect(expandRoutePattern("/docs/[...path]", { path: "a/b/c" })).toBe(
      "/docs/a/b/c",
    );
  });

  it("drops undefined rest params", () => {
    expect(expandRoutePattern("/docs/[...path]", { path: undefined })).toBe(
      "/docs",
    );
    expect(expandRoutePattern("/[...path]", {})).toBe("/");
  });

  it("throws for missing or invalid regular params", () => {
    expect(() => expandRoutePattern("/blog/[slug]", {})).toThrow(
      /Missing or invalid param "slug"/,
    );
    expect(() => expandRoutePattern("/blog/[slug]", { slug: {} })).toThrow(
      /Missing or invalid param "slug"/,
    );
  });
});

describe("resolveDynamicRoutes", () => {
  const page: DynamicPage = {
    file: "/project/src/pages/blog/[slug].astro",
    pattern: "/blog/[slug]",
  };

  const loaderFor =
    (mod: Record<string, unknown>): ModuleLoader =>
    () =>
      Promise.resolve(mod);

  it("creates one route per getStaticPaths() entry with the metadata returned by frontmatter()", async () => {
    const getStaticPaths = vi.fn(() => [
      { params: { slug: "first" }, props: { order: 1, name: "First" } },
      { params: { slug: "second" }, props: { order: 2, name: "Second" } },
    ]);
    const frontmatter = vi.fn(
      ({ props }: { props: { order: number; name: string } }) => ({
        title: props.name,
        navOrder: props.order,
        sitemap: false,
      }),
    );

    const routes = await resolveDynamicRoutes(
      page,
      loaderFor({ getStaticPaths, frontmatter }),
    );

    expect(routes).toEqual([
      {
        path: "/blog/first",
        title: "First",
        navOrder: 1,
        sitemap: false,
        isStagingOnly: false,
      },
      {
        path: "/blog/second",
        title: "Second",
        navOrder: 2,
        sitemap: false,
        isStagingOnly: false,
      },
    ]);
    expect(getStaticPaths).toHaveBeenCalledWith({
      paginate: expect.any(Function),
      routePattern: "/blog/[slug]",
    });
    expect(frontmatter).toHaveBeenCalledWith({
      params: { slug: "first" },
      props: { order: 1, name: "First" },
    });
  });

  it("supports async getStaticPaths(), nested results and entries without props", async () => {
    const routes = await resolveDynamicRoutes(
      page,
      loaderFor({
        getStaticPaths: async () => [[{ params: { slug: "a" } }]],
        frontmatter: ({ params }: { params: { slug: string } }) => ({
          title: params.slug.toUpperCase(),
        }),
      }),
    );

    expect(routes).toEqual([
      { path: "/blog/a", title: "A", sitemap: true, isStagingOnly: false },
    ]);
  });

  it("throws if the page has no getStaticPaths()", async () => {
    await expect(
      resolveDynamicRoutes(page, loaderFor({ frontmatter: () => ({}) })),
    ).rejects.toThrow(/must also export `getStaticPaths`/);
  });

  it("throws if frontmatter is an object instead of a function", async () => {
    await expect(
      resolveDynamicRoutes(
        page,
        loaderFor({ getStaticPaths: () => [], frontmatter: { title: "Blog" } }),
      ),
    ).rejects.toThrow(/`frontmatter` of a dynamic page must be a function/);
  });

  it("throws if frontmatter() returns a promise", async () => {
    await expect(
      resolveDynamicRoutes(
        page,
        loaderFor({
          getStaticPaths: () => [{ params: { slug: "a" } }],
          frontmatter: async () => ({ title: "A" }),
        }),
      ),
    ).rejects.toThrow(/must return the metadata synchronously/);
  });

  it("throws if frontmatter() returns no title", async () => {
    await expect(
      resolveDynamicRoutes(
        page,
        loaderFor({
          getStaticPaths: () => [{ params: { slug: "a" } }],
          frontmatter: () => ({ navOrder: 1 }),
        }),
      ),
    ).rejects.toThrow(/must return a title \(for "\/blog\/a"\)/);
  });

  it("throws if paginate() is used", async () => {
    await expect(
      resolveDynamicRoutes(
        page,
        loaderFor({
          getStaticPaths: ({ paginate }: { paginate: () => unknown }) =>
            paginate(),
          frontmatter: () => ({}),
        }),
      ),
    ).rejects.toThrow(/does not support paginate\(\)/);
  });
});
