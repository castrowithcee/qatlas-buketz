import type { Root } from "mdast";
import Markdown, { defaultUrlTransform, type Options } from "react-markdown";
import type { Processor } from "unified";
import { mentionedAccount, mentionedAgent } from "@/lib/notifications/rules";
import type { LinkPreviewCard } from "@/lib/link-previews";
import type { TargetTitle } from "@/lib/pages/content-titles";
// Not from the index, which brings code of the server along.
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import { showFormats } from "./markdown-formats";
import { showShortIds } from "./markdown-short-ids";

/**
 * Markdown that others wrote. react-markdown drops HTML and unsafe addresses. Images become links,
 * because loading them would tell a foreign server who reads the task. Tables, task lists and what the editor writes
 * beyond that are shown formatted, see `showFormats`. A mention shows the name in
 * `mentions` and is plain text without one. A text beyond the limits that keep parsing fast is shown
 * as it is.
 */
export function SafeMarkdown({
  children,
  mentions = {},
  agents = {},
  titles,
  shortIds = titles,
  previews,
  prepare,
}: {
  children: string;
  mentions?: Record<string, string>;
  /** What stands for the mention of an agent, by its id. Without it the mention is plain text. */
  agents?: Record<string, React.ReactNode>;
  /** What the reader may see of what is referred to. Without it a reference keeps the text of its source. */
  titles?: TargetTitle[];
  /** What the short ids in the text lead to, for a text that has no references. */
  shortIds?: TargetTitle[];
  /** Stored previews of the addresses that chips show. */
  previews?: LinkPreviewCard[];
  /** Changes the text before it is shown, such as what it names. */
  prepare?: (tree: Root) => void;
}) {
  return (
    <div
      data-markdown
      className="flex min-w-0 flex-col gap-2 text-sm break-words [&_.task-list-item]:list-none [&_code]:break-all [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_ul]:list-disc [&_ul]:pl-5"
    >
      {render(children, mentions, agents, titles, shortIds, previews, prepare)}
    </div>
  );
}

function render(
  text: string,
  mentions: Record<string, string>,
  agents: Record<string, React.ReactNode>,
  titles?: TargetTitle[],
  shortIds: TargetTitle[] = [],
  previews?: LinkPreviewCard[],
  prepare?: (tree: Root) => void,
) {
  // As the parser takes it.
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const options: Options = {
    children: source,
    remarkPlugins: [
      function (this: Processor) {
        // The parser of pages, with its limits for hostile text.
        this.parser = (document) => parseMarkdown(String(document));
        return (tree) => {
          prepare?.(tree as Root);
          showFormats(tree as Root, source, mentions, titles, previews);
          showShortIds(tree as Root, shortIds);
        };
      },
    ],
    urlTransform: (url, key) =>
      key === "href" && (mentionedAccount(url) ?? mentionedAgent(url))
        ? url
        : defaultUrlTransform(url),
    components: {
      a: ({ href, title, children, node }) => {
        // Only showFormats, showShortIds and prepare set these, a source cannot.
        const own = node?.properties;
        if (own?.["data-own"] !== undefined) {
          return (
            <a
              href={href}
              data-tip={title}
              aria-description={title}
              data-kind={own["data-kind"] as string | undefined}
              data-status={own["data-status"] as string | undefined}
              data-mark={own["data-mark"] as string | undefined}
              className="underline"
            >
              {children}
            </a>
          );
        }
        // No address that leads anywhere.
        const agent = href ? mentionedAgent(href) : null;
        if (agent) return agents[agent] ?? <>{children}</>;
        const account = href ? mentionedAccount(href) : null;
        if (!account) {
          return (
            <ForeignLink
              href={href}
              title={title}
              kind={node?.properties["data-kind"] as string | undefined}
            >
              {children}
            </ForeignLink>
          );
        }
        return mentions[account] ? (
          <span className="bg-active rounded-control px-1 font-semibold">
            @{mentions[account]}
          </span>
        ) : (
          <>{children}</>
        );
      },
      table: ({ children }) => (
        <div
          role="region"
          aria-label="Tabelle"
          tabIndex={0}
          className="max-w-full overflow-x-auto"
        >
          <table className="min-w-full border-collapse [overflow-wrap:normal]">
            {children}
          </table>
        </div>
      ),
      th: ({ children, style }) => (
        <th
          style={style}
          className="border-control min-w-24 border px-2 py-1 text-start align-top font-semibold"
        >
          {children}
        </th>
      ),
      td: ({ children, style }) => (
        <td
          style={style}
          className="border-control min-w-24 border px-2 py-1 align-top"
        >
          {children}
        </td>
      ),
      // Only the boxes of task lists, which nobody can tick here.
      input: ({ checked }) => (
        <input
          type="checkbox"
          checked={Boolean(checked)}
          disabled
          aria-label={checked ? "Erledigt" : "Offen"}
          className="mr-2 min-h-0 min-w-0"
        />
      ),
      img: ({ src, alt, node }) =>
        // The icon or symbol of a chip, loaded from this instance.
        node?.properties["data-part"] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt=""
            loading="lazy"
            data-part={String(node.properties["data-part"])}
          />
        ) : (
          <ForeignLink href={typeof src === "string" ? src : undefined}>
            {alt || "Bild"}
          </ForeignLink>
        ),
    },
  };
  try {
    // Called, not rendered as an element, because only then the error of the parser arrives here.
    return Markdown(options);
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    return <p className="whitespace-pre-wrap">{text}</p>;
  }
}

function ForeignLink({
  href,
  title,
  kind,
  children,
}: {
  href?: string;
  title?: string;
  kind?: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      data-tip={title}
      aria-description={title}
      data-kind={kind}
      rel="noopener noreferrer nofollow"
      target="_blank"
      className="underline"
    >
      {children}
    </a>
  );
}
