// Makes a file of src/lib/templates/built-in of a template that was saved in the compose stack of the working
// directory. Of a file that is there already the id stays and the version goes up. A new one also needs its entry in
// index.ts there, and index.test.ts beside it tells what must not be in it.
// Usage: node scripts/built-in-template.mjs <template id> <file name without .json>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

const [id, name] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/i.test(id ?? "") || !/^[a-z-]+$/.test(name ?? "")) {
  throw new Error("Usage: node scripts/built-in-template.mjs <id> <name>");
}
const SQL = `SELECT json_build_object('id', t.id, 'kind', t.kind, 'name', t.name, 'description', t.description,
  'version', 1, 'format', t.format,
  'parts', (SELECT json_agg(json_build_object('id', p.id, 'kind', p.kind, 'parentId', p.parent_id, 'title', p.title,
                                              'format', p.format, 'details', p.details, 'content', p.content)
                            ORDER BY p.position) FROM app.template_part p WHERE p.template_id = t.id))
  FROM app.template t WHERE t.id = '${id}'`;
const out = execFileSync(
  "docker",
  [
    ...["compose", "exec", "-T", "db", "sh", "-c"],
    ...['psql -h 127.0.0.1 -U postgres -d "$POSTGRES_DB" -tAqc "$1"', "sh"],
    SQL,
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
).trim();
if (!out) throw new Error("There is no such template");

const file = fileURLToPath(
  new URL(`../src/lib/templates/built-in/${name}.json`, import.meta.url),
);
const template = JSON.parse(out);
if (existsSync(file)) {
  const before = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(template, { id: before.id, version: before.version + 1 });
}
writeFileSync(
  file,
  await format(JSON.stringify(template, null, 2), { parser: "json" }),
);
console.log(`${file}: ${template.parts.length} parts`);
