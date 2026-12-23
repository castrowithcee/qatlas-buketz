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
  retryAfter: string | null = null;
  url = "";
  key = "";
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(_name: string, value: string) {
    this.key = value;
  }
  getResponseHeader() {
    return this.retryAfter;
  }
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {
    this.onloadend?.();
  }
  async answer(status: number, retryAfter: string | null = null) {
    this.status = status;
    this.retryAfter = retryAfter;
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
  });
  vi.mocked(startReadingAction).mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const inFolder = (path: string) => {
  const file = new File(["# x"], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
};

async function chooseAndStart() {
  render(
    <UploadForm
      workspaceId="w"
      place={{ kind: "project", id: "p" }}
      maxFileBytes={1024 * 1024}
    />,
  );
  fireEvent.change(screen.getByLabelText("Oder ein ganzer Ordner"), {
    target: { files: [inFolder("Vault/a.md"), inFolder("Vault/b/c.md")] },
  });
  expect(screen.getByLabelText("Name der Quelle")).toHaveProperty(
    "value",
    "Vault",
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Hochladen und prüfen" }),
    );
  });
}

describe("the upload of a collection", () => {
  it("sends the files with their paths, then lets them be read", async () => {
    await chooseAndStart();
    expect(createImportAction).toHaveBeenCalledWith(
      { kind: "project", id: "p" },
      "Vault",
    );
    await FakeRequest.sent[0]!.answer(201);
    await FakeRequest.sent[1]!.answer(201);
    expect(FakeRequest.sent.map(({ url }) => url)).toEqual([
      "/api/v1/page-imports/i1/files?path=a.md",
      "/api/v1/page-imports/i1/files?path=b%2Fc.md",
    ]);
    expect(startReadingAction).toHaveBeenCalledWith("i1", 1);
    expect(push).toHaveBeenCalledWith(
      "/workspaces/w/projekte/p/einstellungen/seiten-import/i1",
    );
  });

  it("waits as long as the API asks and sends the same again", async () => {
    vi.useFakeTimers();
    await chooseAndStart();
    await FakeRequest.sent[0]!.answer(429, "7");
    expect(screen.getByText(/Pause von 7 Sekunden/)).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(7_000)));
    expect(FakeRequest.sent).toHaveLength(2);
    expect(FakeRequest.sent[1]!.key).toBe(FakeRequest.sent[0]!.key);
    expect(FakeRequest.sent[1]!.url).toBe(FakeRequest.sent[0]!.url);
  });

  it("tells why it failed and goes on where it stopped", async () => {
    await chooseAndStart();
    await FakeRequest.sent[0]!.answer(201);
    await FakeRequest.sent[1]!.answer(403);
    expect(screen.getByRole("alert").textContent).toContain("Berechtigung");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    });
    await FakeRequest.sent[2]!.answer(201);
    expect(createImportAction).toHaveBeenCalledTimes(1);
    expect(FakeRequest.sent[2]!.key).toBe(FakeRequest.sent[1]!.key);
    expect(push).toHaveBeenCalled();
  });

  it("discards the import when it is cancelled", async () => {
    await chooseAndStart();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    });
    expect(cancelImportAction).toHaveBeenCalledWith("i1", 1);
    expect(screen.getByText("Das Hochladen ist abgebrochen.")).toBeTruthy();
    expect(startReadingAction).not.toHaveBeenCalled();
  });
});
