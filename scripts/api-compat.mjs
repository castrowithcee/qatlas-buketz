// Fails when the API of this checkout breaks the one of the last release tag, compared with oasdiff.
// Usage: node scripts/api-compat.mjs [--self-test], in the repository root with all tags fetched.
// OASDIFF names the binary, "oasdiff" from the PATH without it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readExceptions } from "./compat-exceptions.mjs";

const root = process.cwd();
const here = fileURLToPath(new URL(".", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "api-compat-"));

const run = (command, args, cwd = root) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });

/** The breaking changes between two description files, without the accepted ones. */
function breaking(base, revision, exceptions) {
  const ignore = join(work, "ignore.txt");
  writeFileSync(
    ignore,
    exceptions.map((e) => `${e.operation} ${e.change}\n`).join(""),
  );
  const { status, stdout, stderr, error } = spawnSync(
    process.env.OASDIFF || "oasdiff",
    [
      "breaking",
      base,
      revision,
      "--fail-on",
      "WARN",
      "--severity-levels",
      join(here, "api-compat-levels.txt"),
      "--err-ignore",
      ignore,
      "--warn-ignore",
      ignore,
      "--format",
      "json",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // 1 means findings, everything else but 0 means that nothing was compared.
  if (error || (status !== 0 && status !== 1)) {
    throw new Error(`oasdiff failed (${status}): ${error ?? stderr}`);
  }
  const output = JSON.parse(stdout.trim() || "[]") ?? [];
  const changes = Array.isArray(output) ? output : (output.changes ?? []);
  assert.equal(status === 1, changes.length > 0, `oasdiff: ${stdout}`);
  return changes.map((c) => ({
    id: c.id,
    operation: c.operation ? `${c.operation} ${c.path}` : "components",
    change: c.text,
  }));
}

function describe(tree) {
  const out = join(work, "current.json");
  run(process.execPath, [join(here, "openapi.mjs"), out], tree);
  return out;
}

function check() {
  const exceptions = readExceptions(root).api;
  // The suffix setting sorts v1.0.0-rc.1 before v1.0.0.
  const [tag] = run("git", [
    "-c",
    "versionsort.suffix=-",
    "tag",
    "--list",
    "v*",
    "--sort=-version:refname",
  ]).split("\n");
  if (!tag) throw new Error("No release tag found, run: git fetch --tags");
  if (!run("git", ["ls-tree", "--name-only", tag, "--", "src/app/api/v1"])) {
    console.log(`${tag} has no API under /api/v1 yet, nothing to compare.`);
    return;
  }

  const released = join(work, "released");
  const base = join(work, "released.json");
  run("git", ["worktree", "add", "--detach", released, tag]);
  try {
    run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], released);
    // The generator of the release knows its own tree; releases without one take this one.
    const own = join(released, "scripts/openapi.mjs");
    const generator = existsSync(own) ? own : join(here, "openapi.mjs");
    run(process.execPath, [generator, base], released);
  } finally {
    run("git", ["worktree", "remove", "--force", released]);
  }

  const changes = breaking(base, describe(root), exceptions);
  if (changes.length === 0) {
    console.log(`The API breaks nothing of ${tag}.`);
    return;
  }
  console.error(`The API breaks ${tag}:`);
  for (const c of changes) console.error(`- ${c.operation}: ${c.change}`);
  console.error(
    "\nKeep the change compatible. Before v1, a deliberate break goes into tests/compat/exceptions.json:",
  );
  console.error(
    JSON.stringify(
      changes.map(({ operation, change }) => ({
        operation,
        change,
        reason: "",
      })),
      null,
      2,
    ),
  );
  process.exitCode = 1;
}

// A description of its own, so that changes of the real API do not break the self test.
function sample() {
  const object = (properties, required) => ({
    type: "object",
    properties,
    required,
    // As in the real description. oasdiff judges closed objects more strictly.
    additionalProperties: false,
  });
  const json = (schema) => ({ content: { "application/json": { schema } } });
  const ok = (schema) => ({ 200: { description: "Success", ...json(schema) } });
  const id = {
    name: "id",
    in: "path",
    required: true,
    schema: { type: "string" },
  };
  return {
    openapi: "3.1.0",
    info: { title: "Self test", version: "1.0.0" },
    paths: {
      "/things": {
        get: {
          parameters: [
            { name: "filter", in: "query", schema: { type: "string" } },
          ],
          responses: ok(
            object(
              {
                name: { type: "string" },
                state: { type: "string", enum: ["open", "done"] },
                note: { type: "string" },
              },
              ["name", "state"],
            ),
          ),
        },
        post: {
          requestBody: {
            required: true,
            ...json(
              object(
                {
                  title: { type: "string" },
                  color: { type: "string", enum: ["red", "blue"] },
                  size: { type: "number" },
                },
                ["title"],
              ),
            ),
          },
          responses: ok(object({ name: { type: "string" } }, ["name"])),
        },
      },
      "/things/{id}": {
        delete: {
          parameters: [id],
          responses: { 204: { description: "Success" } },
        },
      },
    },
  };
}

function selfTest() {
  const file = (name, document) => {
    const path = join(work, name);
    writeFileSync(path, JSON.stringify(document));
    return path;
  };
  const base = file("base.json", sample());
  const changed = (edit, exceptions = []) => {
    const document = sample();
    const get = document.paths["/things"].get;
    const post = document.paths["/things"].post;
    edit({
      paths: document.paths,
      query: get.parameters,
      response: get.responses[200].content["application/json"].schema,
      request: post.requestBody.content["application/json"].schema,
    });
    return breaking(base, file("changed.json", document), exceptions);
  };

  const red = {
    "a removed path": [
      "api-path-removed-without-deprecation",
      (d) => delete d.paths["/things/{id}"],
    ],
    "a removed optional response field": [
      "response-optional-property-removed",
      (d) => delete d.response.properties.note,
    ],
    "a removed required response field": [
      "response-required-property-removed",
      (d) => {
        delete d.response.properties.name;
        d.response.required = ["state"];
      },
    ],
    "a removed request field": [
      "request-property-removed",
      (d) => delete d.request.properties.size,
    ],
    "a removed query parameter": [
      "request-parameter-removed",
      (d) => d.query.pop(),
    ],
    "a renamed response value": [
      "response-property-enum-value-removed",
      (d) => (d.response.properties.state.enum = ["open", "closed"]),
    ],
    "a removed response value": [
      "response-property-enum-value-removed",
      (d) => (d.response.properties.state.enum = ["open"]),
    ],
    "a removed request value": [
      "request-property-enum-value-removed",
      (d) => (d.request.properties.color.enum = ["red"]),
    ],
    "a field that became required": [
      "request-property-became-required",
      (d) => d.request.required.push("color"),
    ],
    "a new required field": [
      "new-required-request-property",
      (d) => {
        d.request.properties.owner = { type: "string" };
        d.request.required.push("owner");
      },
    ],
    "a new required parameter": [
      "new-required-request-parameter",
      (d) =>
        d.query.push({
          name: "owner",
          in: "query",
          required: true,
          schema: { type: "string" },
        }),
    ],
    "a narrowed type": [
      "request-property-type-changed",
      (d) => (d.request.properties.size.type = "integer"),
    ],
  };
  for (const [name, [id, edit]] of Object.entries(red)) {
    const found = changed(edit);
    assert.ok(
      found.some((c) => c.id === id),
      `${name} must fail with ${id}, got ${JSON.stringify(found)}`,
    );
    for (const c of found) {
      console.log(`red, ${name}: ${c.operation}: ${c.change}`);
    }
  }

  const green = {
    "no change": () => {},
    "a new optional request field": (d) =>
      (d.request.properties.owner = { type: "string" }),
    "a new optional response field": (d) =>
      (d.response.properties.owner = { type: "string" }),
    "a new response value": (d) =>
      d.response.properties.state.enum.push("blocked"),
    "a new required response field": (d) => {
      d.response.properties.owner = { type: "string" };
      d.response.required.push("owner");
    },
    "a new path": (d) =>
      (d.paths["/others"] = {
        get: { responses: { 204: { description: "Success" } } },
      }),
  };
  for (const [name, edit] of Object.entries(green)) {
    assert.deepEqual(changed(edit), [], `${name} must pass`);
    console.log(`green: ${name}`);
  }

  // An exception accepts exactly the break it names, at both levels oasdiff knows.
  for (const name of [
    "a removed optional response field",
    "a removed query parameter",
  ]) {
    const [, edit] = red[name];
    const accepted = changed(edit).map((c) => ({ ...c, reason: "self test" }));
    assert.deepEqual(changed(edit, accepted), [], `${name} is accepted`);
    const other = changed((d) => {
      edit(d);
      delete d.paths["/things/{id}"];
    }, accepted);
    assert.deepEqual(
      other.map((c) => c.id),
      ["api-path-removed-without-deprecation"],
    );
    console.log(`accepted by exception: ${name}`);
  }

  // The real description: oasdiff reads it and misses no path.
  const current = describe(root);
  assert.deepEqual(breaking(current, current, []), []);
  const fewer = JSON.parse(readFileSync(current, "utf8"));
  delete fewer.paths[Object.keys(fewer.paths)[0]];
  assert.notDeepEqual(breaking(current, file("fewer.json", fewer), []), []);
  console.log("The description of this checkout is compared.");
}

try {
  if (process.argv.includes("--self-test")) selfTest();
  else check();
} finally {
  rmSync(work, { recursive: true, force: true });
}
