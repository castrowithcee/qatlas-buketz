import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { Icon } from "@/app/_ui/icons";
import { PageBodyView } from "@/app/_ui/page-content";
import { OutlineButton } from "@/app/_ui/page-outline-button";
import { OutlineMargin } from "@/app/_ui/page-outline-margin";
import { OutlineProvider } from "@/app/_ui/page-outline-source";
import { publicAddresses } from "@/lib/auth/routes";
import { getPublicSite } from "@/lib/shares/public";
import { notPublicTitle } from "../answers";
import { PublicNav } from "./public-nav";
import { PublicSign } from "./public-sign";

/** Once per request, for the title and the page. */
const load = cache(getPublicSite);

type Address = {
  token: string;
  pageId: string | null;
  /** Where it is asked for on the domain of the teamspace, which must not tell the token. */
  domainPath?: string;
};

export async function publicMetadata({
  token,
  pageId,
  domainPath,
}: Address): Promise<Metadata> {
  const site = await load(token, pageId, domainPath !== undefined);
  return { title: site ? (site.page?.title ?? site.name) : notPublicTitle };
}

/** Deeper pages stand in line with these, so that their titles keep room. */
const DEEPEST = 6;

/** Without a frame of the app, and with plain links: nothing is fetched before somebody asks. */
export async function PublicPage({ token, pageId, domainPath }: Address) {
  const onDomain = domainPath !== undefined;
  const site = await load(token, pageId, onDomain);
  if (!site) notFound();
  const addresses = publicAddresses(token, onDomain);
  const { name, pages, page } = site;
  // The title in it has changed, or never was the right one.
  if (onDomain && pageId && page && addresses.page(page) !== domainPath) {
    redirect(addresses.page(page));
  }
  const hasTree = pages.length > 1;
  const headings = page?.body.status === "ok" ? page.body.headings : [];
  const next = page && pages[pages.findIndex(({ id }) => id === page.id) + 1];
  return (
    <OutlineProvider headings={headings}>
      <div className="flex min-h-dvh flex-col">
        <a
          href="#inhalt"
          className="bg-surface text-fg border-control rounded-control min-h-target fixed -top-40 left-2 z-30 inline-flex items-center border px-4 underline focus:top-[calc(env(safe-area-inset-top)+0.5rem)]"
        >
          Zum Inhalt springen
        </a>
        <header className="border-line flex items-center gap-2.5 border-b px-4 py-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] md:px-8">
          {/* A teamspace has its name, a shared page stands for itself. */}
          <PublicSign
            addresses={addresses}
            symbol={name === null ? pages[0]?.symbol : null}
            icon={name === null ? "page" : "knowledge"}
            className="size-5"
          />
          <p className="min-w-0 flex-1 text-base font-semibold wrap-anywhere">
            {name ?? pages[0]?.title}
          </p>
          <OutlineButton />
        </header>
        <div className="flex flex-1">
          <div
            className={`mx-auto grid w-full min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-start items-start gap-4 p-4 md:gap-12 md:p-8 ${hasTree ? "max-w-[70rem] md:grid-cols-[15rem_minmax(0,1fr)]" : "max-w-[52rem]"}`}
          >
            {hasTree && (
              <PublicNav>
                <ul className="grid gap-0.5">
                  {pages.map(({ id, title, depth, symbol }) => (
                    <li key={id}>
                      <a
                        href={addresses.page({ id, title })}
                        aria-current={id === page?.id ? "page" : undefined}
                        style={{
                          paddingInlineStart: `${0.5 + Math.min(depth, DEEPEST) * 0.875}rem`,
                        }}
                        className="text-muted hover:bg-hover hover:text-fg aria-[current]:bg-active aria-[current]:text-fg min-h-target rounded-control flex items-center gap-2 py-1 pr-2 -outline-offset-2 aria-[current]:font-semibold"
                      >
                        <PublicSign addresses={addresses} symbol={symbol} />
                        <span className="min-w-0 wrap-anywhere">{title}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </PublicNav>
            )}
            <main id="inhalt" tabIndex={-1} className="min-w-0">
              {page ? (
                <article>
                  <h1 className="mb-3.5 text-[1.75rem] leading-9 font-[650] wrap-anywhere">
                    {page.title}
                  </h1>
                  {/* The headings of the content start at the third level. */}
                  {headings.length > 0 && <h2 className="sr-only">Inhalt</h2>}
                  <PageBodyView body={page.body} hasOutline />
                  {next && (
                    <p className="border-line mt-8 border-t pt-4">
                      <a
                        href={addresses.page(next)}
                        className="text-accent min-h-target rounded-control inline-flex max-w-full items-center gap-2 font-semibold"
                      >
                        <span className="min-w-0 wrap-anywhere">
                          Weiter: {next.title}
                        </span>
                        <Icon name="forward" />
                      </a>
                    </p>
                  )}
                </article>
              ) : (
                <h1 className="text-xl font-semibold">
                  Hier gibt es noch keine Seiten
                </h1>
              )}
            </main>
          </div>
          <OutlineMargin />
        </div>
        <footer className="text-faint px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] text-xs md:px-8">
          Öffentliche Seite
        </footer>
      </div>
    </OutlineProvider>
  );
}
