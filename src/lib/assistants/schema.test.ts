import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getAuthTables } from "better-auth/db";
import { expect, it, vi } from "vitest";
import { createAuth } from "@/lib/auth/server";

const DIR = join(process.cwd(), "db/migrations");
const migrations = readdirSync(DIR)
  .map((file) => readFileSync(join(DIR, file), "utf8"))
  .join("\n");
const TYPES = {
  string: ["text", "uuid"],
  number: ["integer", "bigint"],
  boolean: ["boolean"],
  date: ["timestamptz"],
  json: ["jsonb"],
  "string[]": ["jsonb"],
};

/** The columns of a table that a migration creates, with their types. */
function columnsOf(table: string): Record<string, string> {
  const body = new RegExp(`CREATE TABLE app\\.${table} \\(\n(.*?)\n\\);`, "s");
  const lines = body.exec(migrations)?.[1]?.split("\n") ?? [];
  return Object.fromEntries(
    lines.flatMap((line) => {
      const [, name, type] = /^ {2}([a-z_]+) +([a-z]+)/.exec(line) ?? [];
      return name && type ? [[name, type]] : [];
    }),
  );
}

// Better Auth serves nobody when a column is missing, or one is required that it does not know.
it("has a column in the migrations for all that Better Auth writes", async () => {
  vi.stubEnv("PUBLIC_URL", "https://qatlas-one.test");
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  const auth = createAuth({ database: { connect: () => {} } as never });
  const tables = Object.values(getAuthTables(auth.options)).filter(
    ({ modelName }) => /^auth_(jwks|oauth_)/.test(modelName),
  );
  expect(tables).toHaveLength(8);
  for (const { modelName, fields } of tables) {
    const columns = columnsOf(modelName);
    const written = Object.entries(fields).map(([name, field]) => ({
      name: field.fieldName ?? name,
      type: field.type as keyof typeof TYPES,
    }));
    expect(Object.keys(columns).sort(), modelName).toEqual(
      ["id", ...written.map(({ name }) => name)].sort(),
    );
    for (const { name, type } of written) {
      expect(TYPES[type], `${modelName}.${name}`).toContain(columns[name]);
    }
  }
});
