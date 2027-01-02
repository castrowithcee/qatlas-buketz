import { useTranslations } from "next-intl";
import { chatBrowsePath, chatPath, chatThreadsPath } from "@/lib/auth/routes";
import {
  CHAT_CONTENT,
  CHAT_GRID,
  CHAT_HEAD,
  CHAT_LIST,
} from "../chat/chat-grid";
import { PageHeader } from "../page-header";
import { Bone, ConversationBones, Line, RowBones, times } from "./bones";
import type { ContentProps } from "./shapes";

/** The pages of the chat. Where its list of channels is shown already, that stays and can be seen through this. */
export function ChatBones({ pathname, level }: ContentProps) {
  const t = useTranslations("frame.loading");
  const [, , workspaceId = ""] = pathname.split("/");
  const start = chatPath(workspaceId);
  const isStart = pathname === start;
  const title = {
    [chatThreadsPath(workspaceId)]: t("threads"),
    [chatBrowsePath(workspaceId)]: t("browseChannels"),
  }[pathname];
  return (
    <div className={`${CHAT_GRID} min-h-0 flex-1`}>
      <div className={CHAT_HEAD}>
        <PageHeader
          title={title ?? ""}
          titleField={title ? undefined : <Bone className="h-5 w-40" />}
          back={
            isStart
              ? undefined
              : { href: start, label: t("channels"), prefetch: false }
          }
          menu={!title && <span className="size-target shrink-0" />}
        />
        {!title && (
          <div
            className={`flex h-5 items-center ${isStart ? "max-md:hidden" : ""}`}
          >
            <Bone className="h-3 w-24" />
          </div>
        )}
      </div>
      <div className={`${CHAT_LIST} ${isStart ? "" : "max-md:hidden"}`}>
        {level === "page" &&
          times(9, (at) => (
            <div
              key={at}
              className="min-h-target flex items-center gap-2 px-2.5 max-md:min-h-12"
            >
              <Bone className="size-4 shrink-0" />
              <Line at={at} />
            </div>
          ))}
      </div>
      <div
        className={`${CHAT_CONTENT} flex flex-col ${isStart ? "max-md:hidden" : ""}`}
      >
        {title ? (
          <div className="max-w-3xl p-4 md:p-6">
            <RowBones />
          </div>
        ) : (
          <ConversationBones />
        )}
      </div>
    </div>
  );
}
