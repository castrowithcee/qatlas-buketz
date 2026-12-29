import { beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const AGENT = "8d0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e15";

const calls: { text: string; values: unknown[] }[] = [];
let respond: (text: string) => { rows: unknown[]; rowCount?: number };
const withActingAccount = vi.fn(
  async (_actor: unknown, fn: (client: unknown) => Promise<unknown>) =>
    fn({
      query: async (text: string, values: unknown[] = []) => {
        calls.push({ text, values });
        return respond(text);
      },
    }),
);
const getSessionFor = vi.fn();
vi.mock("@/lib/db", () => ({ withActingAccount, query: vi.fn() }));
vi.mock("@/lib/auth/access", () => ({ getSessionFor }));

const { changeAgent, createAgent, deleteAgent, listAgents, MAX_AGENTS } =
  await import("@/lib/agents");

const signedIn = new Headers({ cookie: "x=1" });
const wrote = () => calls.some(({ text }) => /^(INSERT|UPDATE)/.test(text));
const answers =
  ({ count = 0, isTaken = false, isKnown = true } = {}) =>
  (text: string) => {
    if (text.includes("count(*)")) return { rows: [{ count: String(count) }] };
    if (text.includes("lower(a.name) = lower($2)")) {
      return { rows: isTaken ? [{}] : [] };
    }
    return { rows: isKnown ? [{ id: AGENT }] : [], rowCount: isKnown ? 1 : 0 };
  };

beforeEach(() => {
  calls.length = 0;
  respond = answers();
  withActingAccount.mockClear();
  getSessionFor.mockReset();
  getSessionFor.mockResolvedValue({ user: { id: ACCOUNT }, session: {} });
});

describe("agents", () => {
  it("are managed in a session only, never with a token", async () => {
    const each = (headers: Headers) =>
      Promise.all([
        listAgents(headers),
        createAgent(headers, { name: "Martina" }),
        changeAgent(headers, AGENT, { name: "Martina" }),
        deleteAgent(headers, AGENT),
      ]);
    for (const { status } of await each(
      new Headers({ cookie: "x=1", authorization: "Bearer bkt_x" }),
    )) {
      expect(status).toBe("token_not_allowed");
    }
    getSessionFor.mockResolvedValue(null);
    for (const { status } of await each(new Headers())) {
      expect(status).toBe("unauthenticated");
    }
    expect(withActingAccount).not.toHaveBeenCalled();
  });

  it("have a name and a description of one line", async () => {
    for (const name of [" ", "x".repeat(61), "a\nb"]) {
      expect((await createAgent(signedIn, { name })).status).toBe(
        "invalid_name",
      );
      expect((await changeAgent(signedIn, AGENT, { name })).status).toBe(
        "invalid_name",
      );
    }
    for (const description of ["x".repeat(201), "a\nb"]) {
      expect(
        (await createAgent(signedIn, { name: "Martina", description })).status,
      ).toBe("invalid_description");
      expect((await changeAgent(signedIn, AGENT, { description })).status).toBe(
        "invalid_description",
      );
    }
    expect(calls).toEqual([]);
    await createAgent(signedIn, { name: " Martina ", description: " Texte " });
    expect(calls.at(-1)!.values).toEqual([ACCOUNT, "Martina", "Texte"]);
  });

  it("refuse a name twice, too many and what is not the own", async () => {
    respond = answers({ isTaken: true });
    expect((await createAgent(signedIn, { name: "Martina" })).status).toBe(
      "name_taken",
    );
    expect(
      (await changeAgent(signedIn, AGENT, { name: "Martina" })).status,
    ).toBe("name_taken");
    respond = answers({ count: MAX_AGENTS });
    expect((await createAgent(signedIn, { name: "Martina" })).status).toBe(
      "limit_reached",
    );
    respond = answers({ isKnown: false });
    for (const id of [AGENT, "nope"]) {
      expect((await changeAgent(signedIn, id, { name: "M" })).status).toBe(
        "not_found",
      );
    }
    expect(wrote()).toBe(false);
    expect((await deleteAgent(signedIn, "nope")).status).toBe("not_found");
    expect((await deleteAgent(signedIn, AGENT)).status).toBe("not_found");
  });

  it("keep what is left out of a change", async () => {
    await changeAgent(signedIn, AGENT, { description: "" });
    expect(calls.at(-1)!.values).toEqual([AGENT, ACCOUNT, null, ""]);
  });

  it("lose their tokens before they are deleted", async () => {
    expect(await deleteAgent(signedIn, AGENT)).toEqual({ status: "deleted" });
    const updates = calls.filter(({ text }) => text.startsWith("UPDATE"));
    expect(updates.map(({ text }) => text.split(" ")[1])).toEqual([
      "api_token",
      "agent",
    ]);
  });
});
