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
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48 64x64" },
      { url: "/assets/favicon.png?v=2", type: "image/png", sizes: "128x128" },
      { url: "/assets/favicon.svg?v=2", type: "image/svg+xml", sizes: "any" },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180" },
  },
  openGraph: {
    type: "website",
    title: "Rexon Residency · Kattappana",
    description,
    images: heroImageUrl ? [heroImageUrl] : undefined,
  },
};

export const viewport = {
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preload" href="/assets/rexon.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
