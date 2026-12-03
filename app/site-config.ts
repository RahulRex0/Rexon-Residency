import "server-only";

function readSiteUrl() {
  const configured = process.env.SITE_URL?.trim();
  if (!configured) return;

  const url = new URL(configured);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("SITE_URL must be an HTTP or HTTPS site origin.");
  }
  return url;
}

export const siteUrl = readSiteUrl();
export const heroImageUrl = siteUrl ? new URL("/assets/hero.webp", siteUrl) : undefined;
