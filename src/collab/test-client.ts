/** Test helper: a browser that has a page open. */

import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import * as Y from "yjs";
import { COLLAB_SILENCE_MS, collabPath } from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { FORMAT_VERSION } from "@/lib/pages/format/types";

export type TestClient = ReturnType<typeof openClient>;

export function openClient(
  base: string,
  pageId: string,
  headers: Record<string, string>,
  token = String(FORMAT_VERSION),
) {
  // Only Node lets a WebSocket have headers.
  class Socket extends WebSocket {
    constructor(address: string) {
      super(address, { headers } as never);
    }
  }
  const closed: { code: number; reason: string }[] = [];
  const socket = new HocuspocusProviderWebsocket({
    url: base.replace(/^http/, "ws").replace(/\/$/, "") + collabPath(pageId),
    WebSocketPolyfill: Socket,
    delay: 20,
    minDelay: 20,
    maxDelay: 200,
    messageReconnectTimeout: COLLAB_SILENCE_MS,
  });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: pageId,
    token,
    onClose: ({ event: { code, reason } }) => {
      closed.push({ code, reason });
      if (code >= 4000) socket.disconnect();
    },
  });
  provider.attach();
  return {
    provider,
    socket,
    /** Why connections ended. */
    closed,
    /** The text of the first block. */
    get text() {
      const block = provider.document.getXmlFragment(FRAGMENT).get(0);
      return (block as Y.XmlElement).get(0) as unknown as Y.XmlText;
    },
    isSaved: () => provider.isSynced && !provider.hasUnsyncedChanges,
    destroy() {
      provider.destroy();
      socket.destroy();
    },
  };
}
