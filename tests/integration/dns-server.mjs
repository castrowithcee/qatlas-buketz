// The name server of the domain tests, started by compose.ci.yaml. It answers TXT queries from
// records set over HTTP: GET /set?name=&value= adds one, /remove?name= removes them, /fail?name=
// answers SERVFAIL. DNS_PORT and HTTP_PORT change the ports; the ports in use are printed.
import { createSocket } from "node:dgram";
import { createServer } from "node:http";

const records = new Map();
const failing = new Set();

const dns = createSocket("udp4");
dns.on("message", (query, from) => {
  const labels = [];
  let at = 12;
  while (query[at]) {
    labels.push(query.toString("latin1", at + 1, at + 1 + query[at]));
    at += 1 + query[at];
  }
  const question = query.subarray(12, at + 5);
  const name = labels.join(".").toLowerCase();
  const isTxt = query.readUInt16BE(at + 1) === 16;
  const values = isTxt ? (records.get(name) ?? []) : [];
  const code = failing.has(name) ? 2 : records.has(name) ? 0 : 3;
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  header.writeUInt16BE(0x8180 | code, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(code ? 0 : values.length, 6);
  const answers = (code ? [] : values).map((value) => {
    const head = Buffer.alloc(13);
    head.writeUInt16BE(0xc00c, 0);
    head.writeUInt16BE(16, 2);
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(value.length + 1, 10);
    head.writeUInt8(value.length, 12);
    return Buffer.concat([head, Buffer.from(value, "latin1")]);
  });
  dns.send(
    Buffer.concat([header, question, ...answers]),
    from.port,
    from.address,
  );
});

const http = createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, "http://dns");
  const name = searchParams.get("name")?.toLowerCase();
  if (pathname === "/set") {
    failing.delete(name);
    records.set(name, [
      ...(records.get(name) ?? []),
      searchParams.get("value"),
    ]);
  } else if (pathname === "/remove") {
    failing.delete(name);
    records.delete(name);
  } else if (pathname === "/fail") {
    failing.add(name);
  }
  response.end();
});

dns.bind(Number(process.env.DNS_PORT ?? 53), () => {
  http.listen(Number(process.env.HTTP_PORT ?? 80), () =>
    console.log(
      JSON.stringify({ dns: dns.address().port, http: http.address().port }),
    ),
  );
});
