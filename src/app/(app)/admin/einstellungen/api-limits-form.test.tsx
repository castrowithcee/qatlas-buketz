// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  changeInstanceSetting,
  readInstanceSetting,
} from "@/lib/instance-settings";
import {
  DEFAULT_LIMIT_VALUES,
  limitValuesSchema,
} from "@/lib/rate-limit/values";
import { changeApiLimitsAction } from "./actions";
import { API_LIMIT_FIELDS, apiLimitTexts } from "./api-limits";
import { ApiLimitsForm } from "./api-limits-form";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/auth/page", () => ({
  requireInstanceAdmin: async () => ({ user: { id: "admin" } }),
}));
vi.mock("@/lib/instance-settings", () => ({
  changeInstanceSetting: vi.fn(),
  readInstanceSetting: vi.fn(),
}));

const texts = apiLimitTexts((name) => DEFAULT_LIMIT_VALUES[name]);
const formData = (entered: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    ...texts,
    version: "1",
    ...entered,
  })) {
    form.set(name, value);
  }
  return form;
};

beforeEach(() => {
  vi.mocked(changeInstanceSetting).mockImplementation(
    async (_actor, _key, value) => {
      const parsed = limitValuesSchema.safeParse(value);
      return parsed.success
        ? { status: "changed" as const }
        : { status: "invalid" as const, issues: parsed.error.issues };
    },
  );
});
afterEach(cleanup);

it("saves every value of the instance", async () => {
  expect(API_LIMIT_FIELDS.map(([name]) => name).sort()).toEqual(
    Object.keys(DEFAULT_LIMIT_VALUES).sort(),
  );
  expect(
    await changeApiLimitsAction(null, formData({ requests: "900" })),
  ).toMatchObject({ tone: "info" });
  expect(changeInstanceSetting).toHaveBeenCalledWith(
    expect.anything(),
    "api.limits",
    { ...DEFAULT_LIMIT_VALUES, requests: 900 },
    "1",
  );
});

it("names the field that is wrong and keeps what was entered", async () => {
  render(<ApiLimitsForm values={texts} version="1" />);
  const field = () =>
    screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Suchen je Minute und Token",
    });
  expect(field().value).toBe("120");
  fireEvent.input(field(), { target: { value: "2" } });
  await act(async () =>
    fireEvent.submit(field().form!, { bubbles: true, cancelable: true }),
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "Suchen je Minute und Token: 10 bis 10000.",
  );
  expect(field().value).toBe("2");
  expect(field().getAttribute("aria-invalid")).toBe("true");
});

it("tells after a conflict what is stored", async () => {
  vi.mocked(changeInstanceSetting).mockResolvedValue({ status: "conflict" });
  vi.mocked(readInstanceSetting).mockResolvedValue({
    value: { ...DEFAULT_LIMIT_VALUES, exports: 7 },
    version: "2",
  });
  const state = await changeApiLimitsAction(null, formData({ exports: "9" }));
  expect(state?.message).toContain("Exporte je Minute und Token 7");
  expect(state?.entered).toEqual({
    values: { ...texts, exports: "9" },
    version: "2",
  });
});
