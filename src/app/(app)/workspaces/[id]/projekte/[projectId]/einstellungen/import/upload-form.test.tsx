// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMPORT_MAX_BYTES } from "@/lib/import/format";
import { uploadAction } from "./actions";
import { UploadForm } from "./upload-form";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({
  uploadAction: vi.fn(async () => ({
    analysis: {
      delimiter: ";",
      rows: 1,
      columns: [
        {
          column: 1,
          name: "<b>Titel</b>",
          examples: ["x"],
          suggestion: "title",
        },
      ],
    },
  })),
}));
afterEach(() => {
  cleanup();
  vi.mocked(uploadAction).mockClear();
});

const choose = (size: number) => {
  const file = new File(["a"], "a.csv");
  Object.defineProperty(file, "size", { value: size });
  const input = screen.getByLabelText<HTMLInputElement>(/^Datei/);
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
  return input;
};
const submit = () =>
  act(async () => {
    fireEvent.submit(document.querySelector("form")!);
  });
const form = () => (
  <UploadForm workspaceId="w" projectId="p" timeZones={["UTC"]} />
);

describe("UploadForm", () => {
  it("shows the suggestion and hostile names as text, and drops it for another file", async () => {
    render(form());
    choose(1);
    await submit();
    expect(selectOf(screen.getByLabelText("Ziel für <b>Titel</b>")).value).toBe(
      "title",
    );
    expect(document.querySelector("b")).toBeNull();
    choose(2);
    expect(screen.queryByText("Spalten zuordnen")).toBeNull();
  });
});

describe("a file that is too large", () => {
  it("is not sent", async () => {
    render(form());
    const file = new File(["a"], "a.csv");
    Object.defineProperty(file, "size", { value: IMPORT_MAX_BYTES + 1 });
    const get = vi.spyOn(FormData.prototype, "get").mockReturnValue(file);
    await submit();
    get.mockRestore();
    expect(screen.getByRole("alert").textContent).toContain("größer als 8 MB");
    expect(uploadAction).not.toHaveBeenCalled();
  });
});
