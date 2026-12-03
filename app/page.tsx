import type { Metadata } from "next";
import Gallery from "./gallery";
import { heroImageUrl, siteUrl } from "./site-config";

const phone = "+91 85939 96047";
const phoneLink = `tel:${phone.replaceAll(" ", "")}`;
const directionsUrl = "https://www.google.com/maps/dir/?api=1&destination=Rexon+Residency%2C+Kattappana&destination_place_id=ChIJBSAuh-OpBzsRhIKqSvoRWUY";

export const metadata: Metadata = {
  title: { absolute: "Rexon Residency · Kattappana, Kerala" },
  description: "Explore Rexon Residency in Kattappana, Kerala. See guest rooms, view photos and get directions from Errattayar Road.",
  alternates: siteUrl ? { canonical: siteUrl } : undefined,
  openGraph: {
    type: "website",
    title: "Rexon Residency · Kattappana",
    description: "Explore the rooms, view photos and find your way to Rexon Residency in Kattappana, Kerala.",
    url: siteUrl,
    images: heroImageUrl ? [heroImageUrl] : undefined,
  },
};

const hotel = {
  "@context": "https://schema.org",
  "@type": "Hotel",
  name: "Rexon Residency",
  url: siteUrl?.href,
  image: heroImageUrl?.href,
  telephone: phone,
  address: {
    "@type": "PostalAddress",
    streetAddress: "Near Errattayar Road",
    addressLocality: "Kattappana",
    addressRegion: "Kerala",
    postalCode: "685508",
    addressCountry: "IN",
  },
};

const rooms = [
  {
    id: "ac",
    name: "Deluxe Room (AC)",
    image: "room-bright",
    width: 1400,
    height: 933,
    alt: "Deluxe AC room with a double bed and orange curtains",
    description: "Air conditioning, a double bed, a flat-screen TV and a private bathroom with a shower.",
    price: "₹1,700",
    bookText: "Book AC room",
  },
  {
    id: "non-ac",
    name: "Deluxe Room (Non-AC)",
    image: "room-red",
    width: 1280,
    height: 960,
    alt: "Deluxe non-AC room with a double bed, red wall and ceiling fan",
    description: "A ceiling fan, a double bed, a flat-screen TV and a private bathroom with a shower.",
    price: "₹1,200",
    bookText: "Book non-AC room",
  },
];

const attractions = [
  {
    name: "Anchuruli Tunnel",
    description: "See the rock-cut tunnel outlet and waterfall by the Idukki Reservoir, about 10 km from Kattappana town.",
    map: "https://www.google.com/maps/search/?api=1&query=Anchuruli+Tunnel+and+Reservoir%2C+Kanchiyar%2C+Idukki%2C+Keralam",
  },
  {
    name: "Kalvari Mount",
    description: "Look out over the Idukki Reservoir and the surrounding hills from this hilltop viewpoint.",
    map: "https://www.google.com/maps/search/?api=1&query=Calvary+Mount%2C+Calvary+Mount%2C+Idukki%2C+Keralam",
  },
  {
    name: "Thooval Waterfalls",
    description: "See the water spread over the rocks at this waterfall near Eettithoppu.",
    map: "https://maps.app.goo.gl/UFL3aARoPZG4BhxY7",
  },
  {
    name: "Ayyappankovil Hanging Bridge",
    description: "Cross a nearly 200-metre suspension bridge for views of the Periyar River and the forested hills.",
    map: "https://www.google.com/maps/search/?api=1&query=Ayyappancoil+Hanging+Bridge%2C+Ayyappancoil%2C+Idukki%2C+Keralam",
  },
];

export default function HomePage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(hotel).replace(/</g, "\\u003c") }}
      />
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="site-header frame" id="top">
        <a className="brand" href="#top" aria-label="Rexon Residency home">
          <span className="brand-mark" aria-hidden="true">R</span>
          <span>Rexon Residency</span>
        </a>
        <nav className="site-nav" aria-label="Main navigation">
          <a href="#rooms">Rooms</a>
          <a href="#gallery">Gallery</a>
          <a href="#nearby">Nearby</a>
          <a href="#location">Location</a>
        </nav>
        <a className="button button-outline header-call" href={phoneLink}>Call to enquire</a>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="hero frame" aria-labelledby="page-title">
          <img
            className="hero-image"
            src="/assets/hero.webp"
            srcSet="/assets/hero-small.webp 900w, /assets/hero.webp 2000w"
            sizes="(max-width: 720px) calc(100vw - 28px), (max-width: 1512px) calc(100vw - 72px), 1440px"
            width={2000}
            height={1500}
            alt="The illuminated Rexon building and entrance ramp at dusk"
            fetchPriority="high"
          />
          <div className="hero-content">
            <p className="location-tag">Kattappana, Kerala</p>
            <h1 id="page-title">Rexon<br /> Residency</h1>
            <p className="hero-description">AC and non-AC rooms near Errattayar Road in Kattappana.</p>
            <div className="actions">
              <a className="button button-lime" href="#rooms">Explore rooms</a>
              <a className="button button-hero-outline" href={directionsUrl} target="_blank" rel="noopener">Get directions</a>
            </div>
          </div>
        </section>

        <ul className="amenities content" aria-label="Hotel amenities">
          <li>Wi-Fi</li>
          <li>Free on-site parking</li>
          <li>Private bathrooms</li>
          <li>Room service</li>
        </ul>

        <section className="rooms content" id="rooms" aria-labelledby="rooms-title">
          <header className="section-heading">
            <h2 id="rooms-title">Rooms for your stay</h2>
            <p>Both Deluxe Rooms have a double bed and a private bathroom. Choose air conditioning or a ceiling fan.</p>
          </header>
          <div className="room-grid">
            {rooms.map((room) => (
              <article className="room-card" key={room.id}>
                <img
                  src={`/assets/${room.image}.webp`}
                  srcSet={`/assets/${room.image}-small.webp 600w, /assets/${room.image}.webp ${room.width}w`}
                  sizes="(max-width: 650px) calc(100vw - 40px), (max-width: 1260px) 45vw, 576px"
                  width={room.width}
                  height={room.height}
                  loading="lazy"
                  decoding="async"
                  alt={room.alt}
                />
                <div className="room-info">
                  <h3>{room.name}</h3>
                  <p>{room.description}</p>
                  <p className="room-price"><strong>{room.price}</strong> per night</p>
                  <a className="button button-dark room-action" href={`/book?room=${room.id}`}>{room.bookText}</a>
                </div>
              </article>
            ))}
          </div>
          <p className="twin-note"><strong>Prefer separate beds?</strong> Ask about the Deluxe Twin Room.</p>
        </section>

        <Gallery />

        <section className="nearby-section" id="nearby" aria-labelledby="nearby-title">
          <div className="content">
            <header className="section-heading">
              <h2 id="nearby-title">Places to visit nearby</h2>
            </header>
            <ul className="attractions">
              {attractions.map((attraction) => (
                <li key={attraction.name}>
                  <h3>{attraction.name}</h3>
                  <p>{attraction.description}</p>
                  <a href={attraction.map} aria-label={`View ${attraction.name} on Google Maps`} rel="noopener" target="_blank">
                    View on map
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="location-section content" id="location" aria-labelledby="location-title">
          <figure className="entrance">
            <img
              src="/assets/gallery-entrance.webp"
              srcSet="/assets/gallery-entrance-small.webp 450w, /assets/gallery-entrance.webp 1050w"
              sizes="(max-width: 760px) calc(100vw - 40px), (max-width: 1260px) 47vw, 600px"
              width={1050}
              height={1400}
              alt="Daylight view of the entrance ramp below the Rooms sign"
              loading="lazy"
              decoding="async"
            />
            <figcaption>The entrance ramp from Errattayar Road</figcaption>
          </figure>
          <div className="location-copy">
            <h2 id="location-title">Find us in<br /> Kattappana</h2>
            <address>
              <strong>Rexon Residency</strong><br />
              Near Errattayar Road<br />
              Kattappana, Idukki, Kerala 685508
            </address>
            <p>Look for the Rooms sign above the ramp. Call <a className="phone-text" href={phoneLink}>{phone}</a> for rates and availability.</p>
            <div className="actions location-actions">
              <a className="button button-dark" href={directionsUrl} target="_blank" rel="noopener">Directions on Google Maps</a>
            </div>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="content footer-inner">
          <a className="brand" href="#top" aria-label="Rexon Residency, back to top">
            <span className="brand-mark" aria-hidden="true">R</span>
            <span>Rexon Residency</span>
          </a>
          <p>Kattappana, Kerala</p>
          <a className="photo-credits" href="/assets/photo-credits.txt">Photo credits</a>
        </div>
      </footer>
    </>
  );
}
