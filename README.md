# astro-route-generator

An Astro integration that auto-generates a typed route registry from your pages directory.

## Installation

```sh
pnpm add github:digitalservicebund/astro-route-generator
```

## Usage

Add the integration to your `astro.config.*`:

```ts
import { generateRoutes } from "astro-route-generator";

export default defineConfig({
  integrations: [
    generateRoutes({
      pagesDir: "src/pages", // directory to scan for page files
      output: "src/config/routes.ts", // where to write the generated module (default)
      downloadsDir: "public/downloads", // optional: directory to scan for downloadable files
      downloadsOutput: "src/config/downloads.ts", // where to write the generated downloads module (default)
    }),
  ],
});
```

Then use the generated routes in your components:

```ts
import { home, ueber, ueber_daranArbeitenWir } from "@/config/routes";

home.path; // "/"
ueber.path; // "/ueber"
ueber.parent; // null
ueber_daranArbeitenWir.parent; // ueber
```

An `allRoutes` array is also exported for iterating over the full registry.

## Downloads registry

If `downloadsDir` is set, the integration also recursively scans that directory
and writes a `DownloadRoute` registry with one export per file:

```ts
import { prinzipienPoster_pdf } from "@/config/downloads";

prinzipienPoster_pdf.path; // "/downloads/Prinzipien-Poster.pdf"
```

The export key is derived the same way as route keys — from the file's path
relative to `downloadsDir`, camelCased, with nested folders joined by `_` —
plus the file's extension appended as a lowercase `_`-suffix (e.g.
`sub/nested-file.pdf` → `sub_nestedFile_pdf`), so files that share a base name
but differ only by extension (e.g. `test.json` and `test.csv`) don't collide.
The served `path` is resolved relative to Astro's `publicDir`, so it includes
any folder segments between `publicDir` and `downloadsDir` (e.g. `downloads/`
above). Generation throws if two files still normalize to the same key.

## Page metadata

Routes are picked up from frontmatter. Supported fields:

| Field           | Type      | Default  | Description                                            |
| --------------- | --------- | -------- | ------------------------------------------------------ |
| `title`         | `string`  | required | Page title. Pages without a title are skipped.         |
| `sitemap`       | `boolean` | `true`   | Include the page in the sitemap.                       |
| `isStagingOnly` | `boolean` | `false`  | Hide the route in production builds.                   |
| `navOrder`      | `number`  | omitted  | Position in navigation menus.                          |
| `navLabel`      | `string`  | omitted  | Override the navigation label (falls back to `title`). |
| `navEyebrow`    | `string`  | omitted  | Short text above the navigation label, e.g. "Step 1".  |

**`.astro` pages** — declare a `frontmatter` export as a plain object literal.
Use `satisfies Frontmatter` to type-check it while keeping its literal types
(e.g. for `frontmatter.title` in the page template); `as const` works as well:

```astro
---
import type { Frontmatter } from "astro-route-generator";

export const frontmatter = {
  title: "About",
  sitemap: true,
  navOrder: 2,
} satisfies Frontmatter;
---
```

**`.mdx` / `.md` pages** — use standard YAML frontmatter:

```mdx
---
title: About
sitemap: true
navOrder: 2
---
```

## Dynamic routes

Dynamic pages (e.g. `src/pages/blog/[slug].astro`) are skipped unless they
export `frontmatter` as a function. The integration then executes the page's
`getStaticPaths()` and calls `frontmatter({ params, props })` once per entry, so
the routes are derived from the same source as the pages themselves:

```astro
---
import type { FrontmatterFn } from "astro-route-generator";
import { getCollection } from "astro:content";

export async function getStaticPaths() {
  const posts = await getCollection("blog");
  return posts.map((post) => ({ params: { slug: post.id }, props: { post } }));
}

export const frontmatter: FrontmatterFn<typeof getStaticPaths> = ({ props }) => ({
  title: props.post.data.title,
  navOrder: props.post.data.order,
  sitemap: false,
});

// The page can reuse it, e.g. for its title
const { title } = frontmatter(Astro);
---
```

Each entry becomes a regular route, keyed by its concrete path:

```ts
import { blog_helloWorld } from "@/config/routes";

blog_helloWorld.path; // "/blog/hello-world"
blog_helloWorld.parent; // blog
```

`frontmatter()` must synchronously return the [page metadata](#page-metadata)
of the entry, including a `title`. Generation fails if a dynamic page exports
`frontmatter` as an object, and if a static page declares it as a function.
`paginate()` is not supported.

Executing `getStaticPaths()` requires Astro's Vite pipeline (for
`astro:content`, aliases, etc.):

- **`astro dev`** — routes are generated through the running dev server and
  regenerated whenever a file changes (e.g. content files), but only written if
  they changed.
- **`astro build`** — Vite isn't available before the build, so the integration
  starts the project's dev server in a child process (on a random free port) to
  generate the routes, which adds a second or two to the build. Note that this
  means `getStaticPaths()` runs in dev mode (`import.meta.env.DEV`) there, and
  the `astro:server:setup` hooks of other integrations run as well. Projects
  without dynamic pages that export `frontmatter` are not affected.

## How it works

At build time (and during dev when files change), the integration:

1. Scans `pagesDir` for `.astro`, `.mdx`, `.md`, and `.html` files
2. Extracts metadata from each file's frontmatter, and expands dynamic pages that export a `frontmatter` function into one route per `getStaticPaths()` entry
3. Derives a camelCase route key from the file path (e.g. `/ueber/daran-arbeiten-wir` → `ueber_daranArbeitenWir`)
4. Validates that route keys are unique and that every nested route has a corresponding parent route in the registry
5. Writes a fully typed, `as const` TypeScript module to `output`
6. If `downloadsDir` is set, recursively scans it and writes a `DownloadRoute` module to `downloadsOutput`

The generated files should be committed to your repository. Do not edit them manually — they will be overwritten on the next build.

## Development

To develop and verify changes against a real project (e.g. `zfl-website`), link this package locally with pnpm instead of installing it from GitHub:

```sh
# in the consuming project (e.g. zfl-website)
pnpm link ../astro-route-generator
```

This symlinks the consuming project's `node_modules/astro-route-generator` to your local checkout, so edits here take effect immediately without publishing or bumping a tag.

To undo, in the consuming project:

```sh
pnpm unlink astro-route-generator
```

## Releases

Releases are fully automated. On every push to `main`, CI uses [git-cliff](https://git-cliff.org) to check the commits since the last tag. If any of them count toward a release, CI bumps the version in `package.json`, updates `CHANGELOG.md`, tags the release commit and creates a GitHub Release.

The commit prefix ([Conventional Commits](https://www.conventionalcommits.org)) decides the version bump:

| Commit                                                                                             | Release                     |
| -------------------------------------------------------------------------------------------------- | --------------------------- |
| `feat: …`                                                                                          | minor                       |
| `feat!: …` / `BREAKING CHANGE:` footer                                                             | minor (while on `0.x`)      |
| Any other conventional commit (`fix:`, `docs:`, `build(deps):` for runtime dependencies, `ci:`, …) | patch                       |
| `chore(deps): …`, `chore(deps-dev): …`, `chore(release): …`                                        | none (not in the changelog) |

Dependabot is configured so that dev-dependency and GitHub Actions updates use `chore(deps…)` and don't trigger a release. Runtime dependency updates use `build(deps)` and do.
