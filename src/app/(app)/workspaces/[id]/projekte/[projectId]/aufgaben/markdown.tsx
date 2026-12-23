import Markdown, { defaultUrlTransform } from "react-markdown";
import { mentionedAccount } from "@/lib/notifications/rules";

/**
 * Markdown that others wrote. react-markdown drops HTML and unsafe addresses. Images become links,
 * because loading them would tell a foreign server who reads the task. A mention shows the name in
 * `mentions` and is plain text without one.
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
      <Markdown
        urlTransform={(url, key) =>
          key === "href" && mentionedAccount(url)
            ? url
            : defaultUrlTransform(url)
        }
        components={{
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
        }}
      >
        {children}
      </Markdown>
    </div>
  );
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
