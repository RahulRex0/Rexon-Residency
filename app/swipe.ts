import { useRef, type Touch, type TouchEvent } from "react";

export function useSwipe(move: (offset: number) => void) {
  const start = useRef<Touch | null>(null);

  return {
    onTouchStart(event: TouchEvent) {
      start.current = event.touches.length === 1 ? event.touches[0] : null;
    },
    onTouchEnd(event: TouchEvent) {
      if (!start.current || event.touches.length > 0) return;
      const end = event.changedTouches[0];
      const dx = end.clientX - start.current.clientX;
      const dy = end.clientY - start.current.clientY;
      start.current = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy)) move(dx < 0 ? 1 : -1);
    },
  };
}
