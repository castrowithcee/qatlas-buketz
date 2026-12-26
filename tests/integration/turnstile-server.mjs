// Stands in for siteverify of Cloudflare Turnstile in the tests (compose.ci.yaml). It knows only what it is told:
// GET /widget?secret=&state= makes a widget, whose state is "ok", "down" for 503, "broken" for no JSON, "silent" for no
// answer at all, or "gone" as if it was deleted. GET /solve?secret=&hostname=&action= gives a token of it as a browser
// would get it, good for one time. GET /received returns every form that came in, with the names of its headers.
// TURNSTILE_PORT changes the port; the one in use is printed.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

/** What Cloudflare gives everybody for tests, with the code of what is refused. */
const TEST_SECRETS = {
  "1x0000000000000000000000000000000AA": null,
  "2x0000000000000000000000000000000AA": "invalid-input-response",
  "3x0000000000000000000000000000000AA": "timeout-or-duplicate",
};
const widgets = new Map();
const tokens = new Map();
const received = [];

function verify({ secret, response: token }) {
  const refuse = (code, more = {}, status = 200) => [
    status,
    { success: false, "error-codes": [code], messages: [], ...more },
  ];
  const good = { success: true, "error-codes": [], challenge_ts: new Date() };
  if (secret in TEST_SECRETS) {
    const metadata = { result_with_testing_key: true };
    const code = TEST_SECRETS[secret];
    return code
      ? refuse(code, { metadata })
      : [200, { ...good, hostname: "example.com", metadata }];
  }
  if (!secret) return refuse("missing-input-secret", {}, 400);
  if (!widgets.has(secret)) return refuse("invalid-input-secret", {}, 400);
  const solved = tokens.get(token);
  if (solved?.secret !== secret) return refuse("invalid-input-response");
  if (solved.used) return refuse("timeout-or-duplicate");
  solved.used = true;
  const { hostname, action } = solved;
  return [200, { ...good, hostname, action, cdata: "", metadata: {} }];
}

createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, "http://turnstile");
  const say = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  if (pathname === "/widget") {
    const [secret, state] = ["secret", "state"].map((it) =>
      searchParams.get(it),
    );
    if (state === "gone") widgets.delete(secret);
    else widgets.set(secret, state);
    return say(200, {});
  }
  if (pathname === "/solve") {
    const token = `0.${randomUUID()}.${randomUUID()}`;
    tokens.set(token, Object.fromEntries(searchParams));
    return say(200, { token });
  }
  if (pathname === "/received") return say(200, received);
  if (pathname !== "/siteverify" || request.method !== "POST") {
    return say(200, {});
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const form = Object.fromEntries(
    new URLSearchParams(Buffer.concat(chunks).toString()),
  );
  received.push({ form, headers: request.headers });
  switch (widgets.get(form.secret)) {
    case "down":
      return say(503, {});
    case "broken":
      return say(200, "<html>");
    case "silent":
      return;
    default:
      return say(...verify(form));
  }
}).listen(Number(process.env.TURNSTILE_PORT ?? 80), function () {
  console.log(JSON.stringify({ http: this.address().port }));
});
