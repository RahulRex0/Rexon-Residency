"use client";

import { Icon } from "./icons";
import { useSwipe } from "./swipe";
import { useRef, useState } from "react";
import type { MouseEvent } from "react";

const photos = [
  { file: "hero", caption: "Rexon Residency at dusk" },
  { file: "room-bright", caption: "Deluxe Room with one double bed" },
  { file: "room-twin", caption: "Deluxe Twin Room with two separate beds" },
  { file: "room-red", caption: "Double room with a red wall" },
  { file: "gallery-patterned", caption: "Double room with a patterned wall" },
  { file: "gallery-orange", caption: "Double room with an orange wall" },
  { file: "gallery-purple", caption: "Double room with a purple bedspread" },
  { file: "gallery-night", caption: "Entrance and lights at night" },
  { file: "gallery-hall", caption: "Guest room hallway" },
  { file: "gallery-bath", caption: "Guest bathroom" },
  { file: "gallery-entrance", caption: "Entrance ramp in daylight" },
  { file: "gallery-single", caption: "Single bed by the window" },
] as const;

const standardThumbnailSizes = "(max-width: 540px) 48vw, 25vw";

const thumbnails = [
  {
    index: 4,
    className: "gallery-link gallery-feature",
    width: 1050,
    height: 1400,
    smallWidth: 450,
    sizes: "(max-width: 540px) calc(100vw - 40px), 48vw",
    alt: "Double room with a patterned wall and orange curtains",
    label: "Enlarge the double room with a patterned wall",
  },
  {
    index: 7,
    className: "gallery-link gallery-night",
    width: 870,
    height: 1400,
    smallWidth: 373,
    sizes: standardThumbnailSizes,
    alt: "Rexon Residency sign and lit building entrance at night",
    label: "Enlarge the entrance at night",
  },
  {
    index: 6,
    className: "gallery-link",
    width: 1400,
    height: 932,
    smallWidth: 600,
    sizes: standardThumbnailSizes,
    alt: "Carved double bed with a purple bedspread",
    label: "Enlarge the double room with a purple bedspread",
  },
  {
    index: 8,
    className: "gallery-link gallery-hall",
    width: 1050,
    height: 1400,
    smallWidth: 450,
    sizes: standardThumbnailSizes,
    alt: "Hallway leading to the guest rooms",
    label: "Enlarge the guest hallway",
  },
  {
    index: 5,
    className: "gallery-link gallery-orange",
    width: 1050,
    height: 1400,
    smallWidth: 450,
    sizes: standardThumbnailSizes,
    alt: "Bed beside an orange wall",
    label: "Enlarge the orange room",
  },
] as const;

export default function Gallery() {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const supportsDialog = typeof dialog?.showModal === "function";
  const currentPhoto = currentIndex === null ? undefined : photos[currentIndex];

  function openPhoto(index: number, opener: HTMLElement) {
    if (!supportsDialog || !dialog) return;
    trigger.current = opener;
    setCurrentIndex(index);
    dialog.showModal();
  }

  function openThumbnail(event: MouseEvent<HTMLAnchorElement>, index: number) {
    if (!supportsDialog || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openPhoto(index, event.currentTarget);
  }

  function movePhoto(offset: number) {
    setCurrentIndex((index) => ((index ?? 0) + offset + photos.length) % photos.length);
  }

  function finishClose() {
    trigger.current?.focus({ preventScroll: true });
  }

  const swipe = useSwipe(movePhoto);

  return (
    <section className="gallery-section section" id="gallery" aria-labelledby="gallery-title">
      <div className="content">
        <header className="section-heading gallery-heading">
          <div><p className="eyebrow">Inside Rexon</p><h2 id="gallery-title">Photo gallery</h2></div>
          <button
            className="button button-gallery-outline gallery-open"
            type="button"
            hidden={!supportsDialog}
            onClick={(event) => openPhoto(0, event.currentTarget)}
          >
            <Icon name="gallery" size={18} /> View all {photos.length} photos
          </button>
        </header>
        <div className="gallery-grid">
          {thumbnails.map((thumbnail) => {
            const { file } = photos[thumbnail.index];
            return (
              <a
                className={thumbnail.className}
                key={file}
                href={`/assets/${file}.webp`}
                aria-label={thumbnail.label}
                onClick={(event) => openThumbnail(event, thumbnail.index)}
              >
                <img
                  src={`/assets/${file}-small.webp`}
                  srcSet={`/assets/${file}-small.webp ${thumbnail.smallWidth}w, /assets/${file}.webp ${thumbnail.width}w`}
                  sizes={thumbnail.sizes}
                  width={thumbnail.width}
                  height={thumbnail.height}
                  alt={thumbnail.alt}
                  loading="lazy"
                  decoding="async"
                />
              </a>
            );
          })}
        </div>
      </div>

      <dialog
        className="lightbox"
        aria-labelledby="lightbox-title"
        ref={setDialog}
        hidden={!supportsDialog}
        onClose={finishClose}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            movePhoto(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <div className="lightbox-content">
          <header className="lightbox-header">
            <h2 id="lightbox-title">Rexon Residency photos</h2>
            <button className="button lightbox-close" type="button" autoFocus onClick={() => dialog?.close()} aria-label="Close gallery"><Icon name="close" /></button>
          </header>
          <figure className="lightbox-figure" {...swipe}>
            {currentPhoto && (
              <img className="lightbox-image" alt={currentPhoto.caption} src={`/assets/${currentPhoto.file}.webp`} />
            )}
            <figcaption className="lightbox-caption" aria-live="polite" aria-atomic="true">
              {currentPhoto && currentIndex !== null && `${currentPhoto.caption} · ${currentIndex + 1} of ${photos.length}`}
            </figcaption>
          </figure>
          <div className="lightbox-controls">
            <button className="button lightbox-previous" type="button" onClick={() => movePhoto(-1)} aria-label="Previous photo"><Icon name="left" /></button>
            <button className="button lightbox-next" type="button" onClick={() => movePhoto(1)} aria-label="Next photo"><Icon name="right" /></button>
          </div>
        </div>
      </dialog>
    </section>
  );
}
