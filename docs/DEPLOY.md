# Deployment Guide

antiX WebVM supports two deployment modes out of the box:

## 1. Static Hosting (GitHub Pages / Cloudflare Pages / Vercel Static)

Because the app uses relative paths and ES modules with no build step, the repository deploys directly as static files (`.github/workflows/pages.yml` publishes `index.html`, `app/`, `assets/`, and `docs/`).

In static mode:
- **antiX 23.2 (32-bit & 64-bit)** stream directly in the browser from CORS-enabled HTTPS mirrors (`archive.org`) via `ChunkedStreamBuffer`.
- Users can also drag-and-drop any local `antiX-*.iso` onto the viewport or paste any CORS-enabled HTTPS ISO URL.
- Browser NAT (`fetch`), Tab-to-Tab LAN (`inbrowser`), and Public/Custom WebSocket/Wisp relays work identically on HTTPS static hosts.

## 2. Node Server + Diskless Multi-Mirror Relay (`npm start`)

Running `node tools/serve.mjs --port 8080 --host 0.0.0.0` enables `/api/images/<edition>.iso`, which relays `Range: bytes=start-end` requests directly from official antiX HTTPS mirrors (NLUUG, Princeton, Oregon State, UFPR, Archive.org) with CORS and `Content-Range` headers exposed and **zero disk storage** required on the server.

This allows **antiX 26.1 Core** and **antiX 26.1 Full (64-bit)** to stream on one click even from mirrors that do not set browser CORS headers directly.
