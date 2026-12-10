import type { AstroIntegration } from "astro";
import { spawn } from "node:child_process";
import type { ModuleLoader } from "./dynamicRoutes";

type ViteDevServer = Parameters<
  NonNullable<AstroIntegration["hooks"]["astro:server:setup"]>
>[0]["server"];

// Set by the child process below before it starts the nested dev server, so the
// integration instance inside that server knows it should only generate routes.
const NESTED_DEV_SERVER = Symbol.for("astro-route-generator.nestedDevServer");

type NestedDevServerHandle = {
  // Set by the integration once its astro:server:setup hook ran
  started?: boolean;
  resolve: () => void;
  reject: (error: unknown) => void;
};

type GlobalWithHandle = typeof globalThis & {
  [NESTED_DEV_SERVER]?: NestedDevServerHandle;
};

export function getNestedDevServerHandle(): NestedDevServerHandle | undefined {
  return (globalThis as GlobalWithHandle)[NESTED_DEV_SERVER];
}

// Loads modules through Astro's Vite dev server, so that page modules
// (including `astro:content`, aliases, etc.) can be executed.
export function createModuleLoader(server: ViteDevServer): ModuleLoader {
  // Vite's RunnableDevEnvironment (Vite 6+) executes modules via its runner.
  const ssr = server.environments?.ssr as
    { runner?: { import: ModuleLoader } } | undefined;
  const runner = ssr?.runner;
  if (runner) return (file) => runner.import(file);

  return (file) => server.ssrLoadModule(file);
}

// Calls `callback` once the dev server is ready to execute modules. Vite only
// initializes its environments when the server starts listening; executing
// page modules earlier fails in Vite's CSS plugin.
export function onServerReady(server: ViteDevServer, callback: () => void) {
  const { httpServer } = server;
  if (httpServer && !httpServer.listening) {
    httpServer.once("listening", callback);
  } else {
    callback();
  }
}

const NESTED_DEV_SERVER_TIMEOUT_MS = 120_000;

// Runs in a child process: starts the project's Astro dev server and waits until
// the integration inside it has generated the routes (see `getNestedDevServerHandle`).
// It's a separate process so that the nested dev server doesn't share Astro's
// global state (content store, env, …) with the running build.
const NESTED_DEV_SERVER_SCRIPT = `
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const require = createRequire(path.join(root, "package.json"));
const { dev } = await import(pathToFileURL(require.resolve("astro")).href);

const handle = {};
const done = new Promise((resolve, reject) => {
  Object.assign(handle, { resolve, reject });
  setTimeout(
    () => reject(new Error("astro-route-generator: timed out waiting for route generation in the nested dev server.")),
    ${NESTED_DEV_SERVER_TIMEOUT_MS},
  ).unref();
});
// Rejections are handled by \`await done\` below, even if they happen earlier.
done.catch(() => {});

globalThis[Symbol.for("astro-route-generator.nestedDevServer")] = handle;

const server = await dev({ root, logLevel: "warn", server: { port: 0 } });
try {
  if (!handle.started) {
    throw new Error("astro-route-generator: the integration's astro:server:setup hook didn't run in the nested dev server.");
  }
  await done;
} finally {
  await server.stop();
}
process.exit(0);
`;

// Generates the routes by starting the project's dev server in a child process.
// Used during `astro build`, where no Vite server is available to execute
// `getStaticPaths()` of dynamic pages.
export function generateInNestedDevServer(root: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "--eval", NESTED_DEV_SERVER_SCRIPT],
      {
        cwd: root,
        stdio: "inherit",
        // `astro build` sets NODE_ENV=production, in which Astro skips the
        // astro:server:setup hook of integrations in dev servers.
        env: { ...process.env, NODE_ENV: "development" },
      },
    );
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `astro-route-generator: generating dynamic routes in a nested dev server failed (${signal ?? `exit code ${code}`}).`,
          ),
        );
      }
    });
  });
}
