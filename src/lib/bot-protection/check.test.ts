// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotCheck } from "./check";
import type { NoChallenge } from "./prove";

const solveBotChallenge = vi.hoisted(() => vi.fn());
vi.mock("./solve", () => ({ solveBotChallenge }));

const PATH = "/x/challenge";
const DETOUR = `${PATH}?protection=altcha`;
const WIDGET = { kind: "turnstile", siteKey: "0x4AAA", action: "act" };
const ALTCHA = { kind: "altcha", task: {}, waitMs: 0 };

const fetched = vi.fn<typeof fetch>();
/** What the server answers to the token. */
let exchanged: () => Promise<Response>;
type Options = Record<string, (value?: unknown) => unknown> & {
  [name: string]: unknown;
};
const render = vi.fn<(box: HTMLElement, options: Options) => string>();
const remove = vi.fn();
let scripts: HTMLScriptElement[];
/** What becomes of the script as soon as it is asked for. */
let onScript: (script: HTMLScriptElement) => void;
const load = (script: HTMLScriptElement) => {
  window.turnstile = { render, remove } as never;
  script.onload!(new Event("load"));
};
let box: HTMLElement;
const checks: BotCheck[] = [];
let createBotCheck: (path: string) => BotCheck;

beforeEach(async () => {
  // The script is loaded once for a page, and each test is a page of its own.
  vi.resetModules();
  vi.useFakeTimers();
  scripts = [];
  onScript = load;
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    const script = nodes[0] as HTMLScriptElement;
    scripts.push(script);
    queueMicrotask(() => onScript(script));
  });
  exchanged = async () => Response.json({ proof: "from-token" });
  fetched.mockImplementation(async (path, init) =>
    init?.method === "POST"
      ? exchanged()
      : Response.json(path === PATH ? WIDGET : ALTCHA),
  );
  vi.stubGlobal("fetch", fetched);
  solveBotChallenge.mockResolvedValue("from-altcha");
  render.mockReturnValue("w1");
  document.documentElement.lang = "de";
  document.body.innerHTML = `<button id="send"></button><div id="box" tabindex="-1"></div>`;
  box = document.getElementById("box")!;
  ({ createBotCheck } = await import("./check"));
});
afterEach(() => {
  // Nothing of one test listens to the document in the next one.
  for (const check of checks.splice(0)) check.room.place(null);
  delete window.turnstile;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
});

const placed = () => {
  const check = createBotCheck(PATH);
  checks.push(check);
  check.room.place(box);
  return check;
};
const settle = () => vi.advanceTimersByTimeAsync(0);
const options = (call = 0) => render.mock.calls[call]![1];
const paths = () =>
  fetched.mock.calls.map(
    ([path, init]) => `${init?.method ?? "GET"} ${String(path)}`,
  );

describe("the proof through the widget of Cloudflare", () => {
  it("is what the server gives for the token, until it is dropped", async () => {
    const check = placed();
    const first = check.get();
    expect(check.get()).toBe(first);
    await settle();
    expect(scripts.map(({ src }) => src)).toEqual([
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    ]);
    expect(options()).toMatchObject({
      ...{ sitekey: "0x4AAA", action: "act", language: "de" },
      ...{ appearance: "interaction-only", "response-field": false },
    });
    options().callback!("token");
    await expect(first).resolves.toBe("from-token");
    expect(paths()).toEqual([`GET ${PATH}`, `POST ${PATH}`]);
    expect(JSON.parse(fetched.mock.calls[1]![1]!.body as string)).toEqual({
      token: "token",
    });
    expect(remove).toHaveBeenCalledExactlyOnceWith("w1");
    expect(box.childElementCount).toBe(0);
    expect(check.get()).toBe(first);

    // The next one has a token of its own, and the script is there already.
    check.drop();
    const second = check.get();
    await settle();
    options(1).callback!("another");
    await expect(second).resolves.toBe("from-token");
    expect(scripts).toHaveLength(1);
    expect(solveBotChallenge).not.toHaveBeenCalled();
  });

  it("follows the scheme that is chosen for the page", async () => {
    for (const [scheme, theme] of [
      ["dark", "dark"],
      ["light", "light"],
      ["light dark", "auto"],
    ] as const) {
      vi.spyOn(window, "getComputedStyle").mockReturnValue({
        colorScheme: scheme,
      } as CSSStyleDeclaration);
      void placed().get();
      await settle();
      expect(render.mock.lastCall![1].theme).toBe(theme);
    }
  });

  it.each<[string, () => void]>([
    ["is blocked", () => (onScript = (it) => it.onerror!("blocked"))],
    ["is empty", () => (onScript = (it) => it.onload!(new Event("load")))],
    ["never comes", () => (onScript = () => {})],
    ["comes too late", () => (onScript = (it) => setTimeout(load, 11_000, it))],
  ])("comes from ALTCHA when the script %s", async (_, prepare) => {
    prepare();
    const check = placed();
    const proof = check.get();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(proof).resolves.toBe("from-altcha");
    expect(paths()).toEqual([`GET ${PATH}`, `GET ${DETOUR}`]);
    // Nobody waits for Cloudflare a second time.
    fetched.mockClear();
    check.drop();
    await expect(check.get()).resolves.toBe("from-altcha");
    expect(paths()).toEqual([`GET ${DETOUR}`]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(render).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ["an error", () => options()["error-callback"]!("300010")],
    ["a time-out", () => options()["timeout-callback"]!()],
    ["an old browser", () => options()["unsupported-callback"]!()],
    [
      "a frame that the page may not open",
      () =>
        document.dispatchEvent(
          Object.assign(new Event("securitypolicyviolation"), {
            blockedURI: "https://challenges.cloudflare.com/x",
          }),
        ),
    ],
    ["silence", () => vi.advanceTimersByTimeAsync(10_000)],
  ])("comes from ALTCHA after %s in the widget", async (_, happen) => {
    const proof = placed().get();
    await settle();
    await happen();
    await expect(proof).resolves.toBe("from-altcha");
    expect(paths()).toEqual([`GET ${PATH}`, `GET ${DETOUR}`]);
    expect(remove).toHaveBeenCalledOnce();
    expect(box.childElementCount).toBe(0);
  });

  it("comes from ALTCHA when the widget cannot even start", async () => {
    render.mockImplementation(() => {
      throw new Error("Invalid input for parameter sitekey");
    });
    await expect(placed().get()).resolves.toBe("from-altcha");
    // Nor without a place to stand in.
    await expect(createBotCheck(PATH).get()).resolves.toBe("from-altcha");
  });

  it.each<[string, () => Promise<Response>]>([
    ...([409, 429, 503] as const).map(
      (status) =>
        [
          `the answer ${status}`,
          async () => Response.json({ error: "x" }, { status }),
        ] as [string, () => Promise<Response>],
    ),
    ["no answer", () => Promise.reject(new Error("offline"))],
    ["one that is none", async () => new Response("<html>")],
  ])("comes from ALTCHA after %s to the token", async (_, answer) => {
    exchanged = answer;
    const proof = placed().get();
    await settle();
    options().callback!("token");
    await expect(proof).resolves.toBe("from-altcha");
    expect(paths()).toEqual([
      ...[`GET ${PATH}`, `POST ${PATH}`, `GET ${DETOUR}`],
    ]);
  });
});

describe("a widget that asks somebody to do something", () => {
  const asking = async () => {
    const check = placed();
    const told: boolean[] = [];
    check.room.subscribe(() => told.push(check.room.isAsking()));
    const proof = check.get();
    await settle();
    options()["before-interactive-callback"]!();
    return { check, proof, told };
  };

  it("has all the time it takes, and then as long as before", async () => {
    const { check, proof, told } = await asking();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(check.room.isAsking()).toBe(true);
    expect(box.childElementCount).toBe(1);
    options()["after-interactive-callback"]!();
    await vi.advanceTimersByTimeAsync(9_000);
    options().callback!("token");
    await expect(proof).resolves.toBe("from-token");
    expect(told).toEqual([true, false]);
  });

  it("does not hold up whoever wants to go on without it", async () => {
    const { check, proof, told } = await asking();
    check.room.skip();
    await expect(proof).resolves.toBe("from-altcha");
    expect(told).toEqual([true, false]);
    expect(box.childElementCount).toBe(0);
  });

  it("gives the focus back when it goes", async () => {
    const { proof } = await asking();
    const frame = document.createElement("button");
    box.firstElementChild!.append(frame);
    frame.focus();
    options().callback!("token");
    await proof;
    expect(document.activeElement).toBe(box);
  });
});

it("ends with the form around it, and begins anew with the next one", async () => {
  const check = placed();
  const proof = check.get();
  await settle();
  check.room.place(null);
  await expect(proof).rejects.toThrow("Nobody waits");
  expect(remove).toHaveBeenCalledOnce();
  await expect(check.get()).rejects.toThrow("Nobody waits");
  expect(paths()).toEqual([`GET ${PATH}`, `GET ${PATH}`]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(solveBotChallenge).not.toHaveBeenCalled();

  check.room.place(box);
  const next = check.get();
  await settle();
  options(1).callback!("token");
  await expect(next).resolves.toBe("from-token");
});

it("asks Cloudflare nothing where Turnstile is not in use", async () => {
  fetched.mockImplementation(async () => Response.json(ALTCHA));
  await expect(placed().get()).resolves.toBe("from-altcha");
  expect(scripts).toEqual([]);
  expect(paths()).toEqual([`GET ${PATH}`]);
});

it("tells why there is nothing to solve, and tries again when it is asked to", async () => {
  fetched.mockResolvedValueOnce(
    Response.json({ error: "full" }, { status: 409 }),
  );
  const check = placed();
  const failed = await check.get().catch((error: unknown) => error);
  // The module was loaded anew, so its class is another one.
  expect((failed as NoChallenge).response.status).toBe(409);
  fetched.mockImplementation(async () => Response.json(ALTCHA));
  await expect(check.get()).resolves.toBe("from-altcha");
  // Also when the way without Cloudflare is closed in the end.
  check.drop();
  solveBotChallenge.mockResolvedValue(null);
  await expect(check.get()).rejects.toThrow("no solution");
});
