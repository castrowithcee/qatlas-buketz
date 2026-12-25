import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { listNotifications } from "@/lib/notifications";
import {
  allowPublicShares,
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
  ids,
  setUp,
  sql,
  tearDown,
  team,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, waitFor } from "./stack";

// The domain of a public teamspace: who may manage it, how it is proven and lost, and what the check
// for the reverse proxy says. The operations run against the runtime role through psql-db.ts with a
// lookup of their own, the worker asks the name server of the stack. The owner of the workspace
// manages the teamspace, member and colleague edit there.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.stubEnv("PUBLIC_URL", "https://buketz.example.test");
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
/** As the reverse proxy in the same network asks. The status, as wget tells it. */
function ask(domain: string): number {
  return Number(
    compose([
      "exec",
      "-T",
      "app",
      "sh",
      "-c",
      `wget -q -S -O /dev/null "http://127.0.0.1:3003/domain?domain=$1" 2>&1 | grep -o 'HTTP/1.1 [0-9]*' | cut -d' ' -f2`,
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
      ["buketz.example.test", "instance_domain"],
      ["a.buketz.example.test", "instance_domain"],
      ["example.test", "instance_domain"],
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
