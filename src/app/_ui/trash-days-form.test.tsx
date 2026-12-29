// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { confirmedFor, enteredDays, type TrashFormState } from "./trash-days";
import { TrashDaysForm } from "./trash-days-form";
import { selectOf } from "@/app/_ui/select-test";

afterEach(cleanup);

it("reads the form, and a confirmation only for the time it was shown for", () => {
  const data = new FormData();
  data.set("choice", "own");
  expect(enteredDays(data).days).toBeNaN();
  data.set("own", " 45 ");
  expect(enteredDays(data).days).toBe(45);
  data.set("confirmed", "3:45");
  expect(confirmedFor(data, 45)).toBe(3);
  expect(confirmedFor(data, 1)).toBeNull();
});

it("names the consequences above a year and takes the question back after a change", async () => {
  const action = vi.fn(
    async (_: TrashFormState, form: FormData): Promise<TrashFormState> => ({
      tone: "error",
      message: "3 Einträge",
      confirm: { entries: 3, days: String(enteredDays(form).days) },
      entered: enteredDays(form),
    }),
  );
  render(
    <TrashDaysForm
      action={action}
      label="Obergrenze"
      presets={[365, 730]}
      days={730}
      version="1"
      max={36500}
      unlimited
      warnAbove={365}
    />,
  );
  const select = selectOf(screen.getByRole("combobox"));
  const warning = () =>
    screen.getByText(/mehr Speicher/).closest("div") as HTMLDivElement;
  expect(warning().hidden).toBe(false);
  fireEvent.change(select, { target: { value: "365" } });
  expect(warning().hidden).toBe(true);
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Speichern" })),
  );
  expect(select.value).toBe("365");
  const confirm = screen.getByRole<HTMLButtonElement>("button", {
    name: "Speichern und endgültig löschen",
  });
  expect(confirm.value).toBe("3:365");

  fireEvent.change(select, { target: { value: "unlimited" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Speichern und endgültig löschen" }),
  ).toBeNull();
});
