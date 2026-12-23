import localFont from "next/font/local";

export const sans = localFont({
  src: "../_fonts/hanken-grotesk-variable.woff2",
  weight: "100 900",
  variable: "--font-hanken",
  fallback: ["system-ui", "sans-serif"],
});
