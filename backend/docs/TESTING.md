# Testing report

22 December 2026, on Windows 11 with Node 24, MongoDB 8.3 and Chrome, without a graphics card. All cards are synthetic.

| Suite | Result |
| --- | --- |
| OCR service: rules, image checks and reading the test cards | 75 passed |
| Backend API with a real MongoDB, once with photos in a folder and once in the database | 120 passed (60 each) |
| Browser: built app, real OCR, simulated camera | 25 passed |

## The requested tests

"Browser" means the full app in Chrome with real OCR. "API" means the backend with a stand-in OCR service.

| # | Test | Result | Where |
| --- | --- | --- | --- |
| 1 | Front-only capture | Pass | Browser |
| 2 | Front and optional back, front read while the back is taken | Pass | Browser, simulated camera |
| 3 | Independent front and back retake | Pass | Browser |
| 4 | Image upload | Pass | Browser, API |
| 5 | OCR extraction | Pass | Browser, and every test card |
| 6 | Multiple phone numbers | Pass | Browser |
| 7 | Multiple email addresses | Pass | Browser |
| 8 | Missing information | Pass | Browser |
| 9 | Correcting a wrong value | Pass | Browser |
| 10 | Mandatory approval | Pass | Browser, API |
| 11 | Duplicate detection | Pass | Browser, API |
| 12 | Update existing contact | Pass | Browser, API |
| 13 | Save as new contact | Pass | Browser, API |
| 14 | Shared team access | Pass | Browser, API |
| 15–18 | Google Sheets sync | Removed on request | Replaced by CSV export of selected contacts |
| 19 | Offline capture | Pass | Browser: reconnecting, and closing then reopening |
| 20 | Mobile layout | Pass | Browser at 390 × 844 |
| + | Export selected contacts | Pass | Browser, API |
| + | Permanent delete, including photos | Pass | Browser, API |

## Text reading

| | Before (`paddleocr`, medium) | Now (direct, small) |
| --- | --- | --- |
| Fields right on clean cards | 73 of 73 | 73 of 73 |
| Fields right on degraded photos | 69 of 73 | 71 of 73 |
| Most memory used | 1,197 MB | 332 MB |

The extraction rules were tuned on these same cards, so **expect lower accuracy on real ones**. Photos of two real cards gave the same details with both. Curved cards, handwriting and non-Latin scripts are the likely weak spots.

## Memory in the hosted setup

Reading 6 double-sided cards sent at once: OCR service 332 MB at most, backend 157 MB at most, about 300 MB together when idle. Render's free plan allows 512 MB. It was measured on Windows, so Linux may differ a little.

## Testing the camera from another device on the same Wi-Fi

Browsers open the camera only on https pages or on localhost. To test from a phone or another computer, make a certificate once,
set `HTTPS_PORT=4443` in `.env`, and start with `HOST=0.0.0.0 npm start`. Replace 192.168.1.20 with this computer's own address on the Wi-Fi:

```
mkdir -p storage/local-https
openssl req -x509 -newkey rsa:2048 -nodes -days 825 -keyout storage/local-https/key.pem -out storage/local-https/cert.pem \
  -subj "/CN=CardCapture local test" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:192.168.1.20"
```

Then open https://192.168.1.20:4443. The browser warns once that the certificate is not trusted: choose to continue.
The certificate stays in `storage/`, which Git ignores. The hosted app needs none of this.

## Not tested

- **Real phones.** Camera and layout were tested in desktop Chrome only. iPhone Safari needs a check by hand.
- **A wide range of real cards.** Only the few described above.
- **The container on Render.** Docker is not installed on the test computer. The same steps were run by hand on Windows, with a stand-in for Vercel.
- **Heavy use by many people at once.**
