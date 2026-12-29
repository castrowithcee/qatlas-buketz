import { readFileSync } from "node:fs";
import path from "node:path";
import tailwind from "@tailwindcss/postcss";
import { test as base, type Page } from "@playwright/test";
import { build, type Plugin } from "esbuild";
import postcss from "postcss";

const ADDRESS = "https://component.test/";

/** There is no server on the page. Its actions are never called, but components import them. */
const withoutServer: Plugin = {
  name: "without-server",
  setup: ({ onLoad }) =>
    onLoad({ filter: /\/src\/app\/.*\.tsx?$/ }, ({ path: file }) => {
      const source = readFileSync(file, "utf8");
      if (!source.startsWith('"use server"')) return;
      const names = source.matchAll(/^export async function (\w+)/gm);
      return {
        contents: [...names]
          .map(([, name]) => `export async function ${name}() {}`)
          .join("\n"),
      };
    }),
};

/** Tests a component on a page of its own, whose script is `entry`. Needs neither the app nor an account. */
export const componentTest = (
  entry: string,
  isReady: (page: Page) => Promise<void>,
) =>
  base.extend<object, { files: Map<string, [string, string]> }>({
    files: [
      async ({}, provide) => {
        const css = path.resolve("src/app/globals.css");
        const [bundle, style] = await Promise.all([
          build({
            entryPoints: [entry],
            bundle: true,
            format: "iife",
            jsx: "automatic",
            define: { "process.env.NODE_ENV": '"production"' },
            write: false,
            loader: { ".svg": "dataurl" },
            plugins: [withoutServer],
          }),
          postcss([tailwind()]).process(readFileSync(css, "utf8"), {
            from: css,
          }),
        ]);
        const html = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
        <title>Test</title><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/script.js"></script></html>`;
        await provide(
          new Map([
            ["/", ["text/html", html]],
            ["/style.css", ["text/css", style.css]],
            ["/script.js", ["text/javascript", bundle.outputFiles[0]!.text]],
          ]),
        );
      },
      { scope: "worker" },
    ],
    page: async ({ page, files }, provide) => {
      await page.route(`${ADDRESS}**`, (route) => {
        const file = files.get(new URL(route.request().url()).pathname);
        return file
          ? route.fulfill({ contentType: file[0], body: file[1] })
          : route.fulfill({ status: 404 });
      });
      await page.goto(ADDRESS);
      await isReady(page);
      await provide(page);
    },
  });
