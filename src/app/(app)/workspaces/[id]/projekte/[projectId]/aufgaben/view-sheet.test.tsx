// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_VIEW, type ViewSource } from "./view-options";
import { ViewButton } from "./view-sheet";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const source: ViewSource = {
  me: "me",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  people: [],
  fields: [],
};

afterEach(cleanup);

describe("the display sheet", () => {
  it("writes the choice into the address", () => {
    render(
      <ViewButton
        path="/p"
        source={source}
        options={DEFAULT_VIEW}
        reset={DEFAULT_VIEW}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Anzeige" }));
    fireEvent.click(screen.getByRole("radio", { name: "Tabelle" }));
    fireEvent.change(screen.getByLabelText("Gruppierung"), {
      target: { value: "status" },
    });
    fireEvent.change(screen.getByLabelText("Sortierung"), {
      target: { value: "deadline" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Absteigend" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Erledigte" }));
    fireEvent.click(screen.getByRole("button", { name: "Anwenden" }));
    expect(push).toHaveBeenCalledWith(
      "/p?darstellung=tabelle&gruppe=status&sortierung=deadline&richtung=ab&zeige=erledigt",
      { scroll: false },
    );
  });
});
