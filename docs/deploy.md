# Put Rukko online and on your phone

The Docker setup has not been built or run yet; watch the first deploy log.

## Vercel + Neon

1. Sign in and link the folder: `npx vercel login`, then `npx vercel link`.
2. In the Vercel dashboard open the project, then Storage, and add a **Neon** Postgres database (Singapore). It sets `DATABASE_URL`.
3. Under Settings, Environment Variables, add for Production:
   - `APP_SECRET`: output of `openssl rand -hex 32`. Keep a copy; changing it loses saved Razorpay keys.
   - `SIGNUP_CODE`: the invite code you give a business.
   - `CRON_SECRET`: another `openssl rand -hex 32`.
   - Email codes: `RESEND_API_KEY`, `EMAIL_FROM` (a domain you verified in Resend).
   - SMS codes: `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` (DLT-approved template using `##otp##`).
   - `APP_URL`: only if you use your own domain.
4. Publish: `npx vercel --prod`.

Owner password reset uses the same email keys. Without them, run `DATABASE_URL=… APP_URL=https://your-site node server/reset-password.js owner@example.com`.

A daily job at 6:00 IST applies and ends pauses. Customers sign in at `/me`; the link appears on the sign-in page once email or SMS keys are set.
Vercel's Hobby plan is for non-commercial use; a paying business needs Pro.

## 1. Push to a private GitHub repository

```bash
gh auth login -h github.com
```

```bash
git init -b main
```

```bash
git add . && git commit -m "Rukko first version"
```

```bash
gh repo create rukko --private --source . --push
```

## 2. Deploy on Render

1. Sign in at <https://render.com> with GitHub.
2. **New → Blueprint**, then pick the `rukko` repository. Render reads `render.yaml`.
3. Check the price shown: the persistent disk needs a paid instance. Confirm only if you accept it.
4. When it is live, open **Environment** and copy `SIGNUP_CODE`. You need it to create your account.

Never change or lose `APP_SECRET`: saved Razorpay keys cannot be read without it.

If you use a custom domain, set `APP_URL` to it exactly, with `https://`.

## 3. Install on your phone

Open your Render address on the phone.

- **Android (Chrome):** menu → **Install app** or **Add to Home screen**.
- **iPhone (Safari):** **Share → Add to Home Screen**.

Members do not install anything. They open their pause link.

## Afterwards

- Hosted data is separate from the desktop app's data.
- Back up the disk.
- Read the [pilot checklist](pilot.md) before adding real people: Razorpay is still test mode only.
