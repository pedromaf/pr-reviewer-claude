import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase } from "../src/db/database.ts";
import { createConnection, createRepository } from "../src/db/store.ts";
import { composeArguments, composeProblems, dockerEnvironment, projectName, type Compose } from "../src/environment/compose.ts";
import { readJUnit, regressions } from "../src/environment/junit.ts";
import { getEnvironment, readEnvironmentInput, saveEnvironment } from "../src/environment/store.ts";
import { createApi } from "../src/server/api.ts";
import { Poller } from "../src/service/poller.ts";

const NOW = "2026-12-02T12:00:00.000Z";
const compose: Compose = { project: "prr-1-2", file: "C:/data/author/1/app/compose.yml", checkout: "C:/data/author/1/app/work" };

const resolved = (tests: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  name: "prr-1-2",
  services: {
    tests: {
      image: "node:20",
      volumes: [
        { type: "bind", source: "C:\\data\\author\\1\\app\\work", target: "/work", bind: {} },
        { type: "volume", source: "deps", target: "/work/node_modules", volume: {} },
      ],
      ...tests,
    },
    db: { image: "mysql:8" },
  },
  volumes: { deps: { name: "prr-1-2_deps" } },
  ...extra,
});

describe("composeProblems", () => {
  it("accepts an environment that only mounts the agent's checkout and keeps to its own project", () => {
    expect(composeProblems("services: {}", resolved({}), compose, "tests")).toEqual([]);
  });

  it("refuses anything that would reach this machine or another project", () => {
    const problems = composeProblems(
      "services:\n  tests:\n    env_file: .env\n",
      resolved(
        {
          privileged: true,
          container_name: "fixed",
          network_mode: "host",
          ports: [{ target: 80, published: "8080" }],
          build: { context: "C:/Users/me" },
          cap_add: ["SYS_ADMIN"],
          volumes: [
            { type: "bind", source: "C:/Users/me", target: "/host" },
            { type: "bind", source: "//var/run/docker.sock", target: "/var/run/docker.sock" },
          ],
        },
        {
          volumes: { data: { name: "someone-else_mysql-data", external: true } },
          networks: { shared: { name: "other_default", driver_opts: { o: "bind" } } },
        },
      ),
      compose,
      "tests",
    );

    for (const expected of [
      /env_file/,
      /tests: privileged/,
      /tests: container_name/,
      /tests: network_mode host/,
      /tests: published ports/,
      /tests: build/,
      /tests: cap_add/,
      /mounts C:\/Users\/me/,
      /Docker socket/,
      /volume data: external/,
      /volume data: its name must stay/,
      /network shared: driver_opts/,
    ]) {
      expect(problems.some((problem) => expected.test(problem)), String(expected)).toBe(true);
    }
  });

  it("names the test service that is missing", () => {
    expect(composeProblems("", resolved({}), compose, "unit")).toEqual(['there is no service named "unit"']);
  });
});

describe("running docker for the agent", () => {
  it("gives docker a clean environment with only the checkout added", () => {
    const env = dockerEnvironment({ PATH: "p", GITHUB_TOKEN: "secret", ANTHROPIC_API_KEY: "k", USERPROFILE: "u" }, "C:/work");
    expect(env).toEqual({ PATH: "p", USERPROFILE: "u", AGENT_CHECKOUT: "C:/work" });
  });

  it("always names the agent's own project", () => {
    expect(projectName(3, 9)).toBe("prr-3-9");
    expect(composeArguments(compose, "config")).toEqual(["compose", "-p", "prr-1-2", "-f", compose.file, "config"]);
  });
});

describe("JUnit", () => {
  const before = `<testsuites><testsuite name="a">
    <testcase classname="search" name="finds &quot;x&quot;"><failure message="no"/></testcase>
    <testcase classname="search" name="is empty"/>
  </testsuite></testsuites>`;
  const after = `<testsuites><testsuite name="a">
    <testcase classname="search" name="finds &quot;x&quot;"><failure/></testcase>
    <testcase classname="search" name="is empty"><error/></testcase>
    <testcase file="app.test.ts" name="boots"></testcase>
  </testsuite></testsuites>`;

  it("lists the failing tests and tells a regression from a failure that was already there", () => {
    expect(readJUnit(before)).toEqual({ total: 2, failing: ['search › finds "x"'] });
    expect(readJUnit(after).total).toBe(3);
    expect(regressions(readJUnit(before).failing, readJUnit(after).failing)).toEqual(["search › is empty"]);
  });
});

describe("environment input", () => {
  const valid = { compose: "services: {}", service: "tests", testCommand: "npm test", setupTriggers: [" package-lock.json ", ""], commitName: " Me ", commitEmail: "me@example.test" };

  it("keeps what was typed and trims the lists", () => {
    expect(readEnvironmentInput(valid)).toMatchObject({ service: "tests", setupCommand: null, setupTriggers: ["package-lock.json"], junitPath: null, commitName: "Me" });
  });

  it("asks for the commit identity of the repository", () => {
    expect(readEnvironmentInput({ ...valid, commitName: "" })).toMatch(/commitName/);
    expect(readEnvironmentInput({ ...valid, commitName: "Me <x>" })).toMatch(/commitName/);
    expect(readEnvironmentInput({ ...valid, commitEmail: "not an address" })).toMatch(/commitEmail/);
  });

  it("refuses a missing field or a report path outside the checkout", () => {
    expect(readEnvironmentInput({ ...valid, testCommand: " " })).toMatch(/testCommand/);
    expect(readEnvironmentInput({ ...valid, junitPath: "../junit.xml" })).toMatch(/inside the checkout/);
    expect(readEnvironmentInput({ ...valid, junitPath: "C:/junit.xml" })).toMatch(/inside the checkout/);
  });
});

describe("environment routes", () => {
  let dataDir = "";
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  function build(config: unknown) {
    dataDir = mkdtempSync(join(tmpdir(), "prr-environment-"));
    const db = openDatabase(":memory:");
    const connectionId = createConnection(
      db,
      { provider: "bitbucket", host: "h", workspace: "w", label: "l", identityRef: "me", identityName: "Me", token: "t" },
      NOW,
    );
    const repositoryId = createRepository(db, { connectionId, name: "app" }, NOW);
    const app = createApi({
      db,
      config: { dataDir, port: 4319 },
      poller: new Poller(db, { dataDir, refresh: async () => [] }),
      composeResolver: async (target) => ({
        config: JSON.parse(JSON.stringify(config).replaceAll("CHECKOUT", target.checkout.replaceAll("\\", "/"))) as unknown,
        error: null,
      }),
    });
    return { app, db, repositoryId };
  }

  const body = { compose: "services:\n  tests:\n    image: node:20\n", service: "tests", testCommand: "npm test", commitName: "Me", commitEmail: "me@example.test" };
  const put = (app: ReturnType<typeof build>["app"], id: number, payload: unknown) =>
    app.request(`/repositories/${id}/environment`, { method: "PUT", body: JSON.stringify(payload), headers: { "content-type": "application/json" } });

  it("saves an environment that passes the checks", async () => {
    const { app, db, repositoryId } = build({ services: { tests: { image: "node:20", volumes: [{ type: "bind", source: "CHECKOUT", target: "/work" }] } } });

    const response = await put(app, repositoryId, body);

    expect(response.status).toBe(200);
    expect(getEnvironment(db, repositoryId)).toMatchObject({ service: "tests", testCommand: "npm test", commitEmail: "me@example.test" });
  });

  it("explains why an environment was refused, and keeps the one before", async () => {
    const { app, db, repositoryId } = build({ services: { tests: { image: "node:20", ports: [{ published: "80" }] } } });
    saveEnvironment(db, repositoryId, { ...body, setupCommand: null, setupTriggers: [], focusedCommand: null, junitPath: null, instructions: null }, NOW);

    const response = await put(app, repositoryId, { ...body, testCommand: "npm run test:ci" });

    expect(response.status).toBe(422);
    expect(((await response.json()) as { problems: string[] }).problems).toEqual([
      "tests: published ports are not allowed; nothing should listen on this machine",
    ]);
    expect(getEnvironment(db, repositoryId)?.testCommand).toBe("npm test");
  });
});
