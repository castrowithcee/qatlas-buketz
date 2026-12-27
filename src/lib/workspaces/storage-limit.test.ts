import { beforeEach, expect, it, vi } from "vitest";
import { checkInstanceAdmin } from "@/lib/auth/access";
import { withActingAccount } from "@/lib/db";
import { listStorageLimits, setStorageLimit } from "./storage-limit";

vi.mock("@/lib/auth/access", () => ({ checkInstanceAdmin: vi.fn() }));
vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));

const ADMIN = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const WORKSPACE = "1b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const GB = 1024 ** 3;
const headers = new Headers();
const sql = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(checkInstanceAdmin).mockResolvedValue({
    ok: true,
    session: { user: { id: ADMIN } },
  } as never);
  vi.mocked(withActingAccount).mockImplementation((_actor, run) =>
    run({ query: sql } as never),
  );
});

it("is for an instance admin in person", async () => {
  const change = { maxBytes: GB, version: 0 };
  // Also when a session comes along.
  const token = new Headers({ authorization: "Bearer abc" });
  expect(await setStorageLimit(token, WORKSPACE, change)).toEqual({
    status: "token_not_allowed",
  });
  expect(await listStorageLimits(token)).toEqual({
    status: "token_not_allowed",
  });
  vi.mocked(checkInstanceAdmin).mockResolvedValue({
    ok: false,
    reason: "totp_required",
  } as never);
  expect(await setStorageLimit(headers, WORKSPACE, change)).toEqual({
    status: "totp_required",
  });
  expect(withActingAccount).not.toHaveBeenCalled();
});

it("takes whole bytes above 0 or none", async () => {
  for (const maxBytes of [0, -1, 0.5, NaN, Infinity, 2 ** 53]) {
    expect(
      await setStorageLimit(headers, WORKSPACE, { maxBytes, version: 0 }),
    ).toEqual({ status: "invalid" });
  }
  expect(
    await setStorageLimit(headers, "none", { maxBytes: GB, version: 0 }),
  ).toEqual({ status: "not_found" });
  expect(
    await setStorageLimit(headers, WORKSPACE, { maxBytes: GB, version: NaN }),
  ).toEqual({ status: "conflict" });
  expect(sql).not.toHaveBeenCalled();

  sql.mockResolvedValue({ rows: [{ result: { status: "changed" } }] });
  await setStorageLimit(headers, WORKSPACE, { maxBytes: 25 * GB, version: 0 });
  await setStorageLimit(headers, WORKSPACE, { maxBytes: null, version: 1 });
  expect(sql.mock.calls.map(([, values]) => values)).toEqual([
    [WORKSPACE, 25 * GB, 0],
    [WORKSPACE, null, 1],
  ]);
});
