// The server the webhook tests send to (compose.ci.yaml). The first part of the path says how it
// answers: /ok/<key>, /fail/<key> with 500 and /redirect/<key> to /ok/<key>. GET /received/<key>
// returns what arrived under any of them.
import { createServer } from "node:http";

const received = new Map();

createServer(async (request, response) => {
  const [, kind, key] = request.url.split(/[/?]/);
  if (kind === "received") {
    response.end(JSON.stringify(received.get(key) ?? []));
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  const { method, headers } = request;
  received.set(key, [
    ...(received.get(key) ?? []),
    { kind, method, headers, body },
  ]);
  response.writeHead(kind === "ok" ? 200 : kind === "redirect" ? 302 : 500, {
    location: `/ok/${key}`,
  });
  response.end(`answer of ${key}`);
}).listen(8080);
