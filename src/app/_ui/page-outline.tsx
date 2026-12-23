import type { Heading } from "@/lib/pages/format/html";

const INDENT = ["", "pl-4", "pl-8", "pl-12", "pl-16", "pl-20"];

/** The headings of a page to jump to, if there are any to choose from. */
export function Outline({ headings }: { headings: Heading[] }) {
  if (headings.length < 2) return null;
  const top = Math.min(...headings.map(({ level }) => level));
  return (
    <details className="border-line rounded-box border px-3">
      <summary className="min-h-target cursor-pointer content-center font-medium">
        Auf dieser Seite
      </summary>
      <nav aria-label="Gliederung">
        <ul className="pb-2 text-sm">
          {headings.map(({ id, level, text }) => (
            <li key={id} className={INDENT[level - top]}>
              <a
                href={`#${id}`}
                className="min-h-target flex items-center wrap-anywhere underline"
              >
                <span className="min-w-0">{text}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </details>
  );
}
