// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelImportAction,
  createImportAction,
  startReadingAction,
} from "./actions";
import { UploadForm } from "./upload-form";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("./actions", () => ({
  cancelImportAction: vi.fn(async () => {}),
  createImportAction: vi.fn(),
  startReadingAction: vi.fn(),
}));

class FakeRequest {
  static sent: FakeRequest[] = [];
  upload: { onprogress?: (event: object) => void } = {};
  onloadend?: () => void;
  status = 0;
  url = "";
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  getResponseHeader() {
    return null;
  }
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {
    this.onloadend?.();
  }
  async answer(status: number) {
    this.status = status;
    await act(async () => this.onloadend?.());
  }
}

beforeEach(() => {
  FakeRequest.sent = [];
  vi.clearAllMocks();
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
  vi.mocked(createImportAction).mockResolvedValue({
    status: "created",
    id: "i1",
    version: 1,
    baseId: "b1",
  });
  vi.mocked(startReadingAction).mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function choose(name: string, content: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/CSV-Datei/), {
      target: { files: [new File([content], name)] },
    });
  });
}
const submit = () =>
  act(async () => {
    fireEvent.submit(screen.getByRole("form", { name: "Datei hochladen" }));
  });

describe("the upload of a base file", () => {
  it("creates the base under the name in the file and opens the import", async () => {
    render(<UploadForm workspaceId="w" />);
    await choose("export.json", '{"base":{"name":"Lager"}}');
    const name = screen.getByLabelText("Name der neuen Base");
    expect((name as HTMLInputElement).value).toBe("Lager");
    await submit();
    expect(createImportAction).toHaveBeenCalledWith(
      expect.objectContaining({
        baseId: null,
        name: "Lager",
        format: "qatlas-one-base",
      }),
    );
    expect(FakeRequest.sent[0]!.url).toBe("/api/v1/base-imports/i1/content");
    await FakeRequest.sent[0]!.answer(201);
    expect(startReadingAction).toHaveBeenCalledWith("i1", 1);
    expect(push).toHaveBeenCalledWith(
      "/workspaces/w/bases/b1/einstellungen/import/i1",
    );
  });

  it("goes on with the same import after a failure, without a second base", async () => {
    render(<UploadForm workspaceId="w" />);
    await choose("lager.csv", "a;b\n1;2\n");
    await submit();
    await FakeRequest.sent[0]!.answer(500);
    expect(screen.getByRole("alert").textContent).toContain("nicht speichern");
    await submit();
    expect(createImportAction).toHaveBeenCalledTimes(1);
    expect(FakeRequest.sent).toHaveLength(2);
    expect(cancelImportAction).not.toHaveBeenCalled();
  });

  it("takes a CSV file only for a table and leads there", async () => {
    render(<UploadForm workspaceId="w" baseId="b" tableId="t" />);
    await choose("a.json", "{}");
    expect(screen.getByRole("alert").textContent).toContain("CSV");
    await choose("a.csv", "a\n1\n");
    await submit();
    await FakeRequest.sent[0]!.answer(201);
    expect(push).toHaveBeenCalledWith(
      "/workspaces/w/bases/b1/einstellungen/import/i1?tabelle=t",
    );
  });

  it("takes a ZIP as the archive of a base", async () => {
    render(<UploadForm workspaceId="w" />);
    await choose("lager.zip", "PK\u0003\u0004");
    expect(screen.getByRole("status").textContent).toContain(
      "Archiv einer Base aus Qatlas One",
    );
    await submit();
    expect(createImportAction).toHaveBeenCalledWith(
      expect.objectContaining({ format: "qatlas-one-base", name: "lager" }),
    );
  });
});
