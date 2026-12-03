import type { Metadata } from "next";
import type { ReactNode } from "react";
import { heroImageUrl, siteUrl } from "./site-config";
import "./site.css";

const description =
  "Explore Rexon Residency in Kattappana, Kerala. See guest rooms, view photos and get directions from Errattayar Road.";

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: "Rexon Residency · Kattappana, Kerala",
  description,
  icons: { icon: "/assets/favicon.png" },
  openGraph: {
    type: "website",
    title: "Rexon Residency · Kattappana",
    description,
    images: heroImageUrl ? [heroImageUrl] : undefined,
  },
};

export const viewport = {
  themeColor: "#f7f5ee",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preload" href="/assets/instrument-serif.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
