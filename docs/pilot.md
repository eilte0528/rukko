# Before a real business uses this

## Razorpay test run

1. Create your Razorpay account and ask support to enable **Subscriptions** and **pause/resume**, plus the payment methods you need.
2. Create a test plan and subscription and get it to `active`.
3. In the Rukko dashboard, connect your **test** keys and add a member with that subscription ID.
4. Book a pause starting today and confirm in Razorpay that it shows `paused`. Confirm it resumes after the end date.
5. Check what happens to invoices and the next charge date. Razorpay's pages we read do not say.

Rukko has only been tested against a stand-in for Razorpay, never the real API.

## Deploy

Needs a host with a persistent disk (the database is a SQLite file), so not serverless.

```bash
docker build -t rukko .
```

```bash
docker run -p 3000:3000 -v rukko-data:/data --env-file .env rukko
```

Put it behind HTTPS, set `APP_URL` to that exact address, keep `APP_SECRET` safe and back up `/data`.

## Still missing before charging money

- [ ] Forgotten-password reset and email verification
- [ ] Sending links and confirmations automatically (today the owner sends each link)
- [ ] Alerts to you when a pause fails
- [ ] Webhooks for pauses made in UPI apps, and a test of webhooks against real Razorpay
- [ ] Live keys (blocked in code until the test run above passes)
- [ ] Your own billing for businesses

## Get advice on

- Privacy policy, terms and duties under India's DPDP Act
- Whether your role stays software only (money never passes through you)
- Company registration, and whether the name Rukko is free to use
