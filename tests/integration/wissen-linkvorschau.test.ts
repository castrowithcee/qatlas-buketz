import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Link previews over the API, fetched by the worker from the web server of compose.ci.yaml.
// Addresses and tokens are new in every run, so that repetitions on one stack do not meet.
const run = randomBytes(4).toString("hex");
const siteUrl = `http://127.0.0.1:${process.env.CI_SITE_PORT ?? "8091"}`;
const page = (path: string, tag = "") =>
  `http://linkvorschau-site${path}?run=${run}${tag}`;

// m1 and m2 are members of ws1, f of nothing, o of ws2, ia is instance admin without membership.
const names = ["m1", "m2", "f", "o", "ia"] as const;
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  (typeof names)[number],
  string
>;
const ws1 = randomUUID();
const ws2 = randomUUID();

// elsewhere: m1 restricted to ws2, which it is a member of as well.
const tokenSpecs = {
  m1: { owner: "m1" },
  m2: { owner: "m2" },
  f: { owner: "f" },
  o: { owner: "o" },
  ia: { owner: "ia" },
  elsewhere: { owner: "m1", workspace: ws2 },
  reading: { owner: "m1", readOnly: true },
  limited: { owner: "m1" },
} satisfies Record<
  string,
  {
    owner: (typeof names)[number];
    workspace?: string;
    readOnly?: boolean;
  }
>;
type Token = keyof typeof tokenSpecs;
const tokens = Object.fromEntries(
  Object.keys(tokenSpecs).map((n) => [
    n,
    { id: randomUUID(), ...createApiTokenValue() },
  ]),
) as Record<Token, { id: string } & ReturnType<typeof createApiTokenValue>>;

type Preview = {
  id: string;
  status: "loading" | "ready" | "unavailable";
  reason: string | null;
  reloading: boolean;
  title: string | null;
  description: string | null;
  siteName: string | null;
  hasImage: boolean;
  hasIcon: boolean;
};

const collection = `/api/v1/workspaces/${ws1}/link-previews`;
const call = (path: string, token: Token, init: RequestInit = {}) =>
  fetch(new URL(path, baseUrl), {
    ...init,
    headers: {
      Authorization: `Bearer ${tokens[token].token}`,
      ...init.headers,
    },
  });
const ask = (url: string, token: Token = "m1", reload?: boolean) =>
  call(collection, token, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({ url, reload }),
  });
const read = (id: string, token: Token = "m1") =>
  call(`${collection}/${id}`, token);
const asset = (id: string, name: "image" | "icon", token: Token = "m1") =>
  call(`${collection}/${id}/${name}`, token);

/** Asks for the preview and waits until the worker is done with it. */
async function loaded(url: string): Promise<Preview> {
  const response = await ask(url);
  expect(response.status, await response.clone().text()).toBe(200);
  return settled(((await response.json()) as Preview).id);
}
const settled = (id: string) =>
  waitFor(
    // As m2, so that polling does not use up the request limit of m1.
    async () => (await (await read(id, "m2")).json()) as Preview,
    (preview) => preview.status !== "loading" && !preview.reloading,
    60_000,
    1000,
  );

type Seen = { path: string; headers: Record<string, string> };
const siteLog = async () =>
  (await fetch(`${siteUrl}/_log`)).json() as Promise<Seen[]>;
const forgetSiteLog = () => fetch(`${siteUrl}/_reset`);
const mine = (seen: Seen[]) => seen.filter((s) => s.path.includes(run));

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}')`;
  const rows = (Object.keys(tokens) as Token[]).map((n) => {
    const spec: {
      owner: keyof typeof ids;
      workspace?: string;
      readOnly?: boolean;
    } = tokenSpecs[n];
    const scope = spec.workspace
      ? `ARRAY['${spec.workspace}']::uuid[], '{}'::uuid[]`
      : "NULL, NULL";
    return `('${tokens[n].id}', '${ids[spec.owner]}', '${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', ${spec.readOnly === true}, ${scope})`;
  });
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-preview-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.ia}');
INSERT INTO app.workspace (id, name) VALUES ('${ws1}', 'Vorschau ${run}'), ('${ws2}', 'Andere ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws1}', '${ids.m1}', ${role("member")}), ('${ws1}', '${ids.m2}', ${role("member")}),
  ('${ws2}', '${ids.o}', ${role("member")}), ('${ws2}', '${ids.m1}', ${role("member")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids)
  VALUES ${rows.join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

// Leaves no content in the storage, which other tests count.
afterAll(async () => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws1}', '${ws2}');
DELETE FROM app.auth_user WHERE id IN (${accounts});`,
  );
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () =>
      psql(
        "postgres",
        "SELECT count(*) FROM app.file_removal WHERE due_at <= now()",
      ),
    (count) => count === "0",
    30_000,
    500,
  );
}, 60_000);

describe("fetching", () => {
  it("stores texts as text, and the picture and icon by their content", async () => {
    await forgetSiteLog();
    const preview = await loaded(page("/page"));
    expect(preview).toMatchObject({
      status: "ready",
      reason: null,
      title: "Test <b>page</b>",
      description: "A page for the link preview tests",
      siteName: "Testsite",
      hasImage: true,
      hasIcon: true,
    });
    expect(JSON.stringify(preview)).not.toMatch(/[0-9a-f]{2}\/[0-9a-f]{2}\//);

    const image = await asset(preview.id, "image");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");
    expect(image.headers.get("content-security-policy")).toContain("sandbox");
    expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(0);

    // Nothing that names the instance, a workspace or a person.
    const seen = await siteLog();
    expect(seen.length).toBeGreaterThan(0);
    for (const { headers } of seen) {
      expect(headers).not.toHaveProperty("cookie");
      expect(headers).not.toHaveProperty("referer");
      expect(headers["user-agent"]).toBe(
        "Mozilla/5.0 (compatible; LinkPreview/1.0)",
      );
      expect(JSON.stringify(headers)).not.toContain(run);
    }

    const payload = psql(
      "postgres",
      `SELECT payload::text FROM app.job WHERE type = 'link-previews.fetch' AND payload ->> 'id' = '${preview.id}'`,
    );
    expect(JSON.parse(payload)).toEqual({ id: preview.id });
    expect(compose(["logs", "--no-color", "worker", "fetcher"])).not.toContain(
      `run=${run}`,
    );
  });

  it("sends no cookie on after a redirect", async () => {
    await forgetSiteLog();
    expect((await loaded(page("/set-cookie"))).status).toBe("ready");
    const seen = await siteLog();
    expect(seen.map((s) => s.path)).toContain("/page");
    for (const { headers } of seen)
      expect(headers).not.toHaveProperty("cookie");
  });

  it("takes no SVG and no HTML in disguise as picture", async () => {
    for (const path of ["/svg-page", "/disguised-page"]) {
      const preview = await loaded(page(path));
      expect(preview).toMatchObject({ status: "ready", hasImage: false });
      expect((await asset(preview.id, "image")).status).toBe(404);
    }
  });

  it("ends an endless answer and refuses redirects to private targets", async () => {
    expect((await loaded(page("/endless"))).status).toBe("unavailable");
    expect((await loaded(page("/redirect-private"))).reason).toBe(
      "blocked-address",
    );
    expect((await loaded(page("/redirect-internal"))).reason).toBe(
      "blocked-address",
    );
  }, 120_000);

  it("fetches once for two requests at the same time", async () => {
    await forgetSiteLog();
    const url = page("/page", "-twice");
    const [first, second] = await Promise.all([ask(url), ask(url, "m2")]);
    const previews = [await first.json(), await second.json()] as Preview[];
    expect(previews[0]!.id).toBe(previews[1]!.id);
    await settled(previews[0]!.id);
    expect(
      (await siteLog()).filter((s) => s.path.endsWith("-twice")),
    ).toHaveLength(1);
  });

  it("never fetches for a reader", async () => {
    const url = page("/page", "-read");
    const { id } = await loaded(url);
    await forgetSiteLog();
    expect((await read(id)).status).toBe(200);
    expect((await asset(id, "image")).status).toBe(200);
    expect((await asset(id, "icon")).status).toBe(200);
    expect((await ask(`${url}#part`)).status).toBe(200);
    expect((await read(randomUUID())).status).toBe(404);
    // A job that had been added would be done well within this time.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(mine(await siteLog())).toEqual([]);
  });

  it("loads again on request only, not too often, and keeps the old preview when that fails", async () => {
    const url = page("/page", "-reload");
    const before = await loaded(url);
    await forgetSiteLog();
    expect((await ask(url, "m1", true)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(mine(await siteLog())).toEqual([]);

    const later = `UPDATE app.link_preview SET requested_at = now() - interval '2 minutes' WHERE id = '${before.id}'`;
    psql("postgres", later);
    expect((await ask(url, "m1", true)).status).toBe(200);
    expect((await settled(before.id)).status).toBe("ready");
    expect(mine(await siteLog()).length).toBeGreaterThan(0);

    // The page is gone now.
    psql(
      "postgres",
      `${later}; UPDATE app.link_preview SET url = '${page("/missing")}' WHERE id = '${before.id}'`,
    );
    expect((await ask(url, "m1", true)).status).toBe(200);
    expect(await settled(before.id)).toMatchObject({
      status: "ready",
      title: before.title,
      hasImage: true,
    });
  }, 120_000);

  it("refuses other addresses without storing them", async () => {
    for (const url of [
      `ftp://linkvorschau-site/${run}`,
      `http://user:secret@linkvorschau-site/${run}`,
      `http://linkvorschau-site:8443/${run}`,
    ]) {
      expect((await ask(url)).status, url).toBe(400);
    }
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.link_preview WHERE workspace_id = '${ws1}' AND url LIKE '%/${run}'`,
      ),
    ).toBe("0");
  });
});

describe("turned off", () => {
  const where = "key = 'link_previews.enabled'";
  const turnOn = () =>
    psql("postgres", `DELETE FROM app.instance_setting WHERE ${where}`);

  it("fetches and stores nothing, but still shows what is there", async () => {
    const url = page("/page", "-off");
    const { id } = await loaded(url);
    psql(
      "postgres",
      `UPDATE app.link_preview SET requested_at = now() - interval '2 minutes' WHERE id = '${id}'`,
    );
    try {
      psql(
        "postgres",
        `INSERT INTO app.instance_setting (key, value) VALUES ('link_previews.enabled', 'false')
          ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      );
      await forgetSiteLog();
      const refused = await ask(page("/page", "-off-new"));
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        error: { code: "link_previews_disabled" },
      });
      for (const reload of [false, true]) {
        const response = await ask(url, "m1", reload);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ id, reloading: false });
      }
      expect((await read(id)).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(mine(await siteLog())).toEqual([]);
      expect(
        psql(
          "postgres",
          `SELECT count(*) FROM app.link_preview WHERE url = '${page("/page", "-off-new")}'`,
        ),
      ).toBe("0");
    } finally {
      turnOn();
    }
    expect((await loaded(page("/page", "-on-again"))).status).toBe("ready");
  }, 120_000);
});

describe("access", () => {
  const url = page("/page", "-access");
  let id: string;
  beforeAll(async () => {
    id = (await loaded(url)).id;
  }, 90_000);

  it("is the same for both members, without a second fetch", async () => {
    const response = await read(id, "m2");
    expect(response.status).toBe(200);
    expect(((await response.json()) as Preview).id).toBe(id);
    expect((await asset(id, "image", "m2")).status).toBe(200);
  });

  it.each(["f", "o", "ia", "elsewhere"] as const)(
    "gives %s nothing",
    async (who) => {
      expect((await ask(url, who)).status).toBe(404);
      expect((await ask(page("/page", `-${who}`), who)).status).toBe(404);
      expect((await read(id, who)).status).toBe(404);
      expect((await asset(id, "image", who)).status).toBe(404);
      expect((await asset(id, "icon", who)).status).toBe(404);
    },
  );

  it("does not reach a preview through another workspace", async () => {
    const response = await call(
      `/api/v1/workspaces/${ws2}/link-previews/${id}/image`,
      "o",
    );
    expect(response.status).toBe(404);
  });

  it("lets a read token read and not request", async () => {
    expect((await read(id, "reading")).status).toBe(200);
    expect((await asset(id, "image", "reading")).status).toBe(200);
    expect((await ask(url, "reading")).status).toBe(403);
  });

  it("shows the worker's role no preview in use", () => {
    expect(psql("buketz_app", "SELECT count(*) FROM app.link_preview")).toBe(
      "0",
    );
  });

  it("limits new fetches per token, not reading what is there", async () => {
    let limited: Response | undefined;
    for (let i = 0; i < 40 && !limited; i++) {
      const response = await ask(page("/missing", `-limit${i}`), "limited");
      if (response.status === 429) limited = response;
      else expect(response.status).toBe(200);
    }
    expect(limited).toBeDefined();
    expect(Number(limited!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await ask(url, "limited")).status).toBe(200);
  }, 60_000);
});

describe("cleanup", () => {
  it("removes unused previews with their contents and ends abandoned loads", async () => {
    const url = page("/page", "-unused");
    const { id } = await loaded(url);
    const keys = psql(
      "postgres",
      `SELECT image_key || ' ' || icon_key FROM app.link_preview WHERE id = '${id}'`,
    ).split(" ");
    const orphan = randomUUID();
    psql(
      "postgres",
      `UPDATE app.link_preview SET used_at = now() - interval '91 days' WHERE id = '${id}';
INSERT INTO app.link_preview (id, workspace_id, url, url_hash, pending, requested_at)
  VALUES ('${orphan}', '${ws1}', '${page("/page", "-orphan")}', encode(sha256('${orphan}'), 'hex'), true, now() - interval '2 hours')`,
    );
    psql(
      "buketz_app",
      "INSERT INTO job (type) VALUES ('link-previews.cleanup')",
    );
    await waitFor(
      async () =>
        psql(
          "postgres",
          `SELECT (SELECT count(*) FROM app.link_preview WHERE id = '${id}') || ' ' ||
                  (SELECT count(*) FROM app.link_preview WHERE id = '${orphan}' AND NOT pending)`,
        ),
      (state) => state === "0 1",
      30_000,
      500,
    );
    expect(
      psql(
        "postgres",
        `SELECT status || ' ' || reason FROM app.link_preview WHERE id = '${orphan}'`,
      ),
    ).toBe("unavailable fetch-failed");

    psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
    const left = await waitFor(
      async () =>
        compose([
          "exec",
          "-T",
          "worker",
          "sh",
          "-c",
          `cd /data/files && ls ${keys.join(" ")} 2>/dev/null || true`,
        ]).trim(),
      (found) => found === "",
      30_000,
      500,
    );
    expect(left).toBe("");
  }, 120_000);
});

describe("the fetcher", () => {
  it("reaches neither database, app nor storage, holds no secret and cannot write", () => {
    // By name and by address.
    const targets = (
      [
        ["db", 5432],
        ["app", 3000],
        ["s3", 7070],
      ] as const
    ).flatMap(([service, port]) =>
      [
        service,
        ...compose(["exec", "-T", service, "hostname", "-i"])
          .trim()
          .split(/\s+/),
      ].map((host) => [host, port]),
    );
    const script = `const net = require("node:net"), fs = require("node:fs");
const open = ([host, port]) => new Promise((done) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  const end = (reached) => { socket.destroy(); done(reached ? host : null); };
  socket.on("connect", () => end(true)).on("error", () => end(false)).on("timeout", () => end(false));
});
let written = true;
try { fs.writeFileSync("/tmp/probe", "x"); } catch { written = false; }
Promise.all(JSON.parse(process.argv[1]).map(open)).then((reached) => console.log(JSON.stringify({
  reached: reached.filter(Boolean),
  secrets: Object.keys(process.env).filter((name) => /PASSWORD|SECRET|KEY|TOKEN|^DB_|^STORAGE_|^SMTP_/.test(name)),
  written,
})));`;
    expect(
      JSON.parse(
        compose([
          "exec",
          "-T",
          "fetcher",
          "node",
          "-e",
          script,
          JSON.stringify(targets),
        ]),
      ),
    ).toEqual({ reached: [], secrets: [], written: false });
  }, 120_000);
});
