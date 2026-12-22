# CardCapture

Scan business cards, check the details, and save them to shared contacts. Export any of them to CSV for Excel or Google Sheets.

Photo (front, optional back) → Read while you scan → Check → Duplicates: keep, remove or update → MongoDB → CSV export

Text is read by PaddleOCR's models inside CardCapture itself. No paid or cloud AI service is used.

| Folder | What it is | Runs on |
| --- | --- | --- |
| `frontend` | The app people see | Vercel |
| `backend` | API, database access and card reading | Render |

## Put it online

Do these in order. All three have free plans.

### 1. Database: MongoDB Atlas

1. Create a **Free (M0)** cluster and a database user with a long password of letters and numbers.
2. Under Network Access, choose Add IP Address, then **Allow access from anywhere**. The password then protects the database on its own, so make it long. To be stricter, allow only the addresses shown in Render under Connect, Outbound.
3. Choose Connect, Drivers and copy the connection string. Fill in the password and add `cardcapture` before the `?`: `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/cardcapture?retryWrites=true`

### 2. Backend: Render

Choose New, **Web Service**, then this repository, and set:

| Field | Value |
| --- | --- |
| Root Directory | `backend` |
| Language | Docker |
| Region | The one nearest your users. It cannot be changed later |
| Instance Type | Free |

Add these environment variables, then deploy:

| Name | Value |
| --- | --- |
| `MONGODB_URI` | The connection string from step 1 |
| `APP_SECRET` | Press Generate, or type at least 32 random characters |
| `ADMIN_EMAIL` | Your email address |
| `ADMIN_PASSWORD` | The password you want, at least 10 characters |

When it is live, open its address followed by `/api/v1/cardcapture/health`. It should show `{"ok":true}`.

### 3. Frontend: Vercel

1. Open `frontend/vercel.json` and replace `https://backend-address-not-set.invalid` with the Render address. Keep `/api/:path*` after it. Save it and push it to GitHub.
2. In Vercel choose Add New, Project, then this repository. Set **Root Directory** to `frontend` and deploy.
3. Open the Vercel address and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Change the password in Settings, then delete `ADMIN_PASSWORD` in Render.

Later pushes to GitHub update both by themselves.

### Limits of the free plans

- **Render sleeps** after 15 minutes without visitors. The next visit takes a minute or more. Reading a card is also slower than on your own computer.
- **Memory is tight.** If Render says the service ran out of memory, it needs a larger plan.
- **Atlas holds 512 MB**, roughly 500 to 800 card photos. Export contacts regularly as a backup.
- **Vercel's free plan is for personal, non-commercial use.** See [Vercel's terms](https://vercel.com/docs/limits/fair-use-guidelines).

## Run it on your own computer

You need Node.js 22 or later, Python 3.11 or later, and MongoDB. In the `backend` folder:

1. `npm run setup` installs everything, builds both folders and creates `backend/.env`.
2. Fill in `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `backend/.env`.
3. `npm start`, then open http://localhost:4000.

After changing code, run `npm run build` in that folder. To see frontend changes at once, also run `npm run dev` in `frontend` and open http://localhost:5173. Made-up cards to try are in `backend/test-data/cards`. Do not point your own copy at the online database while the online one is running.

## Export and delete

- **Export:** on All Contacts, tick the contacts you need and choose Export selected. Export all downloads everything that matches the current search and filters.
- **Archive** hides a contact and can be undone.
- **Delete** cannot be undone. It removes the contact, its scans, its log entries and its photos. Backups you made yourself are not touched.

## Use it on a phone

Use the Vercel address. To try your own copy instead, set `HOST=0.0.0.0` in `backend/.env`, run `npm start` and open `http://<this computer's address>:4000`. Your firewall may ask for permission.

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

## Tests

| Command | What it covers |
| --- | --- |
| `npm run typecheck` | TypeScript |
| `npm test` | Extraction and image rules, then the API (needs MongoDB) |
| `npm run test:e2e` | The built app in Chrome with real card reading. Build both folders first |

Run them in `backend`. They use their own databases, which they delete afterwards. See the [test report](backend/docs/TESTING.md) and the [design notes](backend/docs/ARCHITECTURE.md).
