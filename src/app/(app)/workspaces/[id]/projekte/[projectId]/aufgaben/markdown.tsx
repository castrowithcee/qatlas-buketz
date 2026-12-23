import Markdown, { defaultUrlTransform, type Options } from "react-markdown";
import type { Processor } from "unified";
import { mentionedAccount } from "@/lib/notifications/rules";
// Not from the index, which brings code of the server along.
import {
  LimitError,
  limits as markdownLimits,
} from "@/lib/pages/format/parser-limits";

/**
 * Markdown that others wrote. react-markdown drops HTML and unsafe addresses. Images become links,
 * because loading them would tell a foreign server who reads the task. A mention shows the name in
 * `mentions` and is plain text without one. A text beyond the limits that keep parsing fast is shown
 * as it is.
 */
export function SafeMarkdown({
  children,
  mentions = {},
}: {
  children: string;
  mentions?: Record<string, string>;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm break-words [&_code]:break-all [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_ul]:list-disc [&_ul]:pl-5">
      {render(children, mentions)}
    </div>
  );
}

function render(text: string, mentions: Record<string, string>) {
  // Read like findMentions reads it.
  const source = text.replace(/\r\n?/g, "\n");
  const options: Options = {
    children: source,
    remarkPlugins: [
      function (this: Processor) {
        this.data().micromarkExtensions = [markdownLimits(source)];
      },
    ],
    urlTransform: (url, key) =>
      key === "href" && mentionedAccount(url) ? url : defaultUrlTransform(url),
    components: {
      a: ({ href, children }) => {
        const account = href ? mentionedAccount(href) : null;
        if (!account) {
          return <ForeignLink href={href}>{children}</ForeignLink>;
        }
        return mentions[account] ? (
          <span className="bg-active rounded-control px-1 font-semibold">
            @{mentions[account]}
          </span>
        ) : (
          <>{children}</>
        );
      },
      img: ({ src, alt }) => (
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
  children,
}: {
  href?: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      rel="noopener noreferrer nofollow"
      target="_blank"
      className="underline"
    >
      {children}
    </a>
  );
}
