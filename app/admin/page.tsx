import type { Metadata } from "next";
import Availability from "./availability";
import "./admin.css";

export const metadata: Metadata = {
  title: "Manage availability · Rexon Residency",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function AdminPage() {
  return (
    <div className="admin-page">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="admin-header">
        <div className="admin-frame admin-header-content">
          <a className="brand" href="/" aria-label="Rexon Residency home">
            <span className="brand-mark" aria-hidden="true">R</span>
            <span>Rexon Residency</span>
          </a>
          <a className="button button-outline" href="/">Guest website</a>
        </div>
      </header>
      <Availability />
    </div>
  );
}
