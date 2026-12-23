// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddPlaceMemberForms } from "./place-member-forms";

afterEach(cleanup);

it("keeps the email address after a refused check", async () => {
  render(
    <AddPlaceMemberForms
      place={{ projectId: "p" }}
      roleLabel="Rolle im Projekt"
      prepare={async (_, form) => ({
        tone: "error",
        message: "Die Person ist schon Projektmitglied.",
        entered: String(form.get("email")),
      })}
      add={vi.fn()}
    />,
  );
  const email = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(email, { target: { value: "a@example.org" } });
  await act(async () => fireEvent.click(screen.getByRole("button")));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(email.value).toBe("a@example.org");
});
