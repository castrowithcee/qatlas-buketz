import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// /api/v1 as a client sees it: Bearer token or session cookie, the error format and the
// no-store header. Accounts, sessions and tokens are created and removed with SQL; the plain
// tokens exist only in this process, the database gets their hashes like in production.
const run = randomBytes(4).toString("hex");
const SESSION_COOKIE = "qatlas-one.session_token";
const names = ["a", "b"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const email = (n: Name) => `${n}-${run}@qatlas-one.test`;
const cookies = {} as Record<Name, string>;
const values = {
  a: createApiTokenValue(),
  aRevoked: createApiTokenValue(),
  b: createApiTokenValue(),
};
const unknownToken = createApiTokenValue().token;

function sign(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${signature}`)}`;
}

function api(path: string, headers: Record<string, string> = {}) {
  return fetch(new URL(path, baseUrl), { headers, redirect: "manual" });
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function expectError(
  response: Response,
  status: number,
  code: string,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("content-type")).toContain("application/json");
  const { error } = await response.json();
  expect(error).toEqual({
    code,
    message: expect.any(String),
    next: expect.any(String),
  });
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const quoted = (value: string) => `'${value}'`;
  const users = names
    .map(
      (n) =>
        `(${quoted(ids[n])}, ${quoted(`Konto ${n}`)}, ${quoted(email(n))}, true)`,
    )
    .join(",");
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    cookies[n] = sign(token, secret);
    return `(${quoted(randomUUID())}, now() + interval '1 hour', ${quoted(token)}, now(), ${quoted(ids[n])})`;
  });
  const row = (
    owner: Name,
    name: string,
    v: typeof values.a,
    revoked = false,
  ) =>
    `(${quoted(ids[owner])}, ${quoted(name)}, ${quoted(v.hash)}, ${quoted(v.displayPrefix)}, ${revoked ? "now()" : "NULL"})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${users};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, revoked_at) VALUES
  ${row("a", `ok ${run}`, values.a)}, ${row("a", `revoked ${run}`, values.aRevoked, true)},
  ${row("b", `ok ${run}`, values.b)};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const list = names.map((n) => `'${ids[n]}'`).join(",");
  // The request counters of the tokens and accounts used here, then the accounts (tokens go with them).
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${list}) UNION SELECT unnest(ARRAY[${list}]::text[]));
DELETE FROM app.auth_user WHERE id IN (${list});`,
  );
});

describe("GET /api/v1/me", () => {
  it("reads the own account with a valid token", async () => {
    const response = await api("/api/v1/me", bearer(values.a.token));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      id: ids.a,
      name: "Konto a",
      email: email("a"),
      token: {
        id: expect.any(String),
        name: `ok ${run}`,
        readOnly: false,
        levels: { projects: "manage", knowledge: "manage", bases: "manage" },
        chat: "none",
        rights: { delete: true, export: true, import: true, automate: false },
        scope: null,
        excludesPersonal: false,
        expiresAt: null,
      },
      agent: { id: expect.any(String), name: `ok ${run}`, description: "" },
    });
    const other = await api("/api/v1/me", bearer(values.b.token));
    expect((await other.json()).id).toBe(ids.b);
  });

  it("reads the own account with a session cookie", async () => {
    const response = await api("/api/v1/me", { Cookie: cookies.a });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ...{ id: ids.a, token: null, agent: null },
    });
  });

  it("answers 401 in the error format for a revoked, unknown, malformed and missing token", async () => {
    for (const headers of [
      bearer(values.aRevoked.token),
      bearer(unknownToken),
      bearer("not-a-token"),
      { Authorization: "Bearer" },
      {},
    ]) {
      const response = await api("/api/v1/me", headers);
      await expectError(response, 401, "unauthenticated");
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
    }
  });

  it("does not let a cookie rescue a bad token or widen a good one", async () => {
    await expectError(
      await api("/api/v1/me", { ...bearer(unknownToken), Cookie: cookies.a }),
      401,
      "unauthenticated",
    );
    const response = await api("/api/v1/me", {
      ...bearer(values.b.token),
      Cookie: cookies.a,
    });
    expect((await response.json()).id).toBe(ids.b);
  });

  it("takes effect at the next call when a token is revoked", async () => {
    const fresh = createApiTokenValue();
    psql(
      "postgres",
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.a}', 'fresh ${run}', '${fresh.hash}', '${fresh.displayPrefix}')`,
    );
    expect((await api("/api/v1/me", bearer(fresh.token))).status).toBe(200);
    psql(
      "postgres",
      `UPDATE app.api_token SET revoked_at = now() WHERE token_hash = '${fresh.hash}'`,
    );
    await expectError(
      await api("/api/v1/me", bearer(fresh.token)),
      401,
      "unauthenticated",
    );
  });

  it("records the last use of a token", () => {
    expect(
      psql(
        "postgres",
        `SELECT last_used_at IS NOT NULL FROM app.api_token WHERE token_hash = '${values.a.hash}'`,
      ),
    ).toBe("t");
  });
});

describe("the rest of /api/v1", () => {
  it("answers 401 without authentication and 404 in the error format with it, for any path and method", async () => {
    await expectError(await api("/api/v1/nope"), 401, "unauthenticated");
    await expectError(await api("/api/v1"), 401, "unauthenticated");
    await expectError(
      await api("/api/v1/nope", bearer(values.a.token)),
      404,
      "not_found",
    );
    const post = await fetch(new URL("/api/v1/nope", baseUrl), {
      method: "POST",
      headers: bearer(values.a.token),
      redirect: "manual",
    });
    await expectError(post, 404, "not_found");
  });

  it("checks the Origin of a cookie write but not of a token write", async () => {
    const send = (headers: Record<string, string>) =>
      fetch(new URL("/api/v1/nope", baseUrl), {
        method: "POST",
        headers,
        redirect: "manual",
      });
    await expectError(
      await send({ Cookie: cookies.a }),
      403,
      "origin_mismatch",
    );
    await expectError(
      await send({ Cookie: cookies.a, Origin: "http://evil.test" }),
      403,
      "origin_mismatch",
    );
    await expectError(
      await send({ Cookie: cookies.a, Origin: new URL(baseUrl).origin }),
      404,
      "not_found",
    );
  });

  it("leaves other API routes protected as before", async () => {
    const response = await api("/api/nothing");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect((await api("/api/v10/me", bearer(values.a.token))).status).toBe(401);
    expect((await api("/api/health")).status).toBe(200);
  });

  // Pages, refusals, public answers, what goes past the proxy, and files.
  const paths = [
    "/anmelden",
    "/",
    "/s/none",
    "/a/none",
    "/api/nothing",
    "/api/health",
    "/api/v1/me",
    `/api/v1/projects/${randomUUID()}/files`,
    "/_next/static/none.js",
    "/excalidraw/fonts/none/none.woff2",
    "/icon/192",
  ];

  it("lets no answer stand in a frame of somebody else", async () => {
    for (const path of paths) {
      const { headers } = await api(path);
      expect(headers.get("x-frame-options"), path).toBe("SAMEORIGIN");
    }
  });

  it("protects every answer the same way, and names no framework", async () => {
    const answers = await Promise.all([
      ...paths.map((path) => api(path)),
      api("/konto", { Cookie: cookies.a }),
      api("/api/v1/me", bearer(values.a.token)),
    ]);
    for (const { url, headers } of answers) {
      expect(headers.get("x-content-type-options"), url).toBe("nosniff");
      expect(headers.get("referrer-policy"), url).toMatch(
        /^(no-referrer|same-origin)$/,
      );
      expect(headers.get("permissions-policy"), url).toContain("camera=()");
      expect(headers.has("x-powered-by"), url).toBe(false);
    }
  });

  it("refuses TRACE", async () => {
    for (const path of ["/anmelden", "/api/v1/me", "/_next/static/none.js"]) {
      const status = await new Promise((resolve, reject) =>
        request(new URL(path, baseUrl), { method: "TRACE" }, (response) => {
          response.resume();
          resolve(response.statusCode);
        })
          .on("error", reject)
          .end(),
      );
      expect(status, path).toBe(405);
    }
  });
});

describe("token storage", () => {
  it("keeps no plain token in the database or in the logs", () => {
    const secrets = [values.a, values.aRevoked, values.b].map((v) => v.token);
    const dump = psql(
      "postgres",
      `SELECT coalesce(string_agg(row_to_json(t)::text, ' '), '') FROM app.api_token t`,
    );
    const logs = compose(["logs", "--no-color", "app"]);
    for (const token of [...secrets, unknownToken]) {
      expect(dump).not.toContain(token);
      expect(logs).not.toContain(token);
      expect(logs).not.toContain(token.slice(4));
    }
  });
});

describe("api_token row level security", () => {
  const as = (account: string, sql: string) =>
    psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true);
${sql}
ROLLBACK;`,
    );

  it("shows no token without an acting account and only own tokens with one", () => {
    expect(
      psqlSession(
        "buketz_app",
        `SELECT count(*) FROM app.api_token WHERE name LIKE '%${run}';`,
      ),
    ).toBe("0");
    expect(
      as(
        ids.a,
        `SELECT string_agg(name, ',' ORDER BY name) FROM app.api_token WHERE name LIKE '%${run}';`,
      )
        .split("\n")
        .pop(),
    ).toBe(`fresh ${run},ok ${run},revoked ${run}`);
    expect(
      as(ids.b, `SELECT count(*) FROM app.api_token WHERE name LIKE '%${run}';`)
        .split("\n")
        .pop(),
    ).toBe("1");
  });

  it("refuses to create or change a token of another account", () => {
    const forged = as(
      ids.b,
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.a}', 'x', 'forged-${run}', 'bkt_x');`,
    );
    expect(forged).toContain("row-level security");
    const lastLine = (output: string) => output.split("\n").pop();
    expect(
      lastLine(
        as(
          ids.b,
          `WITH u AS (UPDATE app.api_token SET revoked_at = now() WHERE user_id = '${ids.a}' RETURNING 1) SELECT count(*) FROM u;`,
        ),
      ),
    ).toBe("0");
    expect(
      lastLine(
        as(
          ids.a,
          `WITH d AS (DELETE FROM app.api_token WHERE user_id = '${ids.a}' RETURNING 1) SELECT count(*) FROM d;`,
        ),
      ),
    ).toBe("0");
  });

  it("finds only a valid token by hash and returns ids only", () => {
    const find = (hash: string) =>
      psqlSession(
        "buketz_app",
        `SELECT user_id || '|' || token_id FROM app.find_api_token('${hash}');`,
      );
    expect(find(values.a.hash)).toMatch(
      new RegExp(`^${ids.a}\\|[0-9a-f-]{36}$`),
    );
    expect(find(values.aRevoked.hash)).toBe("");
    expect(find("0".repeat(64))).toBe("");
  });
});
