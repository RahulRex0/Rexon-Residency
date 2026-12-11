import { Brand } from "../icons";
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
          <Brand />
          <a className="button button-outline" href="/">Guest website</a>
        </div>
      </header>
      <Availability />
    </div>
  );
}
