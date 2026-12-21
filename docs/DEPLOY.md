# Put CardCapture online for free

```
Browser ──> Vercel (frontend) ──/api──> Render (backend + private OCR) ──> MongoDB Atlas (contacts and photos)
```

People only ever open the Vercel address. Both hosts read the same Git repository, and each push to its main branch updates them.

## Limits of the free plans

- **Render sleeps** after 15 minutes without visitors. The next visit then takes a minute or more to open.
- **Reading a card is slower** than on your own computer, because the free server has a small share of a processor.
- **Atlas holds 512 MB** on its free size, which is roughly 500 to 800 card photos. Delete cards you no longer need, and export contacts regularly as a backup.
- **Vercel's free Hobby plan is for personal, non-commercial use.** For company use, check [Vercel's terms](https://vercel.com/docs/limits/fair-use-guidelines) first.

## 1. Database: MongoDB Atlas

1. Create a **free (M0)** cluster near your Render region.
2. Create a database user with a long password.
3. Under Network Access, allow the addresses shown in Render under Connect, Outbound (after step 2).
4. Copy the connection string and add the database name before the `?`: `mongodb+srv://user:password@cluster.example.mongodb.net/cardcapture?retryWrites=true`

## 2. Backend: Render

1. If the server should not be in Singapore, change `region` in `render.yaml` first. It cannot be changed later.
2. Choose New, Blueprint, then this repository. Check that the plan shown is **Free**.
3. Paste the connection string when Render asks for `MONGODB_URI`. The other secrets are created for you.
4. The first start fails until Atlas allows Render's addresses (step 1.3). Add them, then choose Manual Deploy.
5. Copy the service's address, such as `https://cardcapture-api.onrender.com`.

## 3. Frontend: Vercel

1. Choose Add New, Project, then the same repository.
2. Set **Root Directory** to `frontend`.
3. Add the environment variable `BACKEND_URL` with the Render address.
4. Deploy. If `BACKEND_URL` is missing, the build stops and says so. After changing it, redeploy.

## 4. First admin

The online database starts empty. Add your own address to the Atlas Network Access list, then run this on your computer:

```powershell
$env:MONGODB_URI = 'the Atlas connection string'
npm run create-user -- --role admin --email you@example.com --name "Your Name"
Remove-Item Env:MONGODB_URI
```

The password is shown once.

## Check after the first deploy

- Sign in at the Vercel address, scan a card from `test-data/cards`, approve it and export it.
- Redeploy the backend and check that the card's photo still opens.
- In Render, look at the memory graph while scanning. If the service restarts because it ran out of memory, it needs a larger plan.
- `TRUST_PROXY=3` in `render.yaml` assumes three proxies: Vercel, Cloudflare and Render. It decides whose address the sign-in limit counts. To check it, enter a wrong password ten times on one device, then sign in from another network. If the second device is blocked too, the number is too low.

## Good to know

- Secrets live only in Render, never in Git. `.env` is ignored.
- Do not point your local copy at the online database while the online backend is running. Both would try to read the same cards.
