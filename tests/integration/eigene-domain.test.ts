import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  guestBoardPath,
  publicAddresses,
  publicFilePath,
  publicSharePath,
} from "@/lib/auth/routes";
import { listNotifications } from "@/lib/notifications";
import { collabPath } from "@/lib/pages/collab-protocol";
import {
  allowPublicShares,
  changePublicShare,
  checkPublicDomain,
  endPublicShare,
  getDomainLink,
  getPublicDomain,
  publish,
  removePublicDomain,
  setPublicDomain,
  type PublicDomain,
} from "@/lib/shares";
import {
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";

// The domain of a public teamspace: who may manage it, how it is proven and lost, and what the check
// for the reverse proxy says, and what the app answers on it. The operations run against the runtime role through psql-db.ts with a
// lookup of their own, the worker asks the name server of the stack. The owner of the workspace
// manages the teamspace, member and colleague edit there.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.stubEnv("PUBLIC_URL", "https://qatlas-one.example.test");
vi.stubEnv("HTML_PREVIEW_URL", "https://html.vorschau.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const run = randomBytes(4).toString("hex");
const name = (label: string) => `${label}-${run}.kunde.test`;
const DOMAIN = name("docs");
const owner = actor("owner");
const second = randomUUID();
const found = async () => "found" as const;
const absent = async () => "absent" as const;
const unknown = async () => "unknown" as const;
let shareId = "";

async function set(domain: string, teamspace = team.teamspace) {
  const result = await setPublicDomain(owner, teamspace, domain);
  if (result.status !== "set") throw new Error(result.status);
  return result.domain;
}
/** Without the limit of the checks by hand. */
async function check(
  look: typeof found | typeof absent | typeof unknown,
  teamspace = team.teamspace,
) {
  admin(
    "DELETE FROM app.auth_rate_limit WHERE key LIKE '%/public-domain-check';",
  );
  const result = await checkPublicDomain(owner, teamspace, look);
  if (result.status !== "ok") throw new Error(result.status);
  return result.domain as PublicDomain;
}
const told = async () =>
  (await listNotifications(owner, { limit: 20, after: null })).items
    .filter((item) => item.domain)
    .map((item) => item.event)
    .toSorted();
const mailpitUrl =
  process.env.QONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";
/** The mails about the domain. */
async function mailsTo(name: "owner" | "member"): Promise<number> {
  const email = sql(
    `SELECT email FROM app.auth_user WHERE id = '${ids[name]}'`,
  );
  const search = `to:"${email}" subject:"${DOMAIN}"`;
  const response = await fetch(
    `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(search)}`,
  );
  return (await response.json()).messages.length;
}
/** As the reverse proxy in the same network asks. The status, as wget tells it. */
function ask(domain: string): number {
  return Number(
    compose([
      "exec",
      "-T",
      "app",
      "sh",
      "-c",
      `wget -q -S -O /dev/null "http://127.0.0.1:3003/domain?domain=$1" 2>&1 | grep -o 'HTTP/1.1 [0-9]*' | head -1 | cut -d' ' -f2`,
      "sh",
      domain,
    ]).trim(),
  );
}
const dns = (path: string) =>
  fetch(`http://127.0.0.1:${process.env.CI_DNS_PORT ?? "8092"}${path}`).then(
    (response) => expect(response.ok).toBe(true),
  );

beforeAll(async () => {
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${second}', '${ws.own}', 'Hilfe');`);
  const shared = await publish(owner, {
    kind: "teamspace",
    id: team.teamspace,
  });
  if (shared.status !== "published") throw new Error(shared.status);
  shareId = shared.share.id;
});
afterAll(tearDown);

describe("managing the domain", () => {
  it("is refused to everybody who does not manage the teamspace", async () => {
    await set(DOMAIN);
    const refused: [Actor, string][] = [
      [actor("member"), "forbidden"],
      [actor("colleague"), "forbidden"],
      [actor("friend"), "not_found"],
      [actor("outsider"), "not_found"],
      [
        {
          accountId: ids.owner,
          tokenId: sql(
            `SELECT id FROM app.api_token WHERE user_id = '${ids.owner}'`,
          ),
        },
        "forbidden",
      ],
    ];
    for (const [who, status] of refused) {
      for (const result of [
        await getPublicDomain(who, team.teamspace),
        await setPublicDomain(who, team.teamspace, name("fremd")),
        await removePublicDomain(who, team.teamspace),
        await checkPublicDomain(who, team.teamspace, found),
      ]) {
        expect(result.status).toBe(status);
      }
    }
    expect((await getPublicDomain(owner, team.teamspace)).status).toBe("ok");
  });

  it("takes only a domain of its own for a teamspace that is public", async () => {
    for (const [input, status] of [
      ["127.0.0.1", "invalid"],
      ["kunde", "invalid"],
      ["*.kunde.test", "invalid"],
      ["qatlas-one.example.test", "instance_domain"],
      ["a.qatlas-one.example.test", "instance_domain"],
      ["example.test", "instance_domain"],
      ["HTML.vorschau.test.", "instance_domain"],
    ] as const) {
      expect(
        await setPublicDomain(owner, team.teamspace, input),
        input,
      ).toEqual({ status });
    }
    expect(await setPublicDomain(owner, second, name("zweite"))).toEqual({
      status: "not_public",
    });
  });

  it("gives another name another proof", async () => {
    const first = await set(DOMAIN);
    expect((await set(`${DOMAIN.toUpperCase()}.`)).record).toEqual(
      first.record,
    );
    const other = await set(name("neu"));
    expect(other.record.value).not.toBe(first.record.value);
    expect((await set(DOMAIN)).record.value).not.toBe(first.record.value);
  });

  it("limits the checks by hand", async () => {
    await check(unknown);
    const results = [];
    for (let i = 0; i < 6; i++) {
      results.push(
        (await checkPublicDomain(owner, team.teamspace, unknown)).status,
      );
    }
    expect(results.at(-1)).toBe("limited");
  });
});

describe("the proof", () => {
  it("serves only what is confirmed, seven days beyond its loss", async () => {
    expect((await set(DOMAIN)).state).toBe("pending");
    expect(await getDomainLink(DOMAIN)).toBeNull();
    expect(ask(DOMAIN)).toBe(404);
    expect((await check(unknown)).state).toBe("pending");
    expect((await check(found)).state).toBe("verified");
    expect(await getDomainLink(DOMAIN)).toEqual(expect.any(String));
    expect((await check(unknown)).state).toBe("verified");

    const lost = await check(absent);
    expect(lost.state).toBe("lost");
    await check(absent);
    expect(await told()).toEqual(["domain_lost"]);
    // One mail to each who manages, although the loss was found twice.
    expect(
      await waitFor(
        () => mailsTo("owner"),
        (count) => count > 0,
        60_000,
        // Long enough for a second one to arrive as well.
        2_000,
      ),
    ).toBe(1);
    expect(await mailsTo("member")).toBe(0);
    expect(await getDomainLink(DOMAIN)).toEqual(expect.any(String));
    expect((await check(found)).state).toBe("verified");

    await check(absent);
    admin(
      `UPDATE app.public_domain SET lost_at = now() - interval '7 days' WHERE share_id = '${shareId}';`,
    );
    expect(await getDomainLink(DOMAIN)).toBeNull();
    expect((await check(absent)).state).toBe("ended");
    await check(absent);
    expect(await told()).toEqual([
      "domain_ended",
      "domain_lost",
      "domain_lost",
    ]);
    expect((await check(found)).state).toBe("verified");
  });

  it("does not serve a domain that became the one for HTML files", async () => {
    await set(DOMAIN);
    expect((await check(found)).state).toBe("verified");
    expect(await getDomainLink(DOMAIN)).toEqual(expect.any(String));
    vi.stubEnv("HTML_PREVIEW_URL", `https://${DOMAIN}`);
    expect(await getDomainLink(DOMAIN)).toBeNull();
    vi.stubEnv("HTML_PREVIEW_URL", "https://html.vorschau.test");
  });

  it("lets only one share hold a domain, whoever entered it first", async () => {
    await set(name("frei"));
    const other = await publish(owner, { kind: "teamspace", id: second });
    expect(other.status).toBe("published");
    await set(name("frei"), second);
    expect((await check(found, second)).state).toBe("verified");
    expect((await check(found)).state).toBe("pending");
    await removePublicDomain(owner, team.teamspace);
    expect(await setPublicDomain(owner, team.teamspace, name("frei"))).toEqual({
      status: "taken",
    });
  });

  it("is also held against another workspace", async () => {
    const domain = name("fremd");
    const teamspace = randomUUID();
    admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.other}', 'Fremd');
INSERT INTO app.public_share (id, workspace_id, place_id, token) VALUES ('${randomUUID()}', '${ws.other}', '${teamspace}', '${randomBytes(24).toString("base64url")}');
INSERT INTO app.public_domain (id, workspace_id, share_id, hostname, proof, verified_at)
  SELECT '${randomUUID()}', workspace_id, id, '${domain}', repeat('a', 32), now() FROM app.public_share WHERE place_id = '${teamspace}';`);
    expect(await setPublicDomain(owner, team.teamspace, domain)).toEqual({
      status: "taken",
    });
    expect((await getPublicDomain(actor("outsider"), teamspace)).status).toBe(
      "ok",
    );
    expect((await getPublicDomain(owner, teamspace)).status).toBe("not_found");
  });

  it("is confirmed by the worker with the record of the name server", async () => {
    const domain = name("worker");
    const { record } = await set(domain);
    await dns(
      `/set?name=${record.name}&value=${encodeURIComponent(record.value)}`,
    );
    // It may have looked before the record was there.
    admin(
      `UPDATE app.public_domain SET checked_at = NULL WHERE share_id = '${shareId}';`,
    );
    await waitFor(
      () => getPublicDomain(owner, team.teamspace),
      (result) => result.status === "ok" && result.domain?.state === "verified",
      120_000,
    );
    expect(ask(domain)).toBe(200);
  }, 150_000);
});

describe("the check for the reverse proxy", () => {
  it("knows no other domain and is not reached over the port of the app", async () => {
    expect(ask(name("unbekannt"))).toBe(404);
    const response = await fetch(new URL(`/domain?domain=${DOMAIN}`, baseUrl), {
      redirect: "manual",
    });
    expect(response.status).not.toBe(200);
  });

  it("serves nothing while public shares rest, and nothing after the share ends", async () => {
    const domain = name("ende");
    await set(domain);
    await check(found);
    const version = () =>
      Number(
        sql(
          `SELECT version FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
        ),
      );
    await allowPublicShares(owner, ws.own, {
      allowed: false,
      version: version(),
      confirmed: null,
    });
    expect(await getDomainLink(domain)).toBeNull();
    await allowPublicShares(owner, ws.own, {
      allowed: true,
      version: version(),
      confirmed: 2,
    });
    expect(await getDomainLink(domain)).not.toBeNull();
    await endPublicShare(
      owner,
      shareId,
      Number(
        sql(`SELECT version FROM app.public_share WHERE id = '${shareId}'`),
      ),
    );
    expect(await getDomainLink(domain)).toBeNull();
    expect(
      Number(
        sql(
          `SELECT count(*) FROM app.public_domain WHERE share_id = '${shareId}'`,
        ),
      ),
    ).toBe(0);
  });
});

describe("the app on the domain", () => {
  const space = randomUUID();
  const image = randomUUID();
  const domain = name("wissen");
  const HOME = `Öffentlicher Start ${run}`;
  const TEXT = `Inhalt der Datei ${run}`;
  const onDomain = publicAddresses("", true);
  const page = { home: "", child: "" };
  let file = "";
  let token = "";
  let cookie = "";
  type Answer = {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
  };
  /** Over node:http, because fetch sets Host itself. Each one from another address, as visitors come. */
  const visit = (
    path: string,
    headers: Record<string, string> = {},
    method = "GET",
  ) =>
    new Promise<Answer>((resolve, reject) => {
      const { hostname, port } = new URL(baseUrl);
      const sent = request({
        hostname,
        port,
        path,
        method,
        headers: {
          Host: domain,
          "X-Forwarded-For": `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(256)}`,
          ...headers,
        },
      });
      sent.on("error", reject);
      sent.on("upgrade", (_, socket) => {
        socket.destroy();
        resolve({ status: 101, headers: {}, text: "" });
      });
      sent.on("response", (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("error", reject);
        response.on("end", () => {
          const text = Buffer.concat(parts).toString("utf8");
          // Nowhere on the domain, whatever is asked for.
          const said = JSON.stringify(response.headers) + text;
          if ((headers.Host ?? domain) === domain) {
            expect(said.includes(token), `${method} ${path}`).toBe(false);
            expect(response.headers["set-cookie"], path).toBeUndefined();
          }
          resolve({
            status: response.statusCode!,
            headers: response.headers,
            text,
          });
        });
      });
      sent.end();
    });
  const homePath = () => onDomain.page({ id: page.home, title: HOME });
  const childPath = () => onDomain.page({ id: page.child, title: "Zweite" });
  const filePath = () => onDomain.file(page.home, file);
  const NOTHING = "Nicht gefunden\n";

  beforeAll(async () => {
    admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${space}', '${ws.own}', 'Kundenwissen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${space}', '${ws.own}', 'teamspace', m.user_id, m.role_id FROM app.place_member m WHERE m.place_id = '${team.teamspace}';`);
    file = (
      await ok(
        call(
          "member",
          "POST",
          `/teamspaces/${space}/files?name=plan-${run}.txt`,
          TEXT,
        ),
        201,
      )
    ).id;
    await filesScanned(ws.own);
    const create = (title: string, content: string, parentId?: string) =>
      ok(
        call("member", "POST", `/teamspaces/${space}/pages`, {
          ...newPage(title, content),
          parentId,
        }),
        201,
      );
    page.home = (await create(HOME, "")).id;
    page.child = (await create("Zweite", "Weiter unten", page.home)).id;
    const etag = (
      await call("member", "GET", `/pages/${page.home}/content`)
    ).headers.get("etag")!;
    const content = `Siehe :ref[x]{page="${page.child}"} und :ref[x]{file="${file}"}\n\n::image[Lageplan]{file="${file}"}`;
    await ok(
      call(
        "member",
        "PUT",
        `/pages/${page.home}/content`,
        { content },
        { "If-Match": etag },
      ),
    );
    const waiting = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE type = 'page_content' AND key IN ('${page.home}', '${page.child}') AND status IN ('queued', 'running')`,
        ),
      (count) => count === "0",
      90_000,
      200,
    );
    expect(waiting).toBe("0");
    admin(`INSERT INTO app.symbol (page_id, workspace_id) VALUES ('${page.child}', '${ws.own}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state) VALUES
  ('${image}', '${page.child}', 'image/png', 1, repeat('0', 64), 'P', 'clean');
UPDATE app.symbol SET shows_image = true, image_id = '${image}' WHERE id = '${page.child}';`);
    const shared = await publish(owner, { kind: "teamspace", id: space });
    expect(shared.status).toBe("published");
    await set(domain, space);
    expect((await check(found, space)).state).toBe("verified");
    token = (await getDomainLink(domain))!;
    expect(token).toEqual(expect.any(String));
    // The app looks for new ones every few seconds.
    await waitFor(
      () => visit("/anmelden"),
      ({ status }) => status === 404,
      15_000,
      500,
    );

    const secret = compose([
      "exec",
      "-T",
      "app",
      "printenv",
      "BETTER_AUTH_SECRET",
    ]).trim();
    const session = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(session)
      .digest("base64");
    cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
    admin(
      `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.owner}');`,
    );
  }, 200_000);

  it("shows the pages at addresses that can be read", async () => {
    for (const path of ["/", homePath()]) {
      const { status, headers, text } = await visit(path);
      expect(status, path).toBe(200);
      expect(text).toContain("Kundenwissen");
      expect(text).toContain(`<title>${HOME}</title>`);
      expect(text).toContain(`<a href="${childPath()}">Zweite</a>`);
      expect(text).toContain(`<a href="${filePath()}">plan-${run}.txt</a>`);
      expect(text).toContain(`<img src="${filePath()}" alt="Lageplan"`);
      expect(text).toContain(`src="${onDomain.symbol(image)}"`);
      // Nothing that leads to the app.
      expect(text).not.toMatch(/manifest\.webmanifest|apple-icon|"\/s\//);
      expect(text).not.toMatch(/<(meta|link)[^>]*Qatlas One/i);
      expect(headers["cache-control"]).toBe("no-store");
      expect(headers["referrer-policy"]).toBe("no-referrer");
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["content-security-policy"]).toContain(
        "frame-ancestors 'none'",
      );
      // What the page needs of the build.
      const script = /src="(\/_next\/static\/[^"]+\.js[^"]*)"/.exec(text)![1]!;
      expect((await visit(script)).status).toBe(200);
    }
    expect(homePath()).toContain(`/oeffentlicher-start-${run}-`);
    const child = await visit(childPath());
    expect(child.status).toBe(200);
    expect(child.text).toContain("Weiter unten");
    expect((await visit("/", {}, "HEAD")).status).toBe(200);
    expect((await visit("/icon/192")).headers["content-type"]).toBe(
      "image/png",
    );
  });

  it("gives its data without the link as well", async () => {
    let path = homePath();
    let data = await visit(path, { RSC: "1" });
    for (let i = 0; i < 3 && data.status === 307; i++) {
      path = String(data.headers.location);
      expect(path.startsWith(homePath())).toBe(true);
      data = await visit(path, { RSC: "1" });
    }
    expect(data.status).toBe(200);
    expect(data.headers["content-type"]).toContain("text/x-component");
    expect(data.text).toContain("Kundenwissen");
  });

  it("gives files and images", async () => {
    const plan = await visit(filePath());
    expect(plan.status).toBe(200);
    expect(plan.text).toBe(TEXT);
    expect(plan.headers["content-disposition"]).toContain(`plan-${run}.txt`);
    expect(plan.headers["cache-control"]).toBe("no-store");
    expect((await visit(filePath(), { Range: "bytes=0-5" })).text).toBe(
      "Inhalt",
    );
    const symbol = await visit(onDomain.symbol(image));
    expect(symbol.status).toBe(200);
    expect(symbol.headers["content-type"]).toBe("image/png");
  });

  it("sends an old title on, on the same domain", async () => {
    const id = page.home.replaceAll("-", "");
    for (const path of [`/${id}`, `/alter-titel-${id}`, `/X-${id}`]) {
      const { status, headers } = await visit(path);
      expect(status, path).toBe(307);
      expect(headers.location, path).toBe(homePath());
    }
    // Next.js itself, in front of everything.
    for (const path of [
      `${homePath()}/`,
      `/${homePath()}`,
      "/konto/",
      "//fremd.test/%2e%2e",
      "/\\fremd.test",
    ]) {
      const { status, headers } = await visit(path);
      expect(status, path).toBe(308);
      expect(headers.location, path).toMatch(/^\/(?![/\\])/);
    }
  });

  it("knows only what belongs to its own teamspace", async () => {
    const other = randomUUID();
    for (const path of [
      onDomain.page({ id: team.page, title: "x" }),
      onDomain.page({ id: other, title: "x" }),
      onDomain.file(page.child, file),
      onDomain.file(page.home, team.file),
      onDomain.symbol(other),
    ]) {
      const { status, headers } = await visit(path);
      expect(status, path).toBe(404);
      expect(headers["x-robots-tag"], path).toBe("noindex, nofollow");
      expect(headers["cache-control"], path).toBe("no-store");
    }
  });

  it("says to search engines what the share says", async () => {
    const paths = ["/", homePath(), filePath(), onDomain.symbol(image)];
    for (const path of paths) {
      expect((await visit(path)).headers["x-robots-tag"], path).toBe(
        "noindex, nofollow",
      );
    }
    expect((await visit("/robots.txt")).text).toContain("Disallow: /\n");
    const [id, version] = sql(
      `SELECT id, version FROM app.public_share WHERE teamspace_id = '${space}'`,
    ).split("|");
    const changed = await changePublicShare(owner, id!, {
      version: Number(version),
      searchable: true,
    });
    expect(changed.status).toBe("changed");
    for (const path of paths) {
      expect((await visit(path)).headers["x-robots-tag"], path).toBeUndefined();
    }
    expect((await visit("/robots.txt")).text).toBe(
      "User-agent: *\nDisallow:\n",
    );
  });

  it("has nothing else, whoever asks", async () => {
    const upload = `/api/v1/teamspaces/${space}/files?name=fremd.txt`;
    const known: Record<string, string>[] = [
      {},
      { Cookie: cookie },
      { Authorization: `Bearer ${tokens.owner.token}` },
    ];
    // Both are good ones, elsewhere.
    const instance = new URL(baseUrl).host;
    for (const headers of known.slice(1)) {
      const { status } = await visit("/api/v1/me", {
        Host: instance,
        ...headers,
      });
      expect(status).toBe(200);
    }
    for (const headers of known) {
      for (const path of [
        "/anmelden",
        "/konto",
        "/admin",
        "/lizenzen",
        "/einladung/x",
        publicSharePath("u".repeat(32)),
        guestBoardPath(randomUUID()),
        `/workspaces/${ws.own}/wissen`,
        `/eigene-domain/${domain}`,
        "/api/health",
        "/api/auth/get-session",
        "/api/v1/me",
        "/mcp",
        `/api/v1/pages/${page.home}`,
        `/api/v1/files/${file}/content`,
        "/sw.js",
        "/manifest.webmanifest",
        "/favicon.ico",
        "/icon/512",
      ]) {
        const { status, text } = await visit(path, headers);
        expect(status, path).toBe(404);
        expect(text, path).toBe(NOTHING);
      }
      // Past the proxy of the app.
      for (const [method, path] of [
        ["POST", upload],
        ["GET", `/api/v1/pages/${page.home}/symbol/image`],
        ["GET", `/api/v1/boards/${randomUUID()}/content`],
      ] as const) {
        const { status, text } = await visit(
          path,
          { "Idempotency-Key": randomUUID(), ...headers },
          method,
        );
        expect(status, path).toBe(404);
        expect(text, path).toBe("");
      }
      for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
        const sent = { ...headers, "Next-Action": "a".repeat(42) };
        expect((await visit("/", sent, method)).status, method).toBe(404);
      }
    }
    // Its own link, which the answer must not repeat either.
    for (const path of [
      publicSharePath(token),
      publicFilePath(token, page.home, file),
    ]) {
      expect((await visit(path)).text).toBe(NOTHING);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.file WHERE name = 'fremd.txt' AND workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
  });

  it("opens no connection to pages", async () => {
    const { status } = await visit(collabPath(page.home), {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      Origin: `https://${domain}`,
      Cookie: cookie,
    });
    expect([403, 404]).toContain(status);
  });

  it("is chosen by the host alone, and the instance stays as it is", async () => {
    const instance = new URL(baseUrl).host;
    for (const headers of [
      { Host: `${domain.toUpperCase()}.:8443` },
      { Host: "app:3000", "X-Forwarded-Host": domain },
      { Host: instance, "X-Forwarded-Host": domain },
      { Host: domain, "X-Forwarded-Host": name("unbekannt") },
    ] as Record<string, string>[]) {
      expect((await visit("/", headers)).text).toContain("Kundenwissen");
      expect((await visit("/anmelden", headers)).text).toBe(NOTHING);
    }
    const link = await visit(publicSharePath(token), { Host: instance });
    expect(link.status).toBe(200);
    expect(link.text).toContain(`href="${publicSharePath(token, page.child)}"`);
    expect((await visit("/anmelden", { Host: instance })).status).toBe(200);
    expect(
      (await visit(`/eigene-domain/${domain}`, { Host: instance })).status,
    ).toBe(404);
  });

  it("changes nothing under a name that never was confirmed", async () => {
    const entered = name("eingetragen");
    await set(entered, second);
    for (const headers of [
      { Host: name("unbekannt") },
      { Host: name("unbekannt"), "X-Forwarded-Host": new URL(baseUrl).host },
      // Whoever enters a name without a proof takes it from nobody.
      { Host: entered },
    ] as Record<string, string>[]) {
      for (const path of ["/anmelden", publicSharePath(token), "/api/health"]) {
        expect((await visit(path, headers)).status, path).toBe(200);
      }
      const bearer = { Authorization: `Bearer ${tokens.owner.token}` };
      const me = await visit("/api/v1/me", { ...headers, ...bearer });
      expect(me.status).toBe(200);
      const image = await visit(`/api/v1/pages/${page.home}/symbol/image`, {
        ...headers,
        ...bearer,
      });
      expect(image.text).not.toBe("");
      expect((await visit(`/eigene-domain/${domain}`, headers)).status).toBe(
        404,
      );
    }
    expect(ask(entered)).toBe(404);
  });

  it("is not found once the share ends", async () => {
    const [id, version] = sql(
      `SELECT id, version FROM app.public_share WHERE teamspace_id = '${space}'`,
    ).split("|");
    expect((await visit("/")).status).toBe(200);
    await endPublicShare(owner, id!, Number(version));
    for (const path of ["/", childPath(), filePath(), onDomain.symbol(image)]) {
      expect((await visit(path)).status, path).toBe(404);
    }
    const last = await waitFor(
      () => visit("/robots.txt"),
      ({ status }) => status === 404,
      15_000,
      500,
    );
    expect(last.text).toBe(NOTHING);
    // For good: not even the sign-in of the instance is there now.
    for (const path of ["/", "/anmelden", "/api/health"]) {
      expect((await visit(path)).text, path).toBe(NOTHING);
    }
  });
});
