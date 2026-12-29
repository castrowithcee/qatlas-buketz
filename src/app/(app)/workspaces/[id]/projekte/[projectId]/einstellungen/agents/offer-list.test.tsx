// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { offerAgentAction } from "./actions";
import { OfferList } from "./offer-list";

vi.mock("./actions", () => ({ offerAgentAction: vi.fn() }));
afterEach(cleanup);

it("offers an agent and says why that failed", async () => {
  vi.mocked(offerAgentAction).mockResolvedValue("Das geht nicht.");
  render(
    <OfferList
      projectId="p"
      agents={[{ id: "a", name: "Martina", description: "", offered: false }]}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("switch", { name: "Martina freigeben" }));
  });
  expect(offerAgentAction).toHaveBeenCalledWith("p", "a", true);
  expect(screen.getByText("Das geht nicht.")).toBeTruthy();
});
