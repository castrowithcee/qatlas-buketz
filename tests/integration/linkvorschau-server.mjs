// The foreign web server of the link preview tests, started by compose.ci.yaml. GET /_log lists the
// requests it got with their headers, GET /_reset empties that list. POST /_put?path=/<path> makes the body
// what it answers there from then on, whatever it is, and with ?status=<status> its status. Https on port 443.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';

const page = (image, extra = "") =>
  `<!doctype html><html><head><meta charset="utf-8">${extra}` +
  `<meta property="og:title" content="Test &lt;b&gt;page&lt;/b&gt;">` +
  `<meta name="description" content="A page for the link preview tests">` +
  `<meta property="og:site_name" content="Testsite">` +
  `<meta property="og:image" content="${image}">` +
  `<link rel="icon" href="/icon.png"></head><body>Text</body></html>`;

const redirect = (location, headers = {}) => [
  302,
  { Location: location, ...headers },
];
const html = (body, type = "text/html; charset=utf-8") => [
  200,
  { "Content-Type": type },
  body,
];

const routes = {
  "/page": () => html(page("/image.png")),
  "/image.png": () => [200, { "Content-Type": "image/png" }, PNG],
  "/icon.png": () => [200, { "Content-Type": "image/png" }, PNG],
  "/redirect": () => redirect("/page"),
  "/redirect-private": () => redirect("http://127.0.0.1/"),
  // A name the fetcher can resolve, on the network it shares with the worker.
  "/redirect-internal": () => redirect("http://worker/"),
  "/redirect-private-tls": () => redirect("https://127.0.0.1/"),
  "/redirect-internal-tls": () => redirect("https://worker/"),
  "/set-cookie": () => redirect("/page", { "Set-Cookie": "session=1; Path=/" }),
  "/svg-page": () => html(page("/image.svg")),
  "/image.svg": () => [200, { "Content-Type": "image/svg+xml" }, SVG],
  "/disguised-page": () => html(page("/disguised.png")),
  "/disguised.png": () => [
    200,
    { "Content-Type": "image/png" },
    "<html><script>alert(1)</script></html>",
  ],
  "/charset": () =>
    html(
      Buffer.from("<title>Gr\xfc\xdfe</title>", "latin1"),
      "text/html; charset=windows-1252",
    ),
};

let requests = [];
const put = new Map();

async function answer(request, response) {
  const url = new URL(request.url, "http://site");
  const path = url.pathname;
  if (path === "/_put") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    put.set(url.searchParams.get("path"), [
      Number(url.searchParams.get("status") ?? 200),
      Buffer.concat(chunks),
    ]);
    response.end();
    return;
  }
  if (path === "/_log" || path === "/_reset") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(requests));
    if (path === "/_reset") requests = [];
    return;
  }
  requests.push({ path: request.url, headers: request.headers });

  // Both never end: one as fast as it is read, one drop by drop.
  if (path === "/endless" || path === "/trickle") {
    response.writeHead(200, { "Content-Type": "text/html" });
    if (path === "/trickle") {
      const timer = setInterval(() => response.write(" "), 500);
      response.on("close", () => clearInterval(timer));
      return;
    }
    const chunk = Buffer.alloc(64 * 1024, " ");
    const fill = () => {
      while (!response.destroyed && response.write(chunk));
    };
    response.on("drain", fill);
    fill();
    return;
  }

  if (put.has(path)) {
    const [status, body] = put.get(path);
    response.writeHead(status, { "Content-Type": "text/calendar" });
    response.end(body);
    return;
  }
  const [status, headers, body] = routes[path]?.() ?? [404, {}];
  response.writeHead(status, headers);
  response.end(body);
}

createServer(answer).listen(80);
createTlsServer(
  { key: readFileSync("/tls/key.pem"), cert: readFileSync("/tls/cert.pem") },
  answer,
).listen(443);
