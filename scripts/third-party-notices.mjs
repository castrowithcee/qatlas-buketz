// Writes THIRD-PARTY-NOTICES while an image is built, and fails on anything without a usable license.
// Usage: node scripts/third-party-notices.mjs app <output>
//        node scripts/third-party-notices.mjs migrate <flyway directory> <apk database> <output>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const LICENSES = fileURLToPath(new URL("licenses", import.meta.url));

// Allowed for what becomes part of Buketz: compatible with the AGPL-3.0 and with a closed delivery.
// MPL-2.0 only for unchanged use, CC-BY-4.0 for data.
const ALLOWED = new Set(
  (
    "MIT MIT-0 ISC BSD-2-Clause BSD-3-Clause 0BSD Apache-2.0 BlueOak-1.0.0 CC0-1.0 " +
    "Unlicense Zlib Python-2.0 OFL-1.1 MPL-2.0 CC-BY-4.0"
  ).split(" "),
);

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)/i;
const NOTICE_FILE = /^(notice|third.?party)/i;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const text = (title, file) => ({ title, text: readFileSync(file, "utf8") });
/** A text named in overrides.json: from this folder or from an installed package. */
const extraText = (file) => ({
  ...text(file, file.startsWith("node_modules/") ? file : join(LICENSES, file)),
  license: true,
});

function tokens(expression) {
  return String(expression).match(/\(|\)|[^\s()]+/g) ?? [];
}

/** True if the SPDX expression can be satisfied with allowed licenses only. */
export function isAllowed(expression) {
  const rest = tokens(expression);
  let valid = true;
  const or = () => {
    let result = and();
    while (rest[0] === "OR") {
      rest.shift();
      const next = and();
      result = result || next;
    }
    return result;
  };
  const and = () => {
    let result = atom();
    while (rest[0] === "AND") {
      rest.shift();
      const next = atom();
      result = result && next;
    }
    return result;
  };
  const atom = () => {
    const token = rest.shift();
    if (token === "(") {
      const result = or();
      if (rest.shift() !== ")") valid = false;
      return result;
    }
    // An exception only adds permissions.
    if (rest[0] === "WITH") rest.splice(0, 2);
    return ALLOWED.has(token);
  };
  const result = or();
  return valid && rest.length === 0 && result;
}

/** License and NOTICE files of a package, also of the code vendored below it. */
function licenseFiles(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : licenseFiles(path, root);
    }
    const license = LICENSE_FILE.test(entry.name);
    if (!license && !NOTICE_FILE.test(entry.name)) return [];
    if (/\.([cm]?[jt]s|json|map)$/.test(entry.name)) return [];
    return [{ ...text(relative(root, path), path), license }];
  });
}

function sourceOf(json, name, version) {
  const repository = json.repository?.url ?? json.repository;
  return (
    repository ??
    json.homepage ??
    `https://www.npmjs.com/package/${name}/v/${version}`
  );
}

function licenseOf(json) {
  if (typeof json.license === "string") return json.license;
  const list = [json.license, ...(json.licenses ?? [])].filter(Boolean);
  // The old list form means a choice.
  return list.map((item) => item.type?.replace(" ", "-")).join(" OR ");
}

function readOverrides(dir) {
  return readJson(join(dir, "overrides.json"));
}

/** One entry of a package directory, completed by the override of its name. */
export function packageEntry(dir, overrides = {}, as = {}) {
  const manifest = join(dir, "package.json");
  const json = existsSync(manifest) ? readJson(manifest) : {};
  const name = as.name ?? json.name;
  const version = as.version ?? json.version;
  const override = overrides[name];
  const texts = licenseFiles(dir);
  for (const file of override?.texts ?? []) {
    texts.push(extraText(file));
  }
  return {
    name,
    version,
    license: override?.license ?? licenseOf(json),
    source: override?.source ?? as.source ?? sourceOf(json, name, version),
    texts,
  };
}

/** Problems that must stop the build, one per package. */
export function problems(entries) {
  return entries.flatMap(({ name, version, license, texts }) => {
    const found = [];
    if (!license) found.push("no license");
    else if (!isAllowed(license)) found.push(`license not allowed: ${license}`);
    if (!texts.some((t) => t.license)) found.push("no license text");
    return found.length ? [`${name}@${version}: ${found.join(", ")}`] : [];
  });
}

const PACKAGE_DIR = /(^|\/)node_modules\/(@[^/]+\/)?[^/@][^/]*$/;

/** Directories of all packages with a package.json below a node_modules folder. */
function packageDirs(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...packageDirs(path));
    else if (entry.name === "package.json" && PACKAGE_DIR.test(dir))
      found.push(dir);
  }
  return found;
}

/** Package directories of the inputs an esbuild metafile names. */
export function bundledDirs(metafile) {
  const dirs = Object.keys(metafile.inputs).flatMap((input) => {
    const match = input.match(/^(.*node_modules\/(@[^/]+\/)?[^/]+)\//);
    return match ? [match[1]] : [];
  });
  return [...new Set(dirs)];
}

/** Every bundle in dist needs its metafile, so that a new one cannot be missing here. */
function allBundledDirs(dist) {
  return readdirSync(dist)
    .filter((file) => /\.[cm]?js$/.test(file))
    .flatMap((file) => {
      const meta = join(dist, file.replace(/\.[cm]?js$/, ".meta.json"));
      if (!existsSync(meta)) {
        throw new Error(`${file} has no metafile, build it with --metafile`);
      }
      return bundledDirs(readJson(meta));
    });
}

function subdirs(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** The third-party code Next.js carries inside itself. */
function compiledEntries(root, overrides) {
  const next = join(root, "node_modules/next");
  const compiled = join(next, "dist/compiled");
  const shipped = join(
    root,
    ".next/standalone/node_modules/next/dist/compiled",
  );
  const nextVersion = readJson(join(next, "package.json")).version;
  return subdirs(compiled)
    .flatMap((dir) =>
      dir.startsWith("@")
        ? subdirs(join(compiled, dir)).map((sub) => `${dir}/${sub}`)
        : [dir],
    )
    .flatMap((dir) => {
      const path = join(compiled, dir);
      // Some are Next.js' own shims; without a license file they count only where they are shipped.
      const hasFile = licenseFiles(path).some((t) => t.license);
      if (!hasFile && !existsSync(join(shipped, dir))) return [];
      const manifest = join(path, "package.json");
      const json = existsSync(manifest) ? readJson(manifest) : {};
      return [
        packageEntry(path, overrides, {
          name: `next/dist/compiled/${dir}`,
          version: json.version ?? `of next ${nextVersion}`,
          source: sourceOf(json, "next", nextVersion),
        }),
      ];
    });
}

export function appEntries(root) {
  const overrides = readOverrides(LICENSES);
  const lock = readJson(join(root, "package-lock.json")).packages;
  const installed = (dir) => existsSync(join(root, dir, "package.json"));
  // Turbopack leaves no packages behind, so all production dependencies count, plus the base styles
  // of Tailwind.
  const dirs = new Set(
    Object.entries(lock)
      .filter(([dir, info]) => dir && !info.dev && !info.devOptional)
      .map(([dir]) => dir)
      .filter(
        (dir) => installed(dir) && !/node_modules\/(sharp$|@img\/)/.test(dir),
      ),
  );
  dirs.add("node_modules/tailwindcss");
  for (const dir of allBundledDirs(join(root, "dist"))) dirs.add(dir);

  const standalone = join(root, ".next/standalone");
  for (const dir of packageDirs(standalone)) {
    const path = relative(standalone, dir);
    if (path.startsWith("node_modules/next/dist/compiled/")) continue;
    const { name, version } = readJson(join(dir, "package.json"));
    const same = (candidate) =>
      installed(candidate) &&
      readJson(join(root, candidate, "package.json")).version === version;
    const source = same(path)
      ? path
      : Object.keys(lock).find(
          (key) => key.endsWith(`node_modules/${name}`) && same(key),
        );
    if (!source) {
      throw new Error(`${name}@${version} of the standalone output not found`);
    }
    dirs.add(source);
  }

  const entries = [...dirs].map((dir) =>
    packageEntry(join(root, dir), overrides),
  );
  for (const extra of overrides.extra) {
    entries.push({
      ...extra,
      texts: extra.texts.map(extraText),
    });
  }
  return [...entries, ...compiledEntries(root, overrides)];
}

export function readApkDatabase(content) {
  return content
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const field = Object.fromEntries(
        block.split("\n").map((line) => [line[0], line.slice(2)]),
      );
      return {
        name: field.P,
        version: field.V,
        license: field.L,
        url: field.U,
        origin: field.o,
        commit: field.c,
      };
    });
}

export function apkEntries(database) {
  return readApkDatabase(readFileSync(database, "utf8")).map((pkg) => ({
    name: pkg.name,
    version: pkg.version,
    // The runtime libraries of GCC come with its linking exception.
    license:
      pkg.origin === "gcc"
        ? `${pkg.license} WITH GCC-exception-3.1`
        : pkg.license,
    source:
      `${pkg.url}, build recipe of package ${pkg.origin}: ` +
      `https://gitlab.alpinelinux.org/alpine/aports/-/commit/${pkg.commit}`,
    texts: [],
  }));
}

/**
 * The full standard texts for what runs beside Buketz as separate programs. The allow list does not
 * apply to them, but every license has to be known.
 */
export function standardTexts(entries, dir = join(LICENSES, "spdx")) {
  const ids = new Set();
  const missing = [];
  for (const entry of entries) {
    if (!entry.license) missing.push(`${entry.name}: no license`);
    // Alpine's name for what has no license text.
    const expression = (entry.license ?? "").replace(/Public[ -]Domain/g, "");
    for (const token of tokens(expression)) {
      if (/^(\(|\)|AND|OR|WITH)$/.test(token)) continue;
      // GPL-2.0-only, GPL-2.0-or-later and GPL-2.0 share one text.
      const plain = token.replace(/(-only|-or-later|\+)$/, "");
      const file = [token, plain, `${plain}-only`]
        .map((id) => `${id}.txt`)
        .find((name) => existsSync(join(dir, name)));
      if (file) ids.add(file);
      else missing.push(`${entry.name}: no license text for ${token}`);
    }
  }
  if (missing.length) throw new Error(missing.join("\n"));
  return [...ids]
    .sort()
    .map((file) => text(basename(file, ".txt"), join(dir, file)));
}

/** Node.js, npm, corepack and yarn of the base image. */
export function nodeImageEntries() {
  const entries = [
    {
      name: "Node.js",
      version: process.versions.node,
      license: "MIT",
      source: `https://github.com/nodejs/node/tree/v${process.versions.node}`,
      texts: [text("LICENSE with all components", "/usr/local/LICENSE")],
    },
  ];
  const yarn = `/opt/${readdirSync("/opt").find((d) => d.startsWith("yarn-"))}`;
  const dirs = [yarn, ...packageDirs("/usr/local/lib/node_modules")];
  for (const name of ["npm", "corepack"]) {
    const dir = `/usr/local/lib/node_modules/${name}`;
    if (!dirs.includes(dir)) throw new Error(`${dir} not found`);
  }
  entries.push(...dirs.map((dir) => packageEntry(dir)));
  // yarn is one bundled file without a package list; these are the notices it kept.
  const notices = readFileSync(join(yarn, "lib/cli.js"), "utf8")
    .match(/\/\*[\s\S]*?\*\//g)
    ?.filter((comment) => /copyright|@license/i.test(comment));
  entries
    .find((e) => e.name === "yarn")
    .texts.push({
      title: "Notices inside lib/cli.js",
      text: [...new Set(notices)].join("\n\n"),
    });
  return entries;
}

function jarFile(jar, path) {
  return execFileSync("unzip", ["-p", jar, path], { encoding: "utf8" });
}

/** Flyway, its libraries and the JDBC driver, and Java. */
export function migrateEntries(flyway) {
  const thirdParty = readFileSync(
    join(flyway, "licenses/LICENSES-THIRD-PARTY.txt"),
    "utf8",
  ).split(/\n-{20,}\n-{20,}\n/);
  const jars = ["lib", "lib/flyway", "drivers"].flatMap((dir) =>
    readdirSync(join(flyway, dir))
      .filter((file) => file.endsWith(".jar"))
      .map((file) => join(flyway, dir, file)),
  );
  const libraries = [];
  const own = [];
  for (const jar of jars) {
    const file = basename(jar, ".jar");
    const [, artifact, version] = file.match(/^(.*?)-(\d.*)$/);
    if (file.startsWith("flyway-")) {
      own.push(file);
      continue;
    }
    // The unzip of BusyBox only has the long listing, the name is its last column.
    const names = execFileSync("unzip", ["-lq", jar], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().split(/\s+/).at(-1))
      .filter((name) => /^META-INF\/.*(licen[cs]e|notice)[^/]*$/i.test(name));
    const texts = names.map((name) => ({
      title: name,
      text: jarFile(jar, name),
      license: /licen[cs]e/i.test(basename(name)),
    }));
    // Entries read "group:artifact version", the version can lag behind the jar.
    const block = thirdParty.find((b) =>
      new RegExp(`^\\S+:${artifact} `).test(b.trimStart()),
    );
    const license = block?.match(/^Source: .*:([^:\s]+)$/m)?.[1];
    for (const [, path] of block?.matchAll(/^<(license-texts\/.+)>$/gm) ?? []) {
      texts.push({
        ...text(path, join(flyway, "licenses", path)),
        license: true,
      });
    }
    libraries.push({
      name: artifact,
      version,
      license,
      source: `https://central.sonatype.com/search?q=a:${artifact}+v:${version}`,
      texts,
    });
  }
  const java = readFileSync("/opt/java/openjdk/release", "utf8");
  const release = (key) => java.match(new RegExp(`^${key}="(.*)"`, "m"))?.[1];
  return {
    libraries,
    programs: [
      {
        name: "Java (Eclipse Temurin)",
        version: release("JAVA_RUNTIME_VERSION"),
        license: "GPL-2.0-only WITH Classpath-exception-2.0",
        source: `${release("SOURCE_REPO")}, built with ${release("BUILD_SOURCE_REPO")}; notices of its parts: /opt/java/openjdk/legal`,
        texts: [text("NOTICE", "/opt/java/openjdk/NOTICE")],
      },
    ],
    flyway: {
      name: "Flyway Open Source Edition",
      version: own
        .find((f) => f.startsWith("flyway-core-"))
        ?.slice("flyway-core-".length),
      license: "Apache-2.0",
      source: "https://github.com/flyway/flyway",
      texts: [
        {
          ...text("LICENSE", join(flyway, "licenses/LICENSE.md")),
          license: true,
        },
      ],
    },
  };
}

/** Entries once per name and version, then the standard texts. */
export function render(entries, standard = []) {
  // The first one wins: what Buketz uses comes before the copies npm carries.
  const unique = new Map(
    entries.toReversed().map((e) => [`${e.name}@${e.version}`, e]),
  );
  const blocks = [...unique.keys()].sort().map((key) => {
    const { name, version, license, source, texts } = unique.get(key);
    return [
      `${"=".repeat(80)}\n${name} ${version}\nLicense: ${license}\nSource: ${source}`,
      ...texts.map((t) => `--- ${t.title}\n${t.text.trimEnd()}`),
    ].join("\n\n");
  });
  return [
    "Third-party software in this image. Buketz itself is licensed under the AGPL-3.0, see LICENSE.",
    ...blocks,
    ...standard.map(
      (t) =>
        `${"=".repeat(80)}\nLicense text ${t.title}\n\n${t.text.trimEnd()}`,
    ),
    "",
  ].join("\n\n");
}

function fail(found) {
  if (found.length) throw new Error(`\n${found.join("\n")}`);
}

function main([mode, ...args]) {
  if (mode === "app") {
    const [output] = args;
    const own = appEntries(process.cwd());
    fail(problems(own));
    const beside = [
      ...nodeImageEntries(),
      ...apkEntries("/lib/apk/db/installed"),
    ];
    writeFileSync(output, render([...own, ...beside], standardTexts(beside)));
  } else if (mode === "migrate") {
    const [directory, database, output] = args;
    const { libraries, programs, flyway } = migrateEntries(directory);
    fail(problems([flyway, ...libraries]));
    const beside = [...programs, ...apkEntries(database)];
    writeFileSync(
      output,
      render([flyway, ...libraries, ...beside], standardTexts(beside)),
    );
  } else {
    throw new Error("first argument must be app or migrate");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`third-party notices: ${error.message}`);
    process.exit(1);
  }
}
