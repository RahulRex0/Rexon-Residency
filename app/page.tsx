import { currency, rooms, phone, phoneLink } from "./hotel";
import SiteHeader from "./site-header";
import Hero from "./hero";
import { Footer } from "./footer";
import { Icon } from "./icons";
import { RoomFeatures } from "./room-features";
import type { Metadata } from "next";
import Gallery from "./gallery";
import { heroImageUrl, siteUrl } from "./site-config";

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
    <div id="top">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(hotel).replace(/</g, "\\u003c") }}
      />
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader home />
      <main id="main" tabIndex={-1}>
        <Hero />
        <ul className="amenities content" aria-label="Hotel amenities">
          <li><Icon name="wifi"/>Wi-Fi</li>
          <li><Icon name="car"/>Free parking</li>
          <li><Icon name="service"/>Room service</li>
          <li><Icon name="shower"/>Private bathrooms</li>
        </ul>

        <section className="rooms content section" id="rooms" aria-labelledby="rooms-title">
          <header className="section-heading">
            <div>
              <p className="eyebrow">Stay at Rexon</p>
              <h2 id="rooms-title">Our rooms</h2>
            </div>
          </header>
          <div className="room-grid">
            {Object.values(rooms).map(room => (
              <article key={room.id}>
                <img
                  src={`/assets/${room.image}.webp`}
                  srcSet={`/assets/${room.image}-small.webp 600w, /assets/${room.image}.webp ${room.width}w`}
                  sizes="(max-width: 700px) 92vw, (max-width: 1400px) 44vw, 610px"
                  width={room.width} height={room.height} loading="lazy" alt={room.alt}
                />
                <h3>{room.label}</h3>
                <RoomFeatures />
                <p>{room.description}</p>
                <div className="room-rate">
                  <span>
                    <strong>{currency.format(room.rate)}</strong> / night
                    <small className="tax-note">Taxes included</small>
                  </span>
                  <a className="button button-outline" href={`/book?room=${room.id}`} aria-label={`Book ${room.label}`}>
                    Book room
                  </a>
                </div>
              </article>
            ))}
          </div>
        </section>
        <Gallery />
        <section className="nearby content section split" id="nearby" aria-labelledby="nearby-title">
          <div className="landscape-print">
            <svg aria-hidden="true" width="0" height="0">
              <defs>
                <filter id="landscape-ink" colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
                  {/* Keep the original contrast while making white and transparent edge pixels clear. */}
                  <feColorMatrix type="luminanceToAlpha" result="light" />
                  <feComposite in="SourceAlpha" in2="light" operator="arithmetic" k2="1.075" k3="-1.15" result="ink" />
                  <feFlood floodColor="var(--wine)" />
                  <feComposite in2="ink" operator="in" />
                </filter>
              </defs>
            </svg>
            <img src="/assets/kerala.webp" alt="" width="960" height="1200" loading="lazy" />
          </div>
          <div>
            <p className="eyebrow">Nearby attractions</p>
            <h2 id="nearby-title">Explore Idukki</h2>
            <ul className="attractions">
              {attractions.map(attraction => (
                <li key={attraction.name}>
                  <a href={attraction.map} rel="noopener" target="_blank" aria-label={`View ${attraction.name} on Google Maps`}>
                    <div><h3>{attraction.name}</h3><p>{attraction.description}</p></div>
                    <Icon name="pin" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>
        <section className="location content section split" id="location" aria-labelledby="location-title">
          <div>
            <p className="eyebrow">Contact &amp; directions</p>
            <h2 id="location-title">Find us in Kattappana</h2>
            <address>
              <strong>Rexon Residency</strong><br />
              Near Errattayar Road, Kattappana<br />
              Idukki, Kerala 685508
            </address>
            <p>Look for the Rooms sign above the entrance ramp.</p>
            <div className="actions">
              <a className="button button-dark" href={directionsUrl} target="_blank" rel="noopener">
                <Icon name="pin" size={18} /> Get directions
              </a>
              <a className="call" href={phoneLink}><Icon name="phone" size={17} />{phone}</a>
            </div>
          </div>
          <div className="location-map">
            <iframe
              title="Map showing Rexon Residency near Errattayar Road, Kattappana"
              src="https://www.google.com/maps?cid=5069102622274388612&z=16&hl=en&output=embed"
              loading="lazy"
              referrerPolicy="no-referrer"
              allowFullScreen
            />
            <div className="location-distance">
              <strong><Icon name="route" size={22} /> About 400&nbsp;m</strong>{" "}
              <span>from Kattappana town centre</span>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
