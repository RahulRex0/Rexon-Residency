import type { Metadata } from 'next';
import SiteHeader from "../site-header";
import { Footer } from "../footer";
import Booking from './booking';
import './booking.css';

export const metadata: Metadata = {
  title: { absolute: 'Book your stay · Rexon Residency' },
  description: 'Check room availability and plan your stay at Rexon Residency in Kattappana, Kerala.',
  referrer: 'no-referrer',
  robots: { index: false },
};

export default function BookingPage() {
  return (
    <div id="top" className="booking-page">
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader />
      <Booking />
      <Footer />
    </div>
  );
}
