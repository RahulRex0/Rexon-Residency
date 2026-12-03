import type { Metadata } from 'next';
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
      <header className="site-header frame">
        <a className="brand" href="/" aria-label="Rexon Residency home">
          <span className="brand-mark" aria-hidden="true">R</span>
          <span>Rexon Residency</span>
        </a>
        <nav className="site-nav" aria-label="Main navigation">
          <a href="/#rooms">Rooms</a>
          <a href="/#gallery">Gallery</a>
          <a href="/#location">Location</a>
        </nav>
        <a className="button button-outline header-call" href="tel:+918593996047">Call to enquire</a>
      </header>

      <Booking />

      <footer className="site-footer">
        <div className="content footer-inner">
          <a className="brand" href="/" aria-label="Return to Rexon Residency home">
            <span className="brand-mark" aria-hidden="true">R</span>
            <span>Rexon Residency</span>
          </a>
          <p>Kattappana, Kerala</p>
          <a className="photo-credits" href="tel:+918593996047">+91 85939 96047</a>
        </div>
      </footer>
    </div>
  );
}
