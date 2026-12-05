# Security Review

Date: 2026-11-30

## Scope

Security review limited to `index.html`. The hosting configuration, HTTP response headers, hosting infrastructure, and any files outside `index.html` could not be verified.

## Findings

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟠 HIGH | index.html | 12, 856-862 | Historical: PDF.js 3.11.174 vulnerable to CVE-2024-4367 (resolved) | 8/10 |

### 1. PDF.js vulnerable to JavaScript evaluation

**Severity:** HIGH

**Location:** Historical finding at `index.html:12, 856-862`

**Problem:** The previous version loaded PDF.js 3.11.174, affected by CVE-2024-4367. It has been replaced with PDF.js 4.2.67 and `isEvalSupported: false`.

**Impact:** Arbitrary JavaScript may execute in the origin hosting the application. The attacker could interact with accessible browser data and application features permitted to that origin.

**Prerequisites:** The victim must open a specially crafted PDF that reaches the PDF.js fallback path.

**Remediation:**

1. Upgrade PDF.js to a fixed release (at least 4.2.67).
2. If upgrading is not immediately possible, set `isEvalSupported: false` explicitly for `getDocument`.
3. Set and test a restrictive Content Security Policy, including at least `script-src 'self'`, and ensure PDF.js is served as a local, integrity-checked dependency.

## Remediation Status

- PDF.js upgraded locally to 4.2.67.
- PDF.js fallback explicitly sets `isEvalSupported: false`.
- External font and script CDNs removed.
- Local dependencies added under `vendor/`.
- CSP, permissions policy, referrer policy, PDF size and page limits, PDF signature validation, and safe output filenames applied.

## Follow-up (2026-11-30)

- **Fixed: inline script blocked by its own CSP hash.** The `sha256` in `script-src` had been computed over the raw file bytes (CRLF line endings). Browsers normalize CRLF to LF before hashing inline scripts, so the main `<script type="module">` was refused and the app could not run once served over HTTP. The hash is now computed on the LF-normalized script text. Verified in Chrome over HTTP: no CSP violation, compression completes.
- **Recompute the hash after every edit of the inline script** (normalize line endings to LF first), otherwise the page stops working.
- **Privacy hardening completed.** GoatCounter analytics code and all optional third-party tracking have been removed. The page now makes no analytics or other application network requests by design; `connect-src 'none'` is enforced.
- **HTML injection sinks removed.** Dynamic result panels and mode-size labels no longer use `innerHTML`; content is inserted with DOM text nodes.
- **Dependency checksums recorded.** SHA-384 checksums for all local files under `vendor/` are in `vendor/SHA384SUMS.txt`.
- **HTTP-only limitations noted.** The CSP and referrer policy in `<meta>` apply only to browsers that support these directives in meta elements. For the strongest deployment guarantees, serve CSP and `Permissions-Policy` as HTTP response headers as well, and keep `vendor/` dependencies under trusted deployment control.
- **WhatsApp fallback corrected.** WhatsApp is opened before the asynchronous download fallback, preventing popup blocking after `await`. Native file sharing remains the first choice and all sharing exceptions fall back safely.
- **PDF text preservation corrected.** The fallback now detects text in PDF pages and preserves the original PDF instead of rasterizing it. This avoids blurry, non-selectable output and prevents unnecessary growth for text-only documents. Accepted input size is capped at 400 MB.
- **Text-only PDF rebuilding added.** Text-only documents are now detected and rebuilt with compressed PDF text streams rather than rasterized or kept unchanged. This targets substantially smaller output, typically around 85% for bloated text documents, while preserving text searchability and selection. The result is kept only when it is smaller than the original.
- **Operational regression corrected.** Inline application JavaScript was externalized to `app.js`; PDF.js is loaded separately by `pdf-loader.js`. This removes CSP-hash dependence on browser line-ending normalization and restores direct opening of `index.html`. Under `file:`, PDF.js may be unavailable because browsers block local ES modules, but the local PDF-lib and jsPDF paths remain functional. Serve the folder over HTTP for the full PDF.js fallback.

## Follow-up (2026-12-05)

- **Dependency integrity restored.** `vendor/pdf.min.mjs` and `vendor/pdf.worker.min.mjs` had been reformatted locally (24,828 lines instead of 20) and no longer matched `SHA384SUMS.txt`. They were replaced with the official `pdfjs-dist@4.2.67` build files. All five files under `vendor/` now match their recorded SHA-384 sums, and each sum was checked against the package published on npm (pdfjs-dist 4.2.67, pdf-lib 1.17.1, pako 2.1.0, jspdf 2.5.1).
- **jsPDF 2.5.1** has published denial-of-service advisories on untrusted image input. In this page jsPDF only receives JPEGs that the page itself encodes from a canvas (fallback path), never data taken from the uploaded file, so those paths are not reachable with attacker-controlled bytes.
- **Workers.** Image work runs in `compresseur-worker.js`, loaded from the same origin (`worker-src 'self' blob:`). Workers have no network access (`connect-src 'none'`).
- **Input limit** is 1024 MB, as requested by the owner; memory use is bounded by running at most 4 workers (2 on phones or devices reporting ≤ 4 GB).
- **HTTP headers.** `_headers` provides CSP with `frame-ancestors 'none'`, HSTS, `X-Content-Type-Options`, `X-Frame-Options` and COOP for hosts that support it (Cloudflare Pages, Netlify). GitHub Pages ignores it; there, only the `<meta>` CSP applies and the page can be framed.
- **WhatsApp.** The page only opens `web.whatsapp.com` / `wa.me` in a new tab (`noopener,noreferrer`) or uses the system share sheet on phones; no document data is sent to WhatsApp by the page itself.
