import { describe, expectTypeOf, it } from "vitest";
import type { Frontmatter, FrontmatterFn } from "./frontmatter";

// Type-level tests, checked by `pnpm typecheck`.
describe("Frontmatter types", () => {
  it("keeps literal types of static frontmatter declared with satisfies", () => {
    const frontmatter = {
      title: "About",
      navOrder: 2,
    } satisfies Frontmatter;

    expectTypeOf(frontmatter.title).toEqualTypeOf<string>();
    expectTypeOf(frontmatter.navOrder).toEqualTypeOf<number>();
  });

  it("requires a title", () => {
    // @ts-expect-error title is missing
    const frontmatter: Frontmatter = { navOrder: 2 };
    expectTypeOf(frontmatter).toEqualTypeOf<Frontmatter>();
  });

  it("infers params and props of FrontmatterFn from getStaticPaths", () => {
    const getStaticPaths = async () => [
      { params: { slug: "a" }, props: { post: { title: "A", order: 1 } } },
    ];

    const frontmatter: FrontmatterFn<typeof getStaticPaths> = ({
      params,
      props,
    }) => {
      expectTypeOf(params.slug).toEqualTypeOf<string>();
      expectTypeOf(props.post.order).toEqualTypeOf<number>();
      return { title: props.post.title, navOrder: props.post.order };
    };

    expectTypeOf(frontmatter).returns.toEqualTypeOf<Frontmatter>();
  });

  it("only allows synchronous FrontmatterFn results", () => {
    // @ts-expect-error async functions return a Promise
    const frontmatter: FrontmatterFn = async () => ({ title: "A" });
    expectTypeOf(frontmatter).toBeFunction();
  });
});
