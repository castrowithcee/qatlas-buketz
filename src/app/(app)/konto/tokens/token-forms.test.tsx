// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiToken } from "@/lib/tokens";
import { CreateTokenForm } from "./token-forms";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/tokens", () => ({
  createApiToken: vi.fn(),
  revokeApiToken: vi.fn(),
}));

afterEach(cleanup);

const input = (role: "textbox" | "spinbutton" | "checkbox", name: RegExp) =>
  screen.getByRole<HTMLInputElement>(role, { name, hidden: true });
const submit = () =>
  act(async () => {
    fireEvent.submit(input("textbox", /^Name/).form!);
  });

it("keeps the restrictions of a token after a refusal and names a wrong limit", async () => {
  render(
    <CreateTokenForm
      workspaces={[
        {
          id: "w",
          name: "W",
          projects: [],
          teamspaces: [],
          bases: [],
          personal: [],
        },
      ]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
    />,
  );
  fireEvent.input(input("textbox", /^Name/), { target: { value: "Agent" } });
  fireEvent.click(input("checkbox", /^Nur lesen/));
  fireEvent.click(input("checkbox", /^Workspace W/));
  fireEvent.input(input("spinbutton", /^Anfragen/), { target: { value: "0" } });

  vi.mocked(createApiToken).mockResolvedValue({
    status: "invalid_limits",
    limits: ["requests"],
  });
  await submit();
  expect(createApiToken).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      readOnly: true,
      workspaceIds: ["w"],
      limits: { requests: 0, changes: null, concurrent: null },
    }),
  );
  expect(input("textbox", /^Name/).value).toBe("Agent");
  expect(input("checkbox", /^Nur lesen/).checked).toBe(true);
  expect(input("checkbox", /^Workspace W/).checked).toBe(true);
  const requests = input("spinbutton", /^Anfragen/);
  expect(requests.value).toBe("0");
  expect(requests.getAttribute("aria-invalid")).toBe("true");
  expect(requests.closest("details")!.open).toBe(true);
  expect(
    input("spinbutton", /^Gleichzeitige/).getAttribute("aria-invalid"),
  ).toBeNull();

  vi.mocked(createApiToken).mockResolvedValue({
    status: "created",
    token: "new",
    summary: { name: "Agent" } as never,
  });
  await submit();
  expect(screen.getByTestId("new-token").textContent).toBe("new");
  expect(input("textbox", /^Name/).value).toBe("");
  expect(input("checkbox", /^Nur lesen/).checked).toBe(false);
  expect(input("spinbutton", /^Anfragen/).value).toBe("");
});

it("offers own projects and bases apart from those of the team", () => {
  const project = { archived: false, personal: false };
  render(
    <CreateTokenForm
      workspaces={[
        {
          id: "w",
          name: "W",
          projects: [
            { ...project, id: "o", name: "Garten", personal: true },
            { ...project, id: "t", name: "Zaun" },
          ],
          teamspaces: [],
          bases: [
            { ...project, id: "x", name: "Lesestoff", personal: true },
            { ...project, id: "y", name: "Lager" },
          ],
          personal: [],
        },
      ]}
      most={{ requests: 600, changes: 6000, concurrent: 10 }}
    />,
  );
  expect(
    screen
      .getAllByRole("checkbox", { name: /Projekt / })
      .map((box) => box.closest("label")!.textContent),
  ).toEqual(["Projekt Zaun", "Persönliches Projekt Garten"]);
  expect(
    screen
      .getAllByRole("checkbox", { name: /Base / })
      .map((box) => box.closest("label")!.textContent),
  ).toEqual(["Base Lager", "Persönliche Base Lesestoff"]);
});
