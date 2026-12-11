import { phone, phoneLink } from "./hotel";
import { Brand, Icon } from "./icons";

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="frame footer-inner">
        <Brand />
        <a href={phoneLink} className="call"><Icon name="phone" size={17} />{phone}</a>
        <a href="/assets/photo-credits.txt">Photo credits</a>
        <a className="back-top" href="#top">Back to top <Icon name="right" size={16} /></a>
      </div>
    </footer>
  );
}
