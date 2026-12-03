# Hosting Custom antiX ISOs for Browser Streaming

To stream a custom or self-hosted antiX `.iso` over HTTPS without downloading the entire file upfront, the file host must satisfy three HTTP requirements:

1. **HTTPS (`https://`)** when antiX WebVM is served over HTTPS.
2. **HTTP `206 Partial Content` support** in response to `Range: bytes=0-524287`.
3. **CORS headers exposing byte-range metadata**:

```http
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, HEAD, OPTIONS
Access-Control-Allow-Headers: Range
Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges
```

## Verifying a Mirror

Open **Configure → Boot Media → Custom HTTPS .iso URL**, paste your URL, and click **Verify** — or test from a terminal:

```bash
curl -sI -H "Origin: https://example.com" -H "Range: bytes=0-0" https://your-bucket.example.com/antiX-26.1_x64-full.iso
```

Confirm the response status is `HTTP/2 206` and includes both `Access-Control-Allow-Origin` and `Content-Range: bytes 0-0/<total>`.

 Cloudflare R2, AWS S3, Backblaze B2, MinIO, Nginx (`add_header Access-Control-Expose-Headers "Content-Length, Content-Range, Accept-Ranges";`), and Archive.org all support these headers natively.
