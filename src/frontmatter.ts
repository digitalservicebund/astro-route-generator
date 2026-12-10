import type {
  GetStaticPaths,
  InferGetStaticParamsType,
  InferGetStaticPropsType,
} from "astro";
import type { RouteMeta } from "./routeGenerator";

/**
 * Route metadata of a page, declared as its `frontmatter` export. Fields other
 * than `title` fall back to the defaults documented in the README.
 *
 * ```astro
 * export const frontmatter = { title: "About" } satisfies Frontmatter;
 * ```
 */
export type Frontmatter = Pick<RouteMeta, "title"> &
  Partial<Omit<RouteMeta, "title">>;

/**
 * `frontmatter` of a dynamic page: called once per entry returned by the page's
 * `getStaticPaths()`, it returns the route metadata of that entry.
 *
 * ```astro
 * export const frontmatter: FrontmatterFn<typeof getStaticPaths> = ({ props }) => ({
 *   title: props.post.data.title,
 * });
 * ```
 */
export type FrontmatterFn<T = GetStaticPaths> = (entry: {
  params: InferGetStaticParamsType<T>;
  props: InferGetStaticPropsType<T>;
}) => Frontmatter;
