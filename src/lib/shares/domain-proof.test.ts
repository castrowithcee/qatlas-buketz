import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { lookupProof } from "./domain-proof";

// Against the name server of the integration tests.
let stub: ChildProcess;
let env: Record<string, string>;
let http = "";

beforeAll(async () => {
  stub = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL("../../../tests/integration/dns-server.mjs", import.meta.url),
      ),
    ],
    { env: { ...process.env, DNS_PORT: "0", HTTP_PORT: "0" } },
  );
  const [line] = await once(stub.stdout!, "data");
  const ports = JSON.parse(String(line)) as { dns: number; http: number };
  env = { DOMAIN_TEST_DNS: `127.0.0.1:${ports.dns}` };
  http = `http://127.0.0.1:${ports.http}`;
});
afterAll(() => {
  stub.kill();
});

const set = (path: string) => fetch(`${http}${path}`);

it("finds the value, and tells a missing record from no answer", async () => {
  const look = () => lookupProof("docs.example", "value-1", env);
  expect(await look()).toBe("absent");
  await set("/set?name=_qatlas-one.docs.example&value=another");
  expect(await look()).toBe("absent");
  await set("/set?name=_qatlas-one.docs.example&value=value-1");
  expect(await look()).toBe("found");
  await set("/fail?name=_qatlas-one.docs.example");
  expect(await look()).toBe("unknown");
}, 30_000);
