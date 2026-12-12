import { Icon } from "./icons";

export function RoomFeatures() {
  return (
    <ul className="room-features">
      <li><Icon name="guests" size={22} />Up to 3 guests</li>
      <li><Icon name="bed" />King-size bed</li>
    </ul>
  );
}
