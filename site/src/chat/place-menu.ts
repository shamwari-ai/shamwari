/** Between a menu and what opened it, and between a menu and the edge of the screen, in CSS px. */
const GAP = 4;
const EDGE = 8;

/**
 * Show a popover menu beside what opened it, and keep all of it on the screen. `below` moves above when there is no room
 * under the anchor; `above` is for the message box, which is already at the bottom.
 */
export function showMenuBeside(menu: HTMLElement, anchor: Element, side: 'above' | 'below'): void {
  const r = anchor.getBoundingClientRect();
  const at = (left: number, top: number) => {
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };
  at(Math.max(EDGE, r.left), side === 'above' ? r.top - GAP : r.bottom + GAP);
  menu.showPopover();
  // Its size is only known once it is shown.
  const box = menu.getBoundingClientRect();
  const above = Math.max((side === 'above' ? (window.visualViewport?.offsetTop ?? 0) : 0) + EDGE, r.top - box.height - GAP);
  const fitsBelow = r.bottom + GAP + box.height <= innerHeight - EDGE;
  at(Math.max(EDGE, Math.min(r.left, innerWidth - box.width - EDGE)), side === 'above' || !fitsBelow ? above : r.bottom + GAP);
}
