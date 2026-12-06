import { afterAll, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  brokerRouteStatus,
  disableBrokerRoute,
  enableBrokerRoute,
  renderRouteYaml,
} from "./broker-route";
import { servicesReady } from "./compose-ready";
import { parsePort } from "./dev-server";
import { setupEnvironment } from "./worktree-env";

const rootDir = resolve(import.meta.dir, "..");
const fixture = realpathSync(mkdtempSync(join(tmpdir(), "project-worktree-test-")));
const primary = join(fixture, "primary checkout");
mkdirSync(primary);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

git(primary, "init", "-b", "main");
git(primary, "config", "user.name", "Fixture");
git(primary, "config", "user.email", "fixture@example.invalid");
for (const file of ["Taskfile.dist.yaml", ".taskfiles", ".env.schema", "mise.toml"]) {
  cpSync(resolve(rootDir, file), join(primary, file), { recursive: true });
}
git(primary, "add", "Taskfile.dist.yaml", ".taskfiles", ".env.schema", "mise.toml");
git(primary, "-c", "core.hooksPath=/dev/null", "commit", "-m", "chore: fixture");

const left = join(fixture, "left");
const right = join(fixture, "right");
git(primary, "worktree", "add", "-b", "left", left);
git(primary, "worktree", "add", "-b", "right", right);

// Only this test-created directory under the canonical OS temp root is removed.
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

test("setup preserves local overrides, generates distinct non-ephemeral identities, and is repeatable", () => {
  writeFileSync(join(primary, ".env.local"), "API_KEY=primary-only-fixture\n");
  setupEnvironment(primary);
  expect(readFileSync(join(primary, ".env.worktree.local"), "utf8")).toBe("");
  expect(readFileSync(join(primary, ".env.local"), "utf8")).toContain("primary-only-fixture");

  setupEnvironment(left);
  setupEnvironment(right);
  const generated = readFileSync(join(left, ".env.worktree.local"), "utf8");
  expect(generated).not.toBe(readFileSync(join(right, ".env.worktree.local"), "utf8"));
  expect(readFileSync(join(left, ".env.local"), "utf8")).toBe("");

  // Single DNS label matches wildcard *.local.<domain> certs, and ports avoid ephemeral ranges.
  const appHostMatch = generated.match(/^APP_HOST=(.+)$/m);
  const appPortMatch = generated.match(/^APP_PORT=(\d+)$/m);
  const pgPortMatch = generated.match(/^POSTGRES_PORT=(\d+)$/m);
  expect(appHostMatch?.[1]).toMatch(/^app-[a-f0-9]{12}\.local\.example\.test$/);
  const appPort = Number(appPortMatch?.[1]);
  const pgPort = Number(pgPortMatch?.[1]);
  expect(appPort).toBeGreaterThanOrEqual(20000);
  expect(pgPort).toBe(appPort + 1);
  expect(pgPort).toBeLessThan(32000);

  writeFileSync(join(left, ".env.worktree.local"), `${generated}# retained edit\n`);
  setupEnvironment(left);
  expect(readFileSync(join(left, ".env.worktree.local"), "utf8")).toBe(
    `${generated}# retained edit\n`,
  );
});

test("Task/Varlock ignores inherited routing, derives DATABASE_URL, and scopes Compose", () => {
  setupEnvironment(right);
  const output = execFileSync(
    "mise",
    [
      "exec",
      "task",
      "--",
      "task",
      "--silent",
      "--dir",
      right,
      "setup:env:run",
      "--",
      "bun",
      "-e",
      "console.log(JSON.stringify({envId:process.env.DEV_ENV_ID,project:process.env.COMPOSE_PROJECT_NAME,port:process.env.APP_PORT,pgPort:process.env.POSTGRES_PORT,appHost:process.env.APP_HOST,dbUrl:process.env.DATABASE_URL,composeFile:process.env.COMPOSE_FILE,envFiles:process.env.COMPOSE_ENV_FILES,profiles:process.env.COMPOSE_PROFILES}))",
    ],
    {
      env: {
        ...process.env,
        MISE_TRUSTED_CONFIG_PATHS: fixture,
        DEV_ENV_ID: "primary-do-not-touch",
        COMPOSE_PROJECT_NAME: "primary-do-not-touch",
        APP_PORT: "1",
        POSTGRES_PORT: "2",
        APP_HOST: "primary.invalid",
        DATABASE_URL: "postgres://127.0.0.1:9999/wrong",
        COMPOSE_FILE: "/primary/do-not-use.yaml",
        COMPOSE_ENV_FILES: "/primary/do-not-use.env",
        COMPOSE_PROFILES: "production",
      },
      encoding: "utf8",
    },
  );
  const actual = JSON.parse(output.trim());
  const generated = readFileSync(join(right, ".env.worktree.local"), "utf8");
  expect(generated).toContain(`DEV_ENV_ID=${actual.envId}\n`);
  expect(generated).toContain(`COMPOSE_PROJECT_NAME=${actual.project}\n`);
  expect(generated).toContain(`APP_PORT=${actual.port}\n`);
  expect(actual.appHost).not.toBe("primary.invalid");
  expect(actual.dbUrl).toBe(`postgres://postgres@127.0.0.1:${actual.pgPort}/app?sslmode=disable`);
  expect(actual.composeFile).toBe(join(right, "docker-compose.yaml"));
  expect(actual.envFiles).toBeUndefined();
  expect(actual.profiles).toBeUndefined();
});

test("Hum's lifecycle command waits for cleanup on both process-group and direct SIGTERM", async () => {
  const bin = join(fixture, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "mise"),
    `#!/usr/bin/env bash
set -eu
case "$*" in
  *server:compose:wait) exit 0 ;;
  *server:compose:logs) echo ready; exec sleep 30 ;;
  *server:compose:services:down) sleep 0.1; printf done > "$LIFECYCLE_MARKER" ;;
  *) exit 64 ;;
esac
`,
    { mode: 0o755 },
  );
  const manifest = Bun.YAML.parse(readFileSync(join(rootDir, "hum.yaml"), "utf8")) as {
    processes: { services: { argv: string[] } };
  };
  const [command, ...args] = manifest.processes.services.argv;
  if (!command) throw new Error("Missing hum services argv command");

  for (const mode of ["group", "direct"] as const) {
    const marker = join(fixture, `cleanup-${mode}`);
    const child = spawn(command, args, {
      cwd: rootDir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LIFECYCLE_MARKER: marker },
    });
    const pid = child.pid;
    const stdout = child.stdout;
    if (!pid || !stdout) throw new Error("Failed to spawn lifecycle process");
    const exited = once(child, "exit");
    const killGroup = () => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    const timeout = setTimeout(killGroup, 3000);
    try {
      await Promise.race([
        once(stdout, "data"),
        exited.then(() => {
          throw new Error(`Lifecycle command (${mode}) exited before readiness`);
        }),
      ]);
      process.kill(mode === "group" ? -pid : pid, "SIGTERM");
      const [code, signal] = await exited;
      expect(signal).toBeNull();
      expect(code).toBe(143);
      expect(readFileSync(marker, "utf8")).toBe("done");
    } finally {
      clearTimeout(timeout);
      killGroup();
    }
  }
});

test("the example server fails on occupied or invalid ports rather than picking another", async () => {
  expect(() => parsePort("")).toThrow();
  expect(() => parsePort("0")).toThrow();
  expect(() => parsePort("99999")).toThrow();
  expect(parsePort("3000")).toBe(3000);

  const occupied = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("occupied"),
  });
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, "dev-server.ts")], {
    env: { ...process.env, APP_PORT: String(occupied.port) },
    stdout: "ignore",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => child.kill(), 3000);
  try {
    const output = await new Response(child.stderr).text();
    expect(await child.exited).not.toBe(0);
    expect(output).toContain("EADDRINUSE");
    expect(output).toContain(String(occupied.port));
  } finally {
    clearTimeout(timeout);
    child.kill();
    occupied.stop(true);
  }
});

test("readiness rejects missing, exited, unhealthy, and partially healthy services", () => {
  expect(servicesReady([], [])).toBe(false);
  expect(servicesReady(["db"], [])).toBe(false);
  expect(servicesReady(["db"], [{ Service: "db", State: "running" }])).toBe(false);
  expect(servicesReady(["db"], [{ Service: "db", State: "exited" }])).toBe(false);
  expect(servicesReady(["db"], [{ Service: "db", State: "running", Health: "starting" }])).toBe(
    false,
  );
  expect(
    servicesReady(
      ["db"],
      [
        { Service: "db", State: "running", Health: "healthy" },
        { Service: "db", State: "running", Health: "unhealthy" },
      ],
    ),
  ).toBe(false);
  expect(
    servicesReady(
      ["db", "web"],
      [
        { Service: "db", State: "running", Health: "healthy" },
        { Service: "web", State: "running", Health: "healthy" },
      ],
    ),
  ).toBe(true);
});

test("optional broker route writes atomically, cleans up only itself, and rejects unsafe IDs", () => {
  const brokerDir = join(fixture, "broker");
  mkdirSync(join(brokerDir, "config"), { recursive: true });
  const otherRoute = join(brokerDir, "config", "other-project.yaml");
  writeFileSync(otherRoute, "http: {}\n");

  expect(brokerRouteStatus(brokerDir, "project-abc123").routeActive).toBe(false);
  const routePath = enableBrokerRoute({
    brokerDir,
    envId: "project-abc123",
    appHost: "app-abc123.local.example.test",
    appPort: 24100,
  });
  expect(existsSync(routePath)).toBe(true);
  expect(readFileSync(routePath, "utf8")).toBe(
    renderRouteYaml({
      envId: "project-abc123",
      appHost: "app-abc123.local.example.test",
      appPort: 24100,
    }),
  );
  expect(brokerRouteStatus(brokerDir, "project-abc123").routeActive).toBe(true);
  expect(disableBrokerRoute(brokerDir, "project-abc123")).toBe(true);
  expect(existsSync(routePath)).toBe(false);
  expect(existsSync(otherRoute)).toBe(true);
  expect(disableBrokerRoute(brokerDir, "project-abc123")).toBe(false);
  expect(() =>
    enableBrokerRoute({
      brokerDir,
      envId: "../escape",
      appHost: "app.local.example.test",
      appPort: 3000,
    }),
  ).toThrow();
});

test("commit-msg hook enforces Conventional Commits and body spacing", () => {
  const hook = resolve(import.meta.dir, "check-commit-message");
  const check = (msg: string) => {
    const file = join(fixture, "commit-msg.txt");
    writeFileSync(file, msg);
    return spawnSync(hook, [file], { encoding: "utf8" }).status;
  };
  expect(check("feat(worktree): add broker route helper\n")).toBe(0);
  expect(check("fix!: reject empty APP_PORT\n\nDetails here.\n")).toBe(0);
  expect(check("Merge branch 'main' into feat/x\n")).toBe(0);
  expect(check('Revert "feat: add x"\n')).toBe(0);
  expect(check("bad commit message\n")).not.toBe(0);
  expect(check("feat: trailing period.\n")).not.toBe(0);
  expect(check("feat: missing blank line\nBody line\n")).not.toBe(0);
});
