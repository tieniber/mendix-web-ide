// Pan and zoom, for the pictures (flows, domain models, a page's structure) and the page previews:
// drag with the mouse to pan; pinch to zoom, around the pointer: on a touch screen, on a trackpad
// (Chrome and Studio Pro on Windows send it as Ctrl + the wheel, Safari and Studio Pro on macOS as
// gesture events), or Ctrl + the mouse wheel. The stage scrolls, or the page around it does: panning
// scrolls whichever can. A click that ends a drag is not a click (a marked element is not opened).
//
// o: { get(): the scale, set(scale): draw at it, target(el): the element that grows as it zooms (el:
//      where the pointer is), min, max }
// Returns { frame(iframe, el) }: the same in an iframe in the stage (a page preview), el its target.
export function panZoom(stage, o) {
  const min = o.min ?? 0.2, max = o.max ?? 2.5;
  // zoom to s, keeping what is at (x, y) (this window's coordinates) where it is
  const zoomAt = (s, x, y, el) => {
    s = Math.max(min, Math.min(max, s));
    if (Math.abs(s - o.get()) < 1e-4) return;
    const t = o.target(el), r0 = t?.getBoundingClientRect();
    o.set(s);
    if (!r0?.width || !r0.height) return;
    const r1 = t.getBoundingClientRect();
    scroll(r1.left + ((x - r0.left) / r0.width) * r1.width - x, r1.top + ((y - r0.top) / r0.height) * r1.height - y);
  };
  const scroll = (dx, dy) => {
    if (dx) scroller(stage, 'x').scrollLeft += dx;
    if (dy) scroller(stage, 'y').scrollTop += dy;
  };

  // on: the stage, or an iframe's document; at(e): the event's point in this window
  function listen(on, at, el, view) {
    const touches = new Map();
    let pinch = null, drag = null, gesture = null, swallow = false;
    const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    on.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, at(e));
        if (touches.size === 2) pinch = { d: spread(), s: o.get() };
        return;
      }
      if (e.button !== 0 || e.target.closest?.('button, a[href], input, select, textarea, label, [contenteditable]')) return;
      drag = { id: e.pointerId, x: e.screenX, y: e.screenY, moved: false };
    });
    on.addEventListener('pointermove', (e) => {
      if (touches.has(e.pointerId)) {
        touches.set(e.pointerId, at(e));
        if (pinch && touches.size === 2) {
          const [a, b] = [...touches.values()];
          zoomAt(pinch.s * spread() / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2, el);
        }
        return;
      }
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        const root = on.documentElement || on;
        root.setPointerCapture?.(e.pointerId);
        root.style.cursor = 'grabbing';
        root.style.userSelect = 'none';
      }
      e.preventDefault();
      scroll(-dx, -dy);
      drag.x = e.screenX; drag.y = e.screenY;
    });
    const up = (e) => {
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch = null;
      if (drag?.id !== e.pointerId) return;
      if (drag.moved) {
        const root = on.documentElement || on;
        root.style.cursor = ''; root.style.userSelect = '';
        swallow = true;
        setTimeout(() => { swallow = false; }, 0);
      }
      drag = null;
    };
    on.addEventListener('pointerup', up);
    on.addEventListener('pointercancel', up);
    // before any other click handler (a window's capture comes first)
    view.addEventListener('click', (e) => { if (swallow) { swallow = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
    on.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (gesture) return; // Safari: the gesture events do it
      const p = at(e), d = Math.max(-50, Math.min(50, e.deltaMode ? e.deltaY * 20 : e.deltaY));
      zoomAt(o.get() * Math.exp(-d * 0.01), p.x, p.y, el);
    }, { passive: false });
    on.addEventListener('gesturestart', (e) => { e.preventDefault(); gesture = { s: o.get() }; });
    on.addEventListener('gesturechange', (e) => { if (!gesture) return; e.preventDefault(); const p = at(e); zoomAt(gesture.s * e.scale, p.x, p.y, el); });
    on.addEventListener('gestureend', (e) => { e.preventDefault(); gesture = null; });
    (on.documentElement || on).style.touchAction = 'pan-x pan-y';
  }

  listen(stage, (e) => ({ x: e.clientX, y: e.clientY }), null, stage);
  return {
    frame(iframe, el) {
      const doc = iframe.contentDocument;
      if (!doc || doc.mxrPanZoom) return;
      doc.mxrPanZoom = true;
      // the frame is scaled (a transform): its points, in this window
      const at = (e) => {
        const r = iframe.getBoundingClientRect(), k = r.width / (iframe.offsetWidth || r.width || 1);
        return { x: r.left + e.clientX * k, y: r.top + e.clientY * k };
      };
      listen(doc, at, el, iframe.contentWindow);
    },
  };
}

// what scrolls along an axis: the nearest box around el that can, else the page
function scroller(el, axis) {
  for (let p = el; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p);
    const can = axis === 'x' ? /auto|scroll/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1 : /auto|scroll/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1;
    if (can) return p;
  }
  return document.scrollingElement;
}
