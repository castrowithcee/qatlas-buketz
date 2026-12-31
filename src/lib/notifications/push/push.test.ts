import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Outcome } from "@/lib/webhooks/send";
import { pushBrowser } from "./test-browser";
import type { Notification } from "../index";
import { judgeAnswer } from "./answer";
import { announcePushKey, deliverPush } from "./deliver";
import { pushDeviceName, pushEndpoint } from "./devices";
import { pushContact, readPushKey } from "./key";
import { DEFAULT_QUIET_HOURS } from "../quiet-hours-rules";
import { pushMessage } from "./message";

const {
  query,
  send,
  getNotification,
  getNotificationSettings,
  getQuietHours,
  countBadge,
  log,
} = vi.hoisted(() => ({
  query: vi.fn(),
  send: vi.fn(),
  getNotification: vi.fn(),
  getNotificationSettings: vi.fn(),
  getQuietHours: vi.fn(),
  countBadge: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/log", () => ({ log }));
vi.mock("@/lib/webhooks/send", () => ({ send }));
vi.mock("@/lib/instance-settings", () => ({
  getInstanceSetting: async () => [],
}));
vi.mock("../index", () => ({ getNotification, getNotificationSettings }));
vi.mock("../badge", () => ({ countBadge }));
vi.mock("../quiet-hours", () => ({ getQuietHours }));

const newKey = () => randomBytes(32).toString("hex");
const item: Notification = {
  id: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10",
  event: "assignment",
  events: ["assignment"],
  count: 1,
  actor: {
    type: "account",
    tokenName: null,
    account: { id: "a", name: "Anna Beck" },
  },
  workspaceId: "w",
  projectId: "p",
  projectName: "Haus",
  teamspaceId: null,
  personalId: null,
  taskId: "t",
  taskTitle: "Dach",
  taskShortId: "WEB-1",
  pageId: null,
  pageTitle: null,
  baseEntryId: null,
  baseEntryName: null,
  baseTableId: null,
  baseId: null,
  baseName: null,
  commentId: null,
  blockId: null,
  deadlines: null,
  inspection: null,
  workspace: null,
  domain: null,
  publicApp: null,
  workspaceAgent: null,
  apiToken: null,
  review: null,
  alert: null,
  chat: null,
  createdOn: "2090-05-09",
  createdAt: null,
  readAt: null,
};

describe("the key", () => {
  it("gives the pair of a private key in hex", () => {
    const hex = newKey();
    const curve = createECDH("prime256v1");
    curve.setPrivateKey(hex, "hex");
    const key = readPushKey({ VAPID_PRIVATE_KEY: hex });
    expect(key).toEqual({
      publicKey: curve.getPublicKey().toString("base64url"),
      privateKey: Buffer.from(hex, "hex").toString("base64url"),
    });
    expect(readPushKey({ VAPID_PRIVATE_KEY: ` ${hex}\n` })).toEqual(key);
    // Also one that starts with zeros keeps its length.
    expect(
      readPushKey({ VAPID_PRIVATE_KEY: `0000${hex.slice(4)}` }),
    ).toMatchObject({ privateKey: expect.stringMatching(/^AA.{41}$/) });
  });

  it("may be missing or wrong without an error", () => {
    expect(readPushKey({})).toBe("missing");
    expect(readPushKey({ VAPID_PRIVATE_KEY: "" })).toBe("missing");
    for (const wrong of ["x".repeat(64), "ab", "0".repeat(64), "f".repeat(64)])
      expect(readPushKey({ VAPID_PRIVATE_KEY: wrong }), wrong).toBe("invalid");
  });

  it("names a contact that push services take", () => {
    const PUBLIC_URL = "http://127.0.0.1:3000";
    const mail = ["b", "x.example"].join("@");
    expect(pushContact({ PUBLIC_URL: "https://b.example" })).toBe(
      "https://b.example",
    );
    expect(pushContact({ PUBLIC_URL, MAIL_FROM: `Qatlas One <${mail}>` })).toBe(
      `mailto:${mail}`,
    );
    expect(pushContact({ PUBLIC_URL, MAIL_FROM: mail })).toBe(`mailto:${mail}`);
    expect(pushContact({ PUBLIC_URL })).toBeNull();
  });
});

describe("a device", () => {
  it("is reached at a public address with https only", () => {
    const url = "https://push.example/send/1?k=2";
    expect(pushEndpoint(url, [])).toBe(url);
    for (const refused of [
      "http://push.example/1",
      `https://${["u:p", "push.example"].join("@")}/1`,
      "https://127.0.0.1/1",
      "https://localhost/1",
      "https://10.0.0.1/1",
      "https://[::1]/1",
      "https://169.254.169.254/1",
      "file:///etc/passwd",
      "push",
    ])
      expect(pushEndpoint(refused, []), refused).toBeNull();
    expect(pushEndpoint("https://10.0.0.1/1", ["10.0.0.0/8"])).not.toBeNull();
    expect(pushEndpoint("https://127.0.0.1/1", ["10.0.0.0/8"])).toBeNull();
  });

  it("gets a name from its User-Agent", () => {
    const names = [
      [
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
        "Chrome auf Android",
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
        "Safari auf iPhone",
      ],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        "Edge auf Windows",
      ],
      [
        "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
        "Firefox auf Linux",
      ],
      ["curl/8.0", "Unbekanntes Gerät"],
      [null, "Unbekanntes Gerät"],
    ] as const;
    for (const [agent, name] of names) expect(pushDeviceName(agent)).toBe(name);
  });
});

describe("the message", () => {
  it("names who, what and the title and leads through the notification", () => {
    expect(pushMessage(item)).toEqual({
      id: item.id,
      title: "Anna Beck",
      body: "Dir zugewiesen: „Dach“",
      url: `/hinweise/${item.id}`,
    });
    expect(
      pushMessage({
        ...item,
        actor: null,
        event: "status",
        events: ["status"],
      }),
    ).toMatchObject({ title: "Qatlas One", body: "Status geändert: „Dach“" });
    expect(pushMessage({ ...item, event: "mention" }).body).toBe(
      "hat dich in „Dach“ erwähnt",
    );
  });

  it("cuts long titles between characters", () => {
    const { body } = pushMessage({ ...item, taskTitle: "🏠".repeat(500) });
    expect(body).toBe(`Dir zugewiesen: „${"🏠".repeat(79)}…“`);
    const cut = `${"x".repeat(79)}…`;
    expect(
      pushMessage({
        ...item,
        event: "comment",
        events: ["comment"],
        projectId: null,
        taskId: null,
        taskTitle: null,
        taskShortId: null,
        baseEntryId: "e",
        baseEntryName: "x".repeat(500),
        baseTableId: "t",
        baseId: "b",
        baseName: "x".repeat(500),
      }).body,
    ).toBe(`Neuer Kommentar: „${cut}“ (Base „${cut}“)`);
  });
});

describe("the answer of a push service", () => {
  const answer = (
    responseStatus: number | null,
    retryAfter?: string,
  ): Outcome => ({
    responseStatus,
    durationMs: 1,
    error:
      responseStatus === null
        ? "timeout"
        : responseStatus < 300
          ? null
          : "status",
    retryAfter,
  });

  it("ends what is delivered, gone or refused", () => {
    expect(judgeAnswer(answer(201), 0)).toBe("delivered");
    for (const status of [404, 410])
      expect(judgeAnswer(answer(status), 0)).toBe("gone");
    for (const status of [302, 400, 401, 403, 413])
      expect(judgeAnswer(answer(status), 0)).toBe("failed");
  });

  it("repeats what may work later, with longer waits and an end", () => {
    for (const status of [429, 500, 503, null]) {
      const waits = [0, 1, 2, 3].map((tries) =>
        judgeAnswer(answer(status), tries),
      ) as { retryIn: number }[];
      const seconds = waits.map(({ retryIn }) => retryIn);
      expect(seconds).toEqual([...seconds].sort((a, b) => a - b));
      expect(seconds[0]).toBeGreaterThan(0);
      expect(judgeAnswer(answer(status), 4)).toBe("failed");
    }
  });

  it("waits as long as the service asks, up to an hour", () => {
    const now = Date.parse("2090-05-09T10:00:00Z");
    const wait = (retryAfter: string) =>
      judgeAnswer(answer(429, retryAfter), 0, now);
    expect(wait("90")).toEqual({ retryIn: 90 });
    expect(wait("Tue, 09 May 2090 10:05:00 GMT")).toEqual({ retryIn: 300 });
    expect(wait("86400")).toEqual({ retryIn: 3600 });
    expect(wait("soon")).toEqual({ retryIn: 30 });
    expect(wait("5")).toEqual({ retryIn: 30 });
  });
});

describe("the worker", () => {
  const browser = pushBrowser();
  const endpoint = "https://push.example/send/geheim";
  const target = {
    accountId: "11111111-1111-4111-8111-111111111111",
    endpoint,
    ...browser.keys,
  };
  const job = {
    notificationId: item.id,
    deviceId: "d",
    events: ["assignment"],
    at: new Date().toISOString(),
  };
  const calls = (part: string) =>
    query.mock.calls.filter(([text]) => text.includes(part));

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("VAPID_PRIVATE_KEY", newKey());
    vi.stubEnv("PUBLIC_URL", "https://qatlas-one.example");
    query.mockImplementation(async (text: string) => ({
      rows: text.includes("push_target") ? [target] : [],
    }));
    getNotification.mockResolvedValue(item);
    getNotificationSettings.mockResolvedValue([
      { event: "assignment", inApp: true, onPhone: true },
    ]);
    send.mockResolvedValue({ responseStatus: 201, durationMs: 1, error: null });
    getQuietHours.mockResolvedValue({
      ...DEFAULT_QUIET_HOURS,
      timeZone: "Europe/Berlin",
    });
    countBadge.mockResolvedValue(7);
  });
  afterEach(() => void vi.useRealTimers());

  it("sends it encrypted and signed for the address of the service", async () => {
    await deliverPush(job, false);
    const [address, headers, body] = send.mock.calls[0] as [
      string,
      Record<string, string>,
      Buffer,
    ];
    expect(address).toBe(endpoint);
    expect(browser.read(body)).toEqual({ ...pushMessage(item), badge: 7 });
    expect(() => pushBrowser().read(body)).toThrow();
    expect(headers).toMatchObject({
      "content-encoding": "aes128gcm",
      "content-length": String(body.length),
      topic: item.id.replaceAll("-", ""),
    });
    expect(Number(headers.ttl)).toBeGreaterThan(86_000);

    const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(
      headers.authorization!,
    )!;
    expect(key).toBe((readPushKey() as { publicKey: string }).publicKey);
    const [head, claims, signature] = token!.split(".");
    const point = Buffer.from(key!, "base64url");
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        {
          key: createPublicKey({
            format: "jwk",
            key: {
              kty: "EC",
              crv: "P-256",
              x: point.subarray(1, 33).toString("base64url"),
              y: point.subarray(33).toString("base64url"),
            },
          }),
          dsaEncoding: "ieee-p1363",
        },
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      aud: "https://push.example",
      exp: expect.any(Number),
      sub: "https://qatlas-one.example",
    });
    expect(calls("give_up_push")).toEqual([]);
  });

  it("tells of the chat by the conversation, and when that was", async () => {
    const chat = {
      ...{ channelId: "c-1", kind: "open" as const, channelName: "Technik" },
      ...{ threadId: null, messageId: "m" },
    };
    const note: Notification = {
      ...{ ...item, event: "chat_mention", events: ["chat_mention"] },
      ...{ projectId: null, projectName: null, taskId: null },
      ...{ taskTitle: null, taskShortId: null, chat },
    };
    getNotification.mockResolvedValueOnce(note);
    await deliverPush(job, false);
    expect(send.mock.calls[0]![1]).toMatchObject({ topic: "c1" });
    expect(browser.read(send.mock.calls[0]![2])).toMatchObject({
      id: "c-1",
      body: "hat dich in „Technik“ erwähnt",
      url: `/hinweise/${item.id}`,
    });
    expect(calls("note_chat_push")).toEqual([[expect.any(String), [item.id]]]);

    getNotification.mockResolvedValueOnce({
      ...note,
      chat: { ...chat, threadId: "t-1" },
    });
    send.mockResolvedValueOnce({ responseStatus: 503, error: "status" });
    await deliverPush(job, false);
    expect(send.mock.calls[1]![1]).toMatchObject({ topic: "t1" });
    expect(calls("note_chat_push")).toHaveLength(1);
  });

  it("waits for the end of the quiet hours and then sends once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    getQuietHours.mockResolvedValue({
      ...{ enabled: true, days: [6, 7], from: "00:00", until: "00:00" },
      timeZone: "Europe/Berlin",
    });
    // On a Saturday.
    const at = "2026-01-17T09:00:00.000Z";
    vi.setSystemTime("2026-01-17T09:00:15Z");
    await deliverPush({ ...job, at, tries: 1 }, false);
    expect(send).not.toHaveBeenCalled();
    expect(countBadge).not.toHaveBeenCalled();
    const [, [type, key, payload, seconds]] = calls("INSERT INTO job")[0]!;
    expect([type, key, seconds]).toEqual([
      "notifications.push",
      `${item.id}:d`,
      14 * 3600 - 15,
    ]);
    // The attempts and the time are those of before.
    expect(JSON.parse(payload)).toEqual({ ...job, at, tries: 1 });

    // Two days later it is as good as new.
    vi.setSystemTime("2026-01-18T23:00:01Z");
    await deliverPush({ ...job, at }, false);
    expect(send).toHaveBeenCalledOnce();
    expect(Number(send.mock.calls[0]![1].ttl)).toBeGreaterThan(86_000);
    // But not what was only worth telling for an hour.
    getNotification.mockResolvedValueOnce({
      ...item,
      deadlines: [{ taskId: "t", shortId: "A-1", title: "Dach", kind: "hour" }],
    });
    await deliverPush({ ...job, at }, false);
    expect(send).toHaveBeenCalledOnce();
    expect(calls("give_up_push")).toHaveLength(1);
  });

  it("stays below 4 KB with the longest titles", async () => {
    const title = "🏠".repeat(500);
    getNotification.mockResolvedValue({
      ...item,
      actor: { type: "agent", tokenName: title, account: { name: title } },
      deadlines: (["tomorrow", "hour", "overdue"] as const).flatMap((kind) =>
        Array.from({ length: 30 }, () => ({
          taskId: "t",
          shortId: "WEB-1",
          title,
          kind,
        })),
      ),
    });
    await deliverPush(job, false);
    expect(send.mock.calls[0]![2].length).toBeLessThanOrEqual(4096);
  });

  it("sends nothing that is read, unwanted or out of sight by now", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await deliverPush(job, false);
    getNotification.mockResolvedValueOnce({ ...item, readAt: item.createdOn });
    await deliverPush(job, false);
    getNotificationSettings.mockResolvedValueOnce([
      { event: "assignment", inApp: false, onPhone: false },
    ]);
    await deliverPush(job, false);
    expect(calls("give_up_push")).toEqual([]);

    getNotification.mockResolvedValueOnce(null);
    await deliverPush(job, false);
    query.mockResolvedValueOnce({ rows: [{ ...target, endpoint: null }] });
    await deliverPush(job, false);
    await deliverPush({ ...job, at: "2020-01-01T00:00:00Z" }, false);
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    await deliverPush(job, false);
    expect(calls("give_up_push")).toHaveLength(4);
    expect(send).not.toHaveBeenCalled();
  });

  it("removes a device that is gone and tries again after a fault", async () => {
    const refuse = (responseStatus: number | null) =>
      send.mockResolvedValueOnce({
        responseStatus,
        durationMs: 1,
        error: "status",
      });
    refuse(410);
    await deliverPush(job, false);
    expect(calls("give_up_push")[0]![1]).toEqual([item.id, "d", true]);

    refuse(503);
    await deliverPush({ ...job, tries: 1 }, false);
    const [, [type, key, payload, seconds]] = calls("INSERT INTO job")[0]!;
    expect([type, key, seconds]).toEqual([
      "notifications.push",
      `${item.id}:d`,
      120,
    ]);
    expect(JSON.parse(payload)).toEqual({ ...job, tries: 2 });

    refuse(403);
    await deliverPush(job, false);
    expect(calls("give_up_push")[1]![1]).toEqual([item.id, "d", false]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("geheim");
  });

  it("names the key it signs with, and what is wrong with it but not the key", async () => {
    await announcePushKey();
    expect(calls("use_push_key")[0]![1]).toEqual([
      (readPushKey() as { publicKey: string }).publicKey,
    ]);
    expect(log).not.toHaveBeenCalled();

    vi.stubEnv("VAPID_PRIVATE_KEY", "kaputt");
    await announcePushKey();
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    await announcePushKey();
    expect(calls("use_push_key").slice(1)).toEqual([
      [expect.any(String), [null]],
      [expect.any(String), [null]],
    ]);
    expect(log.mock.calls.map(([level]) => level)).toEqual(["error", "info"]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("kaputt");
  });
});
