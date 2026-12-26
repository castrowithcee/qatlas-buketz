// The server the webhook tests send to (compose.ci.yaml), over https also the push service of the tests.
// The first part of the path says how it answers: /ok/<key>, /fail/<key> with 500, /gone/<key> with 410
// and /redirect/<key> to /ok/<key>. /later/<key> hangs up on the first request and takes the others.
// GET /received/<key> returns what arrived under any of them.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";

const STATUS = { ok: 200, later: 200, fail: 500, gone: 410, redirect: 302 };
const received = new Map();
const hungUp = new Set();

async function answer(request, response) {
  const [, kind, key] = request.url.split(/[/?]/);
  if (kind === "received") {
    response.end(JSON.stringify(received.get(key) ?? []));
    return;
  }
  if (kind === "later" && !hungUp.has(key)) {
    hungUp.add(key);
    request.socket.destroy();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const { method, headers } = request;
  received.set(key, [
    ...(received.get(key) ?? []),
    // A message to a phone is no text.
    {
      kind,
      method,
      headers,
      body: raw.toString(),
      base64: raw.toString("base64"),
    },
  ]);
  response.writeHead(STATUS[kind] ?? 500, { location: `/ok/${key}` });
  response.end(`answer of ${key}`);
}

createServer(answer).listen(8080);
createTlsServer(
  {
    key: readFileSync("/tls/key.pem"),
    cert: readFileSync("/tls/cert.pem"),
  },
  answer,
).listen(8443);
