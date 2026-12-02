# Console mouse input

The cloud console uses noVNC's absolute pointer events. The browser VM uses
v86's mouse adapter, which may report relative motion or VMware absolute
motion depending on the guest. The console's Controls menu offers Guest and
System cursor display modes; the browser VM also offers mouse capture, which
can be released with Escape or Ctrl+Alt+G.

Local modifications to vendored input code:

- `assets/novnc/core/util/cursor.js` places the touch/fallback cursor in the
  document body normally and moves it into the active fullscreen subtree.
  Cursor positions include the hotspot. This avoids fixed-position coordinates
  being offset by a transformed console ancestor.
- `assets/novnc/core/util/events.js` moves the mouse capture overlay into the
  fullscreen subtree while a drag is active.
- `assets/novnc/core/rfb.js` reconciles button state after a missed mouseup and
  releases pressed buttons on window blur or when the document is hidden.
- `assets/v86/libv86.js` scales unlocked relative motion from CSS pixels into
  framebuffer pixels, releases held buttons when input is disabled, and
  accepts a button release outside the display. Pointer-locked motion is left
  unscaled. These changes are in the vendored, minified browser bundle and
  must be reapplied if it is replaced.

Run `npm test` and, with Playwright and Chromium installed,
`CHROME_BIN=/path/to/chromium npm run smoke:browser`. The browser smoke test
checks scaled noVNC pointer messages, left and right clicks, scrolling, drag
release, fullscreen capture, fallback cursor positioning, and the real v86
mouse adapter. These tests use a fake noVNC channel and do not replace testing
a live remote desktop.
