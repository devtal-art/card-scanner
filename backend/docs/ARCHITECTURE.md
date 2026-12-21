# Architecture

```
Browser (React PWA) ──> Backend (Express) ──> MongoDB          contacts, scans, jobs, logs
  IndexedDB: photos        ├────────────────> photos: a folder, or MongoDB when online
  waiting to upload        └──> OCR service (Python, private)
```

| Folder | Contents |
| --- | --- |
| `frontend/src` | Pages, camera, review form, offline queue |
| `backend/src/routes` | API under `/api/v1/cardcapture` |
| `backend/src/services` | Scans, contacts, duplicates, validation, activity log |
| `backend/src/queue` | Job queue stored in MongoDB |
| `backend/src/storage` | Card photos, in a folder or in MongoDB (`PHOTO_STORAGE`) |
| `backend/src/db/models.ts` | All MongoDB schemas and indexes |
| `backend/python-ocr` | Photo correction, text reading, field extraction |
| `backend/Dockerfile` | Backend and OCR in one container on Render |
| `frontend/vercel.json` | Frontend on Vercel, which passes `/api` on to Render |

## Decisions worth knowing

- **Jobs are stored in MongoDB, not Redis.** They survive restarts and need nothing extra to run. To move to BullMQ, implement `JobQueue` in `backend/src/queue/index.ts`.
- **A repeated request never saves twice.** Each capture has an ID made on the device, and approval changes the scan's status in one step.
- **Two confidences, never mixed.** OCR confidence comes from the text reader. Field match (strong, moderate, weak) says which rule chose the field. Neither is invented or combined into one score.
- **PaddleOCR's models run directly with ONNX Runtime.** The `paddleocr` package needs over 1 GB of memory for the same result. `processors/card_reader.py` does the same steps in about 330 MB at most, which fits free hosting.
- **Few trips to the database.** Online, each trip takes about 65 ms, so the session and user are read together, names are remembered for a minute, and lists carry tiny pictures instead of fetching whole photos.
- **Lists are shown again at once.** The browser keeps the last answer in memory while it asks for a new one. Any change or signing out empties it. Things being edited are always loaded fresh.
- **One card is read at a time.** This also keeps memory low. Others wait in the queue.
- **Photos are reduced to 2400 pixels in the browser.** Text reading uses 1600.
- **A misread logo may be spelled from the web address.** This only happens when the two nearly match, and the value is marked for checking.
- **Image links are signed and expire.** Card photos have no public address.
- **Deleting removes photos first, then records.** If a photo cannot be removed, the record stays so it can be tried again. Log entries that quote the contact's details go too; one entry without details remains.

## Scan statuses

Draft → Processing → Review required → (Duplicate review) → Approved → Saved. Failed means the card could not be read. The user can retry, replace the photo or type the details.
