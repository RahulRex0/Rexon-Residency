"use client";

import { useRef, useState } from "react";
import { phone, phoneLink } from "./hotel";
import { Brand, Icon } from "./icons";

const navigation = [
  ["Home", "#top"],
  ["Rooms", "#rooms"],
  ["Gallery", "#gallery"],
  ["Explore", "#nearby"],
  ["Contact", "#location"],
];

export default function SiteHeader({ home = false }: { home?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  return (
    <header className={"masthead" + (home ? " overlay" : "")} onKeyDown={event => {
      if (expanded && event.key === "Escape") {
        setExpanded(false);
        toggle.current?.focus();
      }
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
    }}>
      <div className="frame nav-wrap">
        <Brand />
        <button className="menu-toggle" aria-label={expanded ? "Close menu" : "Open menu"} ref={toggle}
          aria-expanded={expanded} aria-controls="navigation" onClick={() => setExpanded(!expanded)}>
          <Icon name={expanded ? "close" : "menu"} size={25}/>
        </button>
        <nav id="navigation" aria-label="Main navigation" className={expanded ? "links expanded" : "links"}>
          {navigation.map(([title, hash]) => (
            <a href={home ? hash : "/" + hash} aria-current={home && title === "Home" ? "page" : undefined}
              key={hash} onClick={() => setExpanded(false)}>{title}</a>
          ))}
        </nav>
        <div className="nav-actions">
          <a className="call" href={phoneLink} aria-label={`Call ${phone}`}>
            <Icon name="phone" size={17} /><span>{phone}</span>
          </a>
          {home && <a className="button reserve" href="/book">Book now <Icon name="external" size={17}/></a>}
        </div>
      </div>
    </header>
  );
}
