// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropUnsent } from "@/app/_ui/use-save";
import { saveQuietHoursAction } from "./actions";
import { QuietHoursSection } from "./quiet-hours-section";

vi.mock("./actions", () => ({ saveQuietHoursAction: vi.fn() }));

const hours = { enabled: true, days: [1, 2], from: "22:00", until: "07:00" };

beforeEach(() => {
  vi.mocked(saveQuietHoursAction).mockImplementation(async (_, form) => ({
    status: "saved",
    value: {
      enabled: form.get("enabled") === "true",
      days: form.getAll("days").map(Number),
      from: String(form.get("from")),
      until: String(form.get("until")),
    },
    version: 1,
  }));
});
afterEach(() => {
  cleanup();
  dropUnsent();
  vi.resetAllMocks();
});

const sent = () => {
  const form = vi.mocked(saveQuietHoursAction).mock.lastCall![1];
  return { enabled: form.get("enabled"), days: form.getAll("days") };
};
const show = (change: Partial<typeof hours> = {}) =>
  render(
    <QuietHoursSection
      accountId="a"
      hours={{ ...hours, ...change }}
      timeZone="Europe/Berlin"
    />,
  );

describe("the quiet hours", () => {
  it("names the time zone and the next day, and saves each change", async () => {
    show();
    expect(screen.getByText(/bis zum nächsten Tag um 07:00/)).toBeTruthy();
    expect(screen.getByText(/Zeitzone Europe\/Berlin/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Mittwoch" }));
    await vi.waitFor(() => expect(sent().days).toEqual(["1", "2", "3"]));
    fireEvent.click(screen.getByRole("switch", { name: /Ruhezeit/ }));
    await vi.waitFor(() => expect(sent().enabled).toBe("false"));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("keeps at least one day", () => {
    show({ days: [1] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Montag" }));
    expect(saveQuietHoursAction).not.toHaveBeenCalled();
  });
});
