# CardCapture

Scan business cards, check the details, and save them to shared contacts. Export any of them to CSV for Excel or Google Sheets.

Scan → Extract → Review → Check for duplicates → Approve → MongoDB → CSV export

Text is read by PaddleOCR's models inside CardCapture itself. No paid or cloud AI service is used.

## Set up on a new computer

You need Node.js 22 or later, Python 3.11 or later, and MongoDB.

1. **Install everything:** `npm run setup`. It also creates `.env` with new random secrets.
2. **First admin:** `npm run create-user -- --role admin --email you@example.com --name "Your Name"`. The password is shown once.
3. **Start:** `npm start`, then open http://localhost:4000. After changing the code, run `npm run build` first.

To work on the code, use `npm run dev` and open http://localhost:5173 instead. Made-up cards to try are in `test-data/cards`. Each setting is explained in [.env.example](.env.example).

## Export and delete

- **Export:** on All Contacts, tick the contacts you need and choose Export selected. Export all downloads everything that matches the current search and filters.
- **Archive** hides a contact and can be undone.
- **Delete** cannot be undone. It removes the contact, its scans, its log entries and its photos. Backups you made yourself are not touched.

## Use it on a phone

Set `HOST=0.0.0.0` in `.env`, run `npm run build` and `npm start`, and open `http://<this computer's address>:4000`. Your firewall may ask for permission.

Over plain HTTP, Use camera opens the phone's own camera app. The live viewfinder, offline use and installing as an app need HTTPS, which the online version has.

Photos taken offline stay on the phone until CardCapture is open and online again.

## Roles

| | Admin | Team member |
| --- | --- | --- |
| Scan, review, approve, resolve duplicates | Yes | Yes |
| See, search, edit and export shared contacts | Yes | Yes |
| Scan history | Everyone's | Their own |
| Delete a scan | Any | Their own, before it is saved as a contact |
| Add contacts by hand, archive, restore and delete | Yes | No |
| Users, categories, activity log | Yes | No |

## Put it online

The frontend runs on Vercel and the backend on Render, both on free plans. See [docs/DEPLOY.md](docs/DEPLOY.md).

## Tests

| Command | What it covers |
| --- | --- |
| `npm run typecheck` | TypeScript in both parts |
| `npm test` | Extraction and image rules, then the API (needs MongoDB) |
| `npm run test:e2e` | The built app in Chrome with real OCR. Run `npm run build` first |

Tests use their own databases, which they delete afterwards. Results are in [docs/TESTING.md](docs/TESTING.md), and the design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
