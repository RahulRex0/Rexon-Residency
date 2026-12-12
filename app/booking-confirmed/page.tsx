import type { Metadata } from "next";
import { Footer } from "../footer";
import SiteHeader from "../site-header";
import Confirmation from "./confirmation";
import "./confirmation.css";

export const metadata: Metadata = {
  title: { absolute: "Your booking · Rexon Residency" },
  description: "Your stay at Rexon Residency in Kattappana, Kerala.",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function ConfirmationPage() {
  return (
    <div id="top" className="booking-page confirmation-page">
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader />
      <main id="main" className="confirmation-main">
        <Confirmation />
        <noscript>Open your booking email for your stay details and reference.</noscript>
      </main>
      <Footer />
    </div>
  );
}
