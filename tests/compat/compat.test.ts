/**
 * Every published version of a format stays readable: one sample per format and version, which
 * no later change may alter. The API is compared by scripts/api-compat.mjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import { workflowOfRule } from "@/lib/automations/as-workflow";
import { appViewsSchema, APP_FORMAT_VERSION, readApp } from "@/lib/apps/format";
import { PAGE_ARCHIVE_FORMAT_VERSION } from "@/lib/export/page-format";
import { WORKSPACE_EXPORT_FORMAT_VERSION } from "@/lib/export/workspace-format";
import { cutEntries, parsePart } from "@/lib/import/bases/cut";
import {
  BASE_FORMAT,
  BASE_FORMAT_VERSION,
  baseExportSchema,
  baseFormatSchema,
  collectLeftOut,
  entrySchema,
  structureSchema,
} from "@/lib/import/bases/format";
import { OWN_CSV_MARKER } from "@/lib/import/own-csv";
import { withCurrentName } from "@/lib/former-name";
import { analyzeCsv, convertCsv, type CsvOptions } from "@/lib/import/columns";
import { decodeCsv } from "@/lib/import/csv";
import { IMPORT_FORMAT_VERSION, importFormatSchema } from "@/lib/import/format";
import { readManifest } from "@/lib/import/pages/archive-manifest";
import { markdownToPage } from "@/lib/pages/format/read";
import { MARKS, NODES } from "@/lib/pages/format/schema";
import { FORMAT_VERSION, type Page } from "@/lib/pages/format/types";
import { checkPage } from "@/lib/pages/format/validate";
import { pageToMarkdown } from "@/lib/pages/format/write";
import {
  readParts,
  TEMPLATE_FORMAT_VERSION,
  toRow,
  type PartRule,
  type PartRow,
} from "@/lib/templates/parts";
import {
  AUTOMATION_EVENT,
  BASE_WEBHOOK_EVENTS,
  TEST_EVENT,
  WEBHOOK_EVENTS,
  WEBHOOK_PAYLOAD_VERSION,
} from "@/lib/webhooks/rules";
import { WORKFLOW_DIRECTORY } from "@/lib/workflows/areas";
import { checkWorkflow } from "@/lib/workflows/check";
import { readWorkflow, WORKFLOW_FORMAT_VERSION } from "@/lib/workflows/schema";
import {
  parseExceptions,
  readExceptions,
} from "../../scripts/compat-exceptions.mjs";
import { missingFields } from "./shape";

const root = fileURLToPath(new URL("../..", import.meta.url));

type Format = {
  /** The constant that carries the version, a new one in src needs an entry here. */
  constant: string;
  version: number;
  extension: string;
  read: (sample: Buffer, version: number) => void;
};

/** By directory under tests/compat. */
const FORMATS: Record<string, Format> = {
  "import-json": {
    constant: "IMPORT_FORMAT_VERSION",
    version: IMPORT_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const file = JSON.parse(sample.toString());
      expect(file.formatVersion).toBe(version);
      expect(importFormatSchema.parse(file)).toEqual(file);
    },
  },
  "import-base": {
    constant: "BASE_FORMAT_VERSION",
    version: BASE_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const file = JSON.parse(sample.toString());
      expect(file.formatVersion).toBe(version);
      // The samples are from before the app got its name, the import reads them under the one of today.
      const read = withCurrentName(file);
      expect(read.format).toBe(BASE_FORMAT);
      expect(baseFormatSchema.parse(read)).toEqual(read);
    },
  },
  "import-csv": {
    constant: "OWN_CSV_MARKER",
    version: Number(/CSV (\d+)\)$/.exec(OWN_CSV_MARKER)?.[1]),
    extension: "csv",
    read: readCsvSample,
  },
  blocks: {
    constant: "FORMAT_VERSION",
    version: FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const page = JSON.parse(sample.toString()) as Page;
      expect(page.formatVersion).toBe(version);
      expect(checkPage(page)).toMatchObject({ ok: true });
      // A removed type would pass as an unknown one, so each has to be known still.
      const unknown: string[] = [];
      JSON.stringify(page, (key, value) => {
        if (key === "content" || key === "marks") {
          const known = key === "marks" ? MARKS : NODES;
          for (const { type } of value as { type: string }[]) {
            if (type !== "text" && !known.has(type)) unknown.push(type);
          }
        }
        return value;
      });
      expect(unknown).toEqual([]);
      expect(markdownToPage(pageToMarkdown(page)).ok).toBe(true);
    },
  },
  // A published app with its copies of views, as the database keeps them.
  apps: {
    constant: "APP_FORMAT_VERSION",
    version: APP_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const { app, views } = JSON.parse(sample.toString());
      expect(app.version).toBe(version);
      const read = readApp(app);
      expect(read).toMatchObject({ ok: true });
      if (version === APP_FORMAT_VERSION) {
        expect(read).toEqual({ ok: true, app });
      }
      expect(appViewsSchema.parse(views)).toMatchObject(views);
    },
  },
  // Nothing in the app reads it. Members may be added, but none may go away or change its type.
  "workspace-export": {
    constant: "WORKSPACE_EXPORT_FORMAT_VERSION",
    version: WORKSPACE_EXPORT_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const file = JSON.parse(sample.toString());
      expect(file.formatVersion).toBe(version);
      const schema = z.toJSONSchema(workspaceExportSchema, {
        override: ({ jsonSchema }) => {
          delete jsonSchema.required;
          if (jsonSchema.properties) jsonSchema.additionalProperties ??= false;
        },
      });
      const ajv = new Ajv2020({ strict: false, validateFormats: false });
      const read = withCurrentName(file);
      for (const base of read.bases) {
        base.document &&= withCurrentName(base.document);
      }
      expect(ajv.validate(schema, read), ajv.errorsText()).toBe(true);
    },
  },
  // The parts of a template, as the database keeps them. Their pages are blocks, also of an older version.
  templates: {
    constant: "TEMPLATE_FORMAT_VERSION",
    version: TEMPLATE_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const { format, parts: stored } = JSON.parse(sample.toString());
      expect(format).toBe(version);
      const rows = stored.map(
        (row: { content: unknown; symbolImage: string | null }): PartRow => ({
          ...(row as unknown as PartRow),
          content: JSON.stringify(row.content),
          symbolImage: row.symbolImage
            ? Buffer.from(row.symbolImage, "base64")
            : null,
        }),
      );
      const parts = readParts(format, rows)!;
      expect(parts.map(({ kind }) => kind)).toEqual([
        ...["page", "page", "board", "project", "task", "task", "base"],
        ...["base_app", "base_entries", "base_entries"],
      ]);
      for (const part of parts) {
        if (part.kind === "page") {
          expect(checkPage(part.page)).toMatchObject({ ok: true });
        }
        const stored = rows.find(({ id }: PartRow) => id === part.id);
        if (version < 2 && part.kind === "project") {
          const { catalogs, ...place } = JSON.parse(stored.content);
          const lists = null;
          stored.content = JSON.stringify({
            ...place,
            catalogs: { lists, ...catalogs },
          });
        }
        if (version < 3 && ["project", "base"].includes(part.kind)) {
          // With the rules as workflows.
          const content = JSON.parse(stored.content);
          const owner = content.project ?? content;
          const { rules, ...rest } = owner;
          const workflows = rules.map(
            ({ trigger, action, ...rule }: PartRule) => ({
              ...{ ...rule, name: "", draft: null },
              published: workflowOfRule({ trigger, action }),
            }),
          );
          stored.content = JSON.stringify(
            content.project
              ? { ...content, project: { ...rest, workflows } }
              : { ...rest, workflows },
          );
        }
        // Whatever the order of its keys.
        const parsed = (row: PartRow) => ({
          ...row,
          content: JSON.parse(row.content) as unknown,
        });
        // Saved anew, the content has the version of today.
        expect(parsed(toRow(part))).toEqual({
          ...parsed(stored),
          format: expect.any(Number),
        });
      }
    },
  },
  // The manifest. The contents beside it are blocks.
  "page-archive": {
    constant: "PAGE_ARCHIVE_FORMAT_VERSION",
    version: PAGE_ARCHIVE_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const manifest = JSON.parse(sample.toString());
      expect(manifest.formatVersion).toBe(version);
      expect(readManifest(sample)).toEqual({
        status: "ok",
        manifest: withCurrentName(manifest),
      });
    },
  },
  // A workflow, as the database keeps it.
  workflows: {
    constant: "WORKFLOW_FORMAT_VERSION",
    version: WORKFLOW_FORMAT_VERSION,
    extension: "json",
    read(sample, version) {
      const workflow = JSON.parse(sample.toString());
      expect(workflow.version).toBe(version);
      const read = readWorkflow(workflow);
      expect(read).toEqual({ ok: true, workflow });
      expect(
        read.ok && checkWorkflow(read.workflow, "project", WORKFLOW_DIRECTORY),
      ).toEqual([]);
    },
  },
  // The database writes the payload, the integration tests compare a delivered one with these.
  webhooks: {
    constant: "WEBHOOK_PAYLOAD_VERSION",
    version: WEBHOOK_PAYLOAD_VERSION,
    extension: "json",
    read(sample, version) {
      const messages = JSON.parse(sample.toString()) as {
        version: number;
        type: string;
      }[];
      expect(messages).not.toEqual([]);
      for (const message of messages) {
        expect(message.version).toBe(version);
        expect([...WEBHOOK_EVENTS, TEST_EVENT]).toContain(message.type);
      }
    },
  },
};

function readCsvSample(sample: Buffer) {
  const text = decodeCsv(sample);
  const { delimiter, columns } = analyzeCsv(text);
  const column = (name: string) =>
    columns.find((entry) => entry.name === name)!.column;
  // The marker is what the import recognises a file of Qatlas One by.
  expect(columns[0]!.suggestion).toBe("originId");
  const to = (name: string, target: string, type?: string) => ({
    column: column(name),
    to: target,
    ...(type && { type }),
  });
  const { file, csv } = convertCsv(
    text,
    {
      source: "beispiel",
      delimiter,
      columns: [
        { column: 1, to: "originId" },
        to("Titel", "title"),
        to("Beschreibung", "description"),
        to("Status", "status"),
        to("Typ", "type"),
        to("Priorität", "priority"),
        to("Etiketten", "labels"),
        to("Zuständig", "assignee"),
        to("Geplant", "planned"),
        to("Fällig", "deadline"),
        to("Meilenstein", "milestone"),
        to("Hauptaufgabe", "parent"),
        to("Blockiert von", "blockedBy"),
        to("Aufwand", "customField", "number"),
        to("Bereiche", "customField", "list"),
        to("Geprüft", "customField", "boolean"),
      ],
      dateFormat: "yyyy-mm-dd",
      listSeparator: ",",
      decimalSeparator: ".",
      priorityValues: [],
      booleanValues: [],
    } as CsvOptions,
    () => "x",
  );
  expect(csv.skipped).toEqual([]);
  expect(file.tasks).toMatchObject([
    {
      id: "beispiel-1",
      title: "Hochbeet bauen",
      description: 'Holz besorgen\n- Lärche\n- "Schrauben"; 40 Stück',
      status: "Offen",
      type: "Aufgabe",
      priority: "high",
      labels: ["Garten", "Herbst"],
      assignee: "Erika Beispiel",
      planned: { date: "2026-03-01" },
      deadline: { at: "2026-03-15T09:00:00.000Z", timeZone: "Europe/Berlin" },
      milestone: true,
      customFields: [
        { name: "Aufwand", value: 2.5 },
        { name: "Bereiche", value: ["Beet, Nord", "Schuppen"] },
        { name: "Geprüft", value: false },
      ],
    },
    {
      id: "beispiel-2",
      title: "=Erde einfüllen",
      parent: "beispiel-1",
      blockedBy: ["beispiel-1"],
    },
  ]);
}

/** The samples that a format with its version lacks. */
const missingSamples = (
  formats: Record<string, Pick<Format, "version" | "extension">>,
  exists: (file: string) => boolean,
) =>
  Object.entries(formats).flatMap(([name, { version, extension }]) =>
    Array.from(
      { length: version },
      (_, i) => `tests/compat/${name}/v${i + 1}.${extension}`,
    ).filter((file) => !exists(file)),
  );

/** The published samples that are gone or differ. */
const altered = (
  published: string[],
  same: (file: string) => boolean,
  accepted: { sample: string }[],
) =>
  published.filter(
    (file) => !same(file) && !accepted.some(({ sample }) => sample === file),
  );

const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
const exceptions = readExceptions(root);

describe("samples of the formats", () => {
  it("exist for every version of every format", () => {
    expect(
      missingSamples(FORMATS, (file) => existsSync(`${root}/${file}`)),
    ).toEqual([]);
  });

  it("have a format for every version constant and directory", () => {
    const constants = readdirSync(`${root}/src`, {
      recursive: true,
      encoding: "utf8",
    })
      .filter((file) => /(?<!\.test)\.tsx?$/.test(file))
      .flatMap((file) =>
        Array.from(
          readFileSync(`${root}/src/${file}`, "utf8").matchAll(
            /export const (\w*(?:FORMAT_VERSION|PAYLOAD_VERSION|CSV_MARKER))\b/g,
          ),
          (match) => match[1]!,
        ),
      );
    expect(constants.sort()).toEqual(
      Object.values(FORMATS)
        .map(({ constant }) => constant)
        .sort(),
    );
    const directories = readdirSync(`${root}/tests/compat`, {
      withFileTypes: true,
    }).filter((entry) => entry.isDirectory());
    expect(directories.map(({ name }) => name).sort()).toEqual(
      Object.keys(FORMATS).sort(),
    );
  });

  const samples = Object.entries(FORMATS).flatMap(([name, format]) =>
    Array.from({ length: format.version }, (_, i) => ({
      file: `tests/compat/${name}/v${i + 1}.${format.extension}`,
      version: i + 1,
      read: format.read,
    })),
  );
  it.each(
    samples.filter(
      ({ file }) => !exceptions.samples.some(({ sample }) => sample === file),
    ),
  )("$file is still read", ({ file, version, read }) => {
    read(readFileSync(`${root}/${file}`), version);
  });

  it("are as the last release published them", () => {
    // The suffix setting sorts v1.0.0-rc.1 before v1.0.0.
    const [tag] = git(
      "-c",
      "versionsort.suffix=-",
      "tag",
      "--list",
      "v*",
      "--sort=-version:refname",
    )
      .toString()
      .split("\n");
    expect(tag, "no release tag found, run: git fetch --tags").toBeTruthy();
    const published = git(
      "ls-tree",
      "-r",
      "-z",
      "--name-only",
      tag!,
      "--",
      "tests/compat",
    )
      .toString()
      .split("\0")
      // Samples lie in the directories of their formats.
      .filter((file) => file.split("/").length > 3);
    const same = (file: string) =>
      existsSync(`${root}/${file}`) &&
      git("show", `${tag}:${file}`).equals(readFileSync(`${root}/${file}`));
    expect(altered(published, same, exceptions.samples)).toEqual([]);
  });

  it("notice a raised version, a new format and an altered sample", () => {
    const exists = (file: string) => file.endsWith("v1.json");
    expect(
      missingSamples({ a: { version: 2, extension: "json" } }, exists),
    ).toEqual(["tests/compat/a/v2.json"]);
    expect(
      missingSamples({ b: { version: 1, extension: "csv" } }, exists),
    ).toEqual(["tests/compat/b/v1.csv"]);
    const published = ["a/v1", "a/v2"];
    const same = (file: string) => file === "a/v1";
    expect(altered(published, same, [])).toEqual(["a/v2"]);
    expect(altered(published, same, [{ sample: "a/v2" }])).toEqual([]);
  });
});

describe("the export of a workspace with lists of statuses and types", () => {
  it("is still read", () => {
    const name = `lists-v${WORKSPACE_EXPORT_FORMAT_VERSION}.json`;
    FORMATS["workspace-export"]!.read(
      readFileSync(`${root}/tests/compat/workspace-export/${name}`),
      WORKSPACE_EXPORT_FORMAT_VERSION,
    );
  });
});

describe("the file of a base", () => {
  it("as an export writes it is still read, and known in all its parts", () => {
    const name = `export-v${BASE_FORMAT_VERSION}.json`;
    const sample = readFileSync(`${root}/tests/compat/import-base/${name}`);
    const file = withCurrentName(JSON.parse(sample.toString()));
    expect(file.formatVersion).toBe(BASE_FORMAT_VERSION);
    expect(baseExportSchema.parse(file)).toEqual(file);
    expect(baseFormatSchema.parse(file)).toEqual(file);

    // The way of the import, which has no use for some of it.
    const { rest, entries, leftOut } = cutEntries(sample);
    expect(leftOut).toEqual(["tables.comments", "apps"]);
    const names = { unknown: new Set<string>(), notTaken: new Set<string>() };
    const structure = withCurrentName(parsePart(rest) as object);
    collectLeftOut(structure, "", names);
    structureSchema.parse(structure);
    for (const { start, end } of entries) {
      const entry = parsePart(sample.subarray(start, end));
      collectLeftOut(entry, "entries", names);
      entrySchema.parse(entry);
    }
    expect(entries).toHaveLength(3);
    expect([...names.unknown]).toEqual([]);
    expect([...names.notTaken]).toEqual([
      "base.timeZone",
      "base.symbol",
      "automations",
      "webhooks",
      "folders",
      "entries.attachments",
    ]);
  });
});

describe("the webhook payload", () => {
  it("of a base has a sample for every event", () => {
    const messages = JSON.parse(
      readFileSync(
        `${root}/tests/compat/webhooks/bases-v${WEBHOOK_PAYLOAD_VERSION}.json`,
        "utf8",
      ),
    ) as { version: number; type: string }[];
    for (const { version } of messages) {
      expect(version).toBe(WEBHOOK_PAYLOAD_VERSION);
    }
    expect([...new Set(messages.map(({ type }) => type))]).toEqual([
      ...BASE_WEBHOOK_EVENTS,
      AUTOMATION_EVENT,
      TEST_EVENT,
    ]);
  });

  it.each(["webhook_payload", "base_webhook_payload"])(
    "has the version that app.%s writes",
    (name) => {
      const migrations = `${root}/db/migrations`;
      const number = (file: string) => Number(/^V(\d+)__/.exec(file)?.[1]);
      const bodies = readdirSync(migrations)
        .sort((a, b) => number(a) - number(b))
        .flatMap((file) =>
          Array.from(
            readFileSync(`${migrations}/${file}`, "utf8").matchAll(
              new RegExp(
                `CREATE (?:OR REPLACE )?FUNCTION app\\.${name}\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`,
                "g",
              ),
            ),
            (match) => match[1]!,
          ),
        );
      expect(/'version', (\d+)/.exec(bodies.at(-1)!)?.[1]).toBe(
        String(WEBHOOK_PAYLOAD_VERSION),
      );
    },
  );

  it("may gain fields but lose and retype none", () => {
    const sample = { a: "x", b: [{ c: null }], d: { e: 1 } };
    expect(
      missingFields(sample, { ...sample, b: [{ c: 2, f: 1 }], g: 2 }),
    ).toEqual([]);
    expect(missingFields(sample, { a: 1, b: [{}], d: null })).toEqual([
      "$.a: string became number",
      "$.b[0].c: gone",
      "$.d: object became null",
    ]);
  });
});

describe("exceptions", () => {
  const api = { operation: "GET /a", change: "removed b", reason: "why" };
  const sample = { sample: "tests/compat/a/v1.json", reason: "why" };
  const parse = (entries: unknown, version = "0.2.0") =>
    parseExceptions(JSON.stringify(entries), version);

  it("are read before v1", () => {
    expect(parse([api, sample])).toEqual({ api: [api], samples: [sample] });
  });

  it.each([
    ["without reason", { operation: "GET /a", change: "removed b" }],
    ["with an empty reason", { ...api, reason: " " }],
    ["without a named break", { reason: "why" }],
    ["with another key", { ...sample, change: "removed b" }],
  ])("are refused %s", (_, entry) => {
    expect(() => parse([entry])).toThrow("Exception 0");
  });

  it("are refused from v1 on", () => {
    expect(() => parse([api], "1.0.0")).toThrow("no exceptions");
    expect(() => parse([sample], "1.0.0-rc.1")).toThrow("no exceptions");
    expect(parse([], "1.0.0")).toEqual({ api: [], samples: [] });
  });
});
