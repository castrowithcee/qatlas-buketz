import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  call,
  file,
  ids,
  names,
  ok,
  project,
  refused,
  run,
  scanned,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./dateiablage-daten";
import { baseUrl, compose } from "./stack";

// Looking at a file: its page, its content in parts and its earlier versions, against the running
// stack. Of the accounts editor and viewer are members of the project, stranger is in no workspace
// and outsider in another one.

const cookies = {} as Record<Name, string>;
const base = `/workspaces/${ws.own}/projekte/${project}/dateien`;
const strangers: Name[] = ["stranger", "outsider"];

type Info = {
  id: string;
  version: number;
  contentType: string;
  scanStatus: string;
};

async function send(
  path: string,
  body: Buffer,
  headers: Record<string, string> = {},
) {
  const made = await ok<Info>(
    fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.editor.token}`,
        "Idempotency-Key": randomUUID(),
        ...headers,
      },
      body: new Uint8Array(body),
    }),
    201,
  );
  await scanned(made.id);
  return made;
}
const upload = (name: string, body: Buffer | string) =>
  send(
    `projects/${project}/files?name=${encodeURIComponent(name)}`,
    Buffer.from(body),
  );
const content = (
  id: string,
  who: Name = "editor",
  headers: Record<string, string> = {},
) =>
  call(
    "GET",
    `files/${id}/content?disposition=inline`,
    who,
    undefined,
    headers,
  );
const restore = (id: string, number: number, version: number, who: Name) =>
  call("POST", `files/${id}/versions/${number}/restore`, who, undefined, {
    "If-Match": String(version),
  });

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function page(id: string, who: Name = "editor"): Promise<string> {
  const response = await get(`${base}/${id}`, who);
  expect(response.status, who).toBe(200);
  return response.text();
}
async function gone(id: string, ...accounts: Name[]) {
  for (const who of accounts) {
    expect((await get(`${base}/${id}`, who)).status, who).toBe(404);
    expect((await content(id, who)).status, who).toBe(404);
  }
}

/** A silent WAV of a few samples. */
const wav = Buffer.concat([
  Buffer.from(
    "RIFF\x34\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x40\x1f\0\0\x01\0\x08\0data\x10\0\0\0",
    "latin1",
  ),
  Buffer.alloc(16, 128),
]);
const html = `<!doctype html><script>alert("${run}")</script>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><title>${run}</title></svg>`;

beforeAll(async () => {
  setUp();
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  vi.stubEnv("BETTER_AUTH_SECRET", key);
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", key).update(token).digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  sql(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};`,
  );
});
afterAll(tearDown);

describe("looking at a file", () => {
  it("delivers HTML as a page only to a frame of the app, and only who sees the file", async () => {
    const source = `<!doctype html><link rel="prerender" href="/konto"><p>${run}</p>`;
    const made = await upload("entwurf.html", source);
    const framed = {
      "Sec-Fetch-Dest": "iframe",
      "Sec-Fetch-Site": "same-origin",
    };
    const ask = (
      kind: "pages" | "sources",
      who: Name | null,
      headers: Record<string, string> = framed,
      id = made.id,
    ) =>
      fetch(new URL(`/api/html-${kind}/${id}`, baseUrl), {
        headers: { ...headers, ...(who && { Cookie: cookies[who] }) },
        redirect: "manual",
      });

    for (const who of ["editor", "viewer"] as const) {
      const shown = await ask("pages", who);
      expect(shown.status, who).toBe(200);
      expect(shown.headers.get("content-type")).toBe(
        "text/html; charset=utf-8",
      );
      const policy = shown.headers.get("content-security-policy");
      expect(policy).toMatch(/^sandbox; default-src 'none';/);
      expect(policy).toContain(`frame-ancestors ${new URL(baseUrl).origin}`);
      expect(shown.headers.get("cache-control")).toContain("no-store");
      expect(shown.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await shown.text()).toBe(
        source.replace("<link", "<basefont").replace("/konto", "#/konto"),
      );

      const direct = await ask("pages", who, {});
      expect(direct.headers.get("content-type")).toBe(
        "application/octet-stream",
      );
      expect(direct.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(await direct.text()).toBe(source);
      expect(await (await ask("sources", who)).json()).toMatchObject({
        text: source,
        missing: { scripts: false, loaded: false },
      });
    }
    // Neither who has no right nor who has no session, and no token.
    for (const kind of ["pages", "sources"] as const) {
      for (const who of [...strangers, "reader"] as const) {
        const none = await ask(kind, who);
        expect(none.status, `${kind} ${who}`).toBe(404);
        expect(await none.text()).not.toContain(run);
      }
      expect((await ask(kind, null)).status).toBe(401);
      const { token } = tokens.editor;
      expect(
        (
          await ask(kind, null, {
            ...framed,
            Authorization: `Bearer ${token}`,
          })
        ).status,
      ).toBe(401);
      // What a browser loads ahead gets nothing, not even with the session.
      expect(
        (
          await ask(kind, "editor", {
            ...framed,
            "Sec-Purpose": "prefetch;prerender",
          })
        ).status,
      ).toBe(503);
    }

    // The new version stands at the same address.
    await send(`files/${made.id}/versions`, Buffer.from(`zweite ${run}`), {
      "If-Match": "1",
    });
    expect(await (await ask("pages", "viewer")).text()).toBe(`zweite ${run}`);

    const waiting = file(`wartet ${run}.html`, { onlyFor: "editor" });
    const blocked = file(`gesperrt ${run}.html`, {
      onlyFor: "editor",
      state: "blocked",
    });
    expect((await ask("pages", "editor", framed, blocked)).status).toBe(403);
    for (const id of [waiting, blocked]) {
      expect((await ask("pages", "viewer", framed, id)).status).toBe(404);
    }
  });

  describe("with its scripts, on the second domain", () => {
    const source = `<!doctype html><script>document.title = "${run}"</script>`;
    const start = (
      id: string,
      who: Name | null,
      headers: Record<string, string> = {},
    ) =>
      fetch(new URL(`/api/html-runs/${id}`, baseUrl), {
        method: "POST",
        headers: {
          "Sec-Fetch-Site": "same-origin",
          ...(who && { Cookie: cookies[who] }),
          ...headers,
        },
        redirect: "manual",
      });
    const addressOf = async (id: string, who: Name) =>
      new URL((await ok<{ url: string }>(start(id, who))).url);
    const open = (url: URL | string, headers: Record<string, string> = {}) =>
      fetch(url, {
        headers: { "Sec-Fetch-Dest": "iframe", ...headers },
        redirect: "manual",
      });
    async function nothing(answer: Promise<Response>, what?: string) {
      const response = await answer;
      expect(response.status, what).toBe(404);
      expect(await response.text(), what).toBe("");
      expect(response.headers.getSetCookie(), what).toEqual([]);
    }

    it("delivers it to a frame that has the address, and tells nobody else one", async () => {
      const made = await upload("skript.html", source);
      for (const who of ["editor", "viewer"] as const) {
        const url = await addressOf(made.id, who);
        expect(url.hostname).not.toBe(new URL(baseUrl).hostname);
        expect(url.href).not.toContain(ids[who]);
        const shown = await open(url);
        expect(shown.status, who).toBe(200);
        expect(await shown.text()).toBe(source);
        expect(shown.headers.getSetCookie()).toEqual([]);
        expect(shown.headers.get("cache-control")).toBe("no-store");
        expect(shown.headers.get("connection-allowlist")).toBe(
          "();webrtc=block",
        );
        const policy = shown.headers.get("content-security-policy");
        expect(policy).toMatch(/^sandbox allow-scripts; default-src 'none';/);
        expect(policy).toContain("connect-src 'none'");
        expect(policy).toContain(`frame-ancestors ${new URL(baseUrl).origin}`);
      }
      for (const who of [...strangers, "reader"] as const) {
        const none = await start(made.id, who);
        expect(none.status, who).toBe(404);
        expect(await none.text(), who).not.toContain("http");
      }
      expect((await start(made.id, null)).status).toBe(401);
      const Authorization = `Bearer ${tokens.editor.token}`;
      expect((await start(made.id, null, { Authorization })).status).toBe(401);
      for (const site of ["cross-site", "same-site", "none"]) {
        const headers = { "Sec-Fetch-Site": site };
        expect((await start(made.id, "editor", headers)).status).toBe(403);
      }
      // Neither what is no HTML nor what the scan has not released.
      const plain = await upload("text.txt", source);
      const waiting = file(`läuft nicht ${run}.html`, { onlyFor: "editor" });
      const blocked = file(`gesperrt ${run}.html`, {
        onlyFor: "editor",
        state: "blocked",
      });
      for (const id of [plain.id, waiting, blocked, randomUUID(), "x"]) {
        expect((await start(id, "editor")).status, id).toBe(404);
      }
    });

    it("delivers nothing for any other address, host or request", async () => {
      const { sealHtmlRun } = await import("@/lib/files/html-run");
      const made = await upload("skript.html", source);
      const url = await addressOf(made.id, "editor");
      const sealed = (
        run: Partial<Parameters<typeof sealHtmlRun>[0]> = {},
        now?: number,
      ) =>
        new URL(
          `/html/${sealHtmlRun({ accountId: ids.editor, fileId: made.id, version: 1, ...run }, now)}`,
          url,
        );
      // What is sealed here is the same as what the app seals.
      expect((await open(sealed())).status).toBe(200);
      await nothing(open(sealed({}, Date.now() - 61_000)), "over");
      for (const who of [...strangers, "reader"] as const) {
        await nothing(open(sealed({ accountId: ids[who] })), who);
      }
      const blocked = file(`gesperrt ${run}.html`, {
        onlyFor: "editor",
        state: "blocked",
      });
      await nothing(open(sealed({ fileId: blocked })), "blocked");
      const at = url.href.length - 30;
      const letter = url.href[at] === "A" ? "B" : "A";
      await nothing(
        open(url.href.slice(0, at) + letter + url.href.slice(at + 1)),
        "changed",
      );
      vi.resetModules();
      vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
      const other = await import("@/lib/files/html-run");
      const foreign = other.sealHtmlRun({
        accountId: ids.editor,
        fileId: made.id,
        version: 1,
      });
      await nothing(open(new URL(`/html/${foreign}`, url)), "other instance");

      for (const path of ["/", "/anmelden", "/konto", "/api/v1/me", "/html/"]) {
        await nothing(
          open(new URL(path, url), { Cookie: cookies.editor }),
          path,
        );
      }
      for (const headers of [
        { "Sec-Fetch-Dest": "document" },
        { "Sec-Purpose": "prefetch;prerender" },
      ] as Record<string, string>[]) {
        await nothing(open(url, headers), JSON.stringify(headers));
      }
      await nothing(fetch(url), "no browser");
      await nothing(fetch(url, { method: "POST" }), "POST");
      // The same port under the name of the app, and the app under that of the second domain.
      const wrongHost = new URL(url);
      wrongHost.hostname = new URL(baseUrl).hostname;
      await nothing(open(wrongHost), "wrong host");
      const wrongPort = new URL(baseUrl);
      wrongPort.hostname = url.hostname;
      for (const path of [
        "/",
        "/anmelden",
        "/api/health",
        "/mcp",
        url.pathname,
      ]) {
        await nothing(open(new URL(path, wrongPort)), path);
      }
      await nothing(
        fetch(new URL(`/api/v1/projects/${project}/files`, wrongPort), {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.editor.token}` },
        }),
        "upload",
      );
      expect((await open(url)).status).toBe(200);
    });

    it("ends with the version, the right and the account", async () => {
      const made = await upload("skript.html", source);
      const old = await addressOf(made.id, "writer");
      await send(`files/${made.id}/versions`, Buffer.from(`zweite ${run}`), {
        "If-Match": "1",
      });
      await nothing(open(old), "version");
      const url = await addressOf(made.id, "writer");
      expect(await (await open(url)).text()).toBe(`zweite ${run}`);

      const role = sql(
        `DELETE FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.writer}' RETURNING role_id`,
      );
      await nothing(open(url), "right");
      expect((await start(made.id, "writer")).status).toBe(404);
      sql(
        `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${project}', '${ws.own}', 'project', '${ids.writer}', '${role}')`,
      );
      expect((await open(url)).status).toBe(200);
      sql(
        `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.writer}'`,
      );
      await nothing(open(url), "account");
    });
  });

  it("shows HTML and SVG as their source and never delivers them as such", async () => {
    for (const [name, source] of [
      ["seite.html", html],
      ["logo.svg", svg],
    ] as const) {
      const made = await upload(name, source);
      expect(made.contentType).toBe("application/octet-stream");
      const answer = await content(made.id);
      expect(answer.headers.get("content-type")).toBe(
        "application/octet-stream",
      );
      expect(answer.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
      expect(answer.headers.get("content-security-policy")).toContain(
        "sandbox",
      );
      await answer.body?.cancel();
      const opened = await page(made.id, "viewer");
      expect(opened).toContain("&lt;");
      expect(opened).toContain(run);
      expect(opened).not.toContain(source);
      await gone(made.id, ...strangers);
    }
  });

  it("shows only the start of a large text and says so", async () => {
    const line = `${"x".repeat(99)}\n`;
    const made = await upload(
      "gross.txt",
      `Anfang-${run}\n${line.repeat(500_000)}Ende-${run}`,
    );
    const opened = await page(made.id);
    expect(opened).toContain(`Anfang-${run}`);
    expect(opened).not.toContain(`Ende-${run}`);
    expect(opened).toContain("Gekürzt");
    expect(opened.length).toBeLessThan(1_000_000);
  });

  it("delivers audio in place and in parts, checking the rights every time", async () => {
    const made = await upload("ton.wav", wav);
    expect(made.contentType).toBe("audio/wav");
    const whole = await content(made.id);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-disposition")).toMatch(/^inline/);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(wav);

    const part = await content(made.id, "viewer", { Range: "bytes=4-11" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 4-11/${wav.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(wav.subarray(4, 12));
    const beyond = await content(made.id, "viewer", {
      Range: `bytes=${wav.length}-`,
    });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-range")).toBe(`bytes */${wav.length}`);
    for (const headers of <Record<string, string>[]>[
      { Range: "bytes=0-1,4-5" },
      { Range: "bytes=0-1", "If-Range": '"99"' },
    ]) {
      const answer = await content(made.id, "viewer", headers);
      expect(answer.status).toBe(200);
      await answer.body?.cancel();
    }
    for (const who of strangers) {
      expect((await content(made.id, who, { Range: "bytes=0-1" })).status).toBe(
        404,
      );
    }
    expect(await page(made.id)).toContain("<audio");
  });

  it("restores an earlier version as a new one for who may edit", async () => {
    const made = await upload("plan.txt", `erste ${run}`);
    await send(`files/${made.id}/versions`, Buffer.from(`zweite ${run}`), {
      "If-Match": "1",
    });

    // Earlier versions are only for who may edit.
    expect(await page(made.id)).toContain("Version 1 wiederherstellen");
    const reader = await page(made.id, "viewer");
    expect(reader).not.toContain("Version 1");
    expect(reader).toContain("Version 2");

    await refused(restore(made.id, 1, 2, "viewer"), 403);
    for (const who of strangers) {
      await refused(restore(made.id, 1, 2, who), 404);
    }
    await refused(restore(made.id, 1, 1, "editor"), 409);
    await refused(restore(made.id, 2, 2, "editor"), 404);
    await refused(restore(made.id, 7, 2, "editor"), 404);

    const restored = await ok<Info>(restore(made.id, 1, 2, "editor"), 201);
    expect(restored.version).toBe(3);
    await scanned(made.id);
    expect(await (await content(made.id, "viewer")).text()).toBe(
      `erste ${run}`,
    );
  });

  it("delivers nothing of a blocked file or of one that others still wait for", async () => {
    const waiting = file(`wartet ${run}.txt`, { onlyFor: "editor" });
    expect(await page(waiting)).toContain("Diese Datei wird noch geprüft");
    await gone(waiting, "viewer", ...strangers);

    const blocked = file(`gesperrt ${run}.txt`, {
      onlyFor: "editor",
      state: "blocked",
    });
    expect(await page(blocked)).toContain("Diese Datei ist gesperrt");
    expect((await content(blocked)).status).toBe(403);
    await gone(blocked, "viewer", ...strangers);
  });
});
