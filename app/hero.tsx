"use client";

import { useState } from "react";
import { Icon, Wordmark } from "./icons";
import { useSwipe } from "./swipe";
import StaySearch from "./stay-search";

const slides = [
  { file: "idukki", width: 1923, small: 1150, alt: "Illustration of sunrise over the Idukki hills and reservoir" },
  { file: "room-bright", width: 1400, small: 600, alt: "Deluxe AC Room with a king-size bed at Rexon Residency" },
  {
    file: "entrance-night", width: 2190, smallFile: "gallery-night", small: 870,
    sizes: "(max-width: 760px) 100vw, 55vw",
    alt: "Illuminated Rexon Residency sign and strings of lights at the entrance",
  },
];

export default function Hero() {
  const [current, setCurrent] = useState(0);

  function move(delta: number) {
    setCurrent(index => (index + slides.length + delta) % slides.length);
  }

  const swipe = useSwipe(move);

  return (
    <section className="hero" aria-labelledby="page-title">
      <div className="panorama" data-slide={slides[current].file} {...swipe}>
        <div className="scenes">
          {slides.map(({ file, width, smallFile, small, sizes, alt }, index) => (
            <img key={file} data-scene={file} className={current === index ? "visible" : ""} aria-hidden={current !== index}
              src={`/assets/${file}.webp`} alt={alt} fetchPriority={index === 0 ? "high" : "low"}
              srcSet={`/assets/${smallFile ?? file + "-small"}.webp ${small}w, /assets/${file}.webp ${width}w`}
              sizes={sizes ?? "(max-width: 540px) 1020px, (max-width: 1150px) 1150px, 100vw"} />
          ))}
        </div>
        <div className="hero-copy content">
          <p className="place"><Icon name="pin" size={18} />Kattappana, Kerala</p>
          <h1 id="page-title"><Wordmark /></h1>
          <p className="tagline">A comfortable stay in the heart of the Idukki hills.</p>
        </div>
        <div className="hero-controls content">
          <a className="view-photos" href="#gallery"><Icon name="gallery" size={18} />View gallery</a>
          <div className="slide-controls">
            <div className="slide-position" aria-live="polite" aria-atomic="true">
              <span className="sr">{slides[current].alt}, slide {current + 1} of {slides.length}</span>
              {slides.map(({ file }, i) => (
                <span key={file} className={current === i ? "active" : ""} aria-hidden="true" />
              ))}
            </div>
            <button aria-label="Previous slide" onClick={() => move(-1)}><Icon name="left" /></button>
            <button aria-label="Next slide" onClick={() => move(1)}><Icon name="right" /></button>
          </div>
        </div>
      </div>
      <StaySearch />
    </section>
  );
}
