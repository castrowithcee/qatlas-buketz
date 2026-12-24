import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PageBodyView } from "@/app/_ui/page-content";
import { publicSharePath } from "@/lib/auth/routes";
import { getPublicSite } from "@/lib/shares/public";
import { notPublicTitle } from "../answers";

/** Once per request, for the title and the page. */
const load = cache(getPublicSite);

type Address = { token: string; pageId: string | null };

export async function publicMetadata({
  token,
  pageId,
}: Address): Promise<Metadata> {
  const site = await load(token, pageId);
  return { title: site ? (site.page?.title ?? site.name) : notPublicTitle };
}

export async function PublicPage({ token, pageId }: Address) {
  const site = await load(token, pageId);
  if (!site) notFound();
  const { name, pages, page } = site;
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      {name && <p className="font-semibold">{name}</p>}
      {pages.length > 1 && (
        <nav aria-label="Seiten">
          <ul>
            {pages.map(({ id, title, depth }) => (
              <li key={id} style={{ paddingInlineStart: `${depth}rem` }}>
                <a
                  href={publicSharePath(token, id)}
                  aria-current={id === page?.id ? "page" : undefined}
                  className="underline"
                >
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {page ? (
        <article>
          <h1 className="text-2xl font-semibold wrap-anywhere">{page.title}</h1>
          <PageBodyView body={page.body} hasOutline />
        </article>
      ) : (
        <p>Hier gibt es noch keine Seiten.</p>
      )}
    </main>
  );
}
