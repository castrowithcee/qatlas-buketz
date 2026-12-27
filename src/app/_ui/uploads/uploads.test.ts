import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";
import { startUpload, uploadsOf } from "./uploads";

afterEach(() => vi.unstubAllGlobals());

describe("a refused upload", () => {
  it("says that the storage limit is reached and can be sent again", () => {
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        status = 507;
        responseText = '{"error":{"code":"storage_limit_reached"}}';
        upload = {};
        onloadend = () => {};
        open() {}
        setRequestHeader() {}
        send() {
          this.onloadend();
        }
      },
    );
    startUpload("s", "/files", new File(["a"], "a.txt"), () => {}, 10);
    expect(uploadsOf("s")[0]).toMatchObject({
      status: "failed",
      message: STORAGE_LIMIT_MESSAGE,
      retryable: true,
    });
  });
});
