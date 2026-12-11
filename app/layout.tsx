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
  icons: { icon: "/assets/favicon.svg" },
  openGraph: {
    type: "website",
    title: "Rexon Residency · Kattappana",
    description,
    images: heroImageUrl ? [heroImageUrl] : undefined,
  },
};

export const viewport = {
  themeColor: "#faf9f4",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preload" href="/assets/libre-caslon-display.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
