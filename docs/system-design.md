# Rukko system design

Rukko lets a customer pause a recurring payment between two dates. It never holds or moves money: the payment gateway owns the mandate and the charges, and Rukko decides **when** to ask the gateway to pause and resume.

Part 1 describes what is built. Part 2 is the design for production scale and is **not built**.

## Requirements

**Functional**

- A business adds customers and sets pause rules (longest pause, pauses per year).
- A customer books, cancels or ends a pause, by private link, email code or phone OTP.
- The system pauses and resumes the subscription on the right days, or gives the business a task to do it by hand.
- The business sees pauses, fees skipped and anything that needs attention.

**Non-functional, in priority order**

1. **Never cause a wrong charge or a cancelled mandate.** When unsure, do nothing and tell a person.
2. Every step is safe to repeat.
3. One business can never see another's data.
4. Timing is in days (IST), so latency of minutes is fine.

## Part 1: what is built

### Components

```mermaid
flowchart LR
  C[Customer] -->|link or OTP| A
  B[Business owner] -->|password| A
  subgraph Rukko
    A[Web app<br/>Node, server-rendered] --> D[(Postgres or SQLite)]
    S[Scheduler: tick] --> D
  end
  S -->|fetch, pause, resume| R[Razorpay Subscriptions<br/>test mode]
  R -->|signed webhooks| A
  A -->|codes| M[Resend / MSG91]
```

It is one deployable app, not microservices. The load of a few thousand customers does not justify more.

| Part | File | Job |
|---|---|---|
| Date engine | `src/engine.js` | Pure functions: which debits a pause can still skip |
| Web | `server/app.js`, `server/views.js` | Routes and pages |
| Rules and scheduler | `server/pauses.js` | Book a pause, move it forward |
| Storage | `server/db.js` | One interface over SQLite and Postgres |
| Gateway | `server/razorpay.js` | The only code that calls Razorpay |
| Sign-in | `server/signin.js`, `server/send.js` | One-time codes and rate limits |

The scheduler runs every 15 minutes on a server, and once a day on Vercel. It also runs right after a booking or an early return.

### Data model

```mermaid
erDiagram
  businesses ||--o{ members : has
  businesses ||--o{ sessions : has
  members ||--o{ pauses : books
  businesses { int id  text email  text password_hash  int max_days  int max_per_year  text rzp_secret_encrypted }
  members { int id  int business_id  int amount  int day  text rail  text subscription_id  text token  text email  text phone }
  pauses { int id  int member_id  date from_date  date to_date  date pause_on  int saved  text state  text note }
```

A `payments` table records money collected elsewhere: one valid row per member per month, voided and never deleted. Database triggers copy every state change into `events`, which feeds the activity list. Two more tables stand alone: `codes` (hashed one-time codes) and `hits` (rate limiting). A unique index allows only one open pause per customer. Amounts are whole rupees.

### Pause state machine

```mermaid
stateDiagram-v2
  [*] --> scheduled
  scheduled --> cancelled: customer cancels
  scheduled --> paused: gateway pause succeeds
  scheduled --> manual_pause: no gateway
  scheduled --> failed: dates passed, or paused elsewhere
  manual_pause --> paused_by_hand: owner confirms
  manual_pause --> failed: dates passed
  paused --> done: resumed
  paused --> manual_resume: gateway disconnected
  paused --> failed: customer paused it in their UPI app
  paused_by_hand --> manual_resume: dates over
  manual_resume --> done: owner confirms
```

A `subscription.cancelled` webhook moves any open pause to `failed`.

### Booking to resume

```mermaid
sequenceDiagram
  participant C as Customer
  participant A as Rukko
  participant R as Razorpay
  C->>A: pause from X to Y
  A->>A: check rules, plan skippable debits
  A-->>C: booked, amount you keep
  Note over A: on pause_on, after the last debit still owed
  A->>R: fetch subscription
  alt status is active
    A->>R: pause
  else anything else
    A->>A: keep waiting, show why
  end
  Note over A: after Y
  A->>R: fetch, then resume
```

Razorpay can only pause "now", so Rukko stores the dates and makes each call on the day.

### Security

- Passwords hashed with scrypt; session and code values stored only as hashes.
- Gateway secrets encrypted with AES-256-GCM using a key from `APP_SECRET`.
- Every owner query is scoped by business ID.
- Form posts need a matching `Origin`; webhooks need a valid HMAC signature.
- Codes expire in 10 minutes, work once and allow five guesses. Sending is rate limited.
- Optional two-step sign-in (TOTP); a used code cannot be replayed.
- Live Razorpay keys are rejected.

### Failure handling

| Failure | What happens |
|---|---|
| Two scheduler runs overlap | Each claims a pause for two minutes before working on it; the other skips it, and a cancel does nothing while the claim is held |
| A run crashes while holding a claim | The claim lapses and a later run takes over |
| Gateway call fails or times out | State is unchanged, a note is saved, the next run retries |
| Call succeeded but saving failed | The next run fetches the real status first |
| Scheduler missed the whole window | Marked `failed` so a person checks the charges |
| Webhook delivered twice | The second update matches no rows |

## Part 2: production design (not built)

### Gaps in the current build

| Gap | Risk | Fix |
|---|---|---|
| One loop calls the gateway one pause at a time | A large batch can outrun the function time limit | Queue one job per pause; several workers |
| Daily run on Vercel | A failed call waits a day to retry | Run hourly, with backoff and an alert |
| History records states only | Weak evidence in a dispute | Also record who acted and the gateway reply, and keep it when a customer is deleted |
| No monitoring or restore drill | Silent failure, data loss | Alerts on `failed` and on a missed run; tested backups |

### Target shape

```mermaid
flowchart LR
  U[Browsers] --> W[Web app, stateless, 2+ instances]
  W --> P[(Postgres primary<br/>+ point-in-time recovery)]
  T[Timer] --> E[Enqueue due pauses] --> Q[[Job queue]]
  Q --> K[Workers] --> G[Gateway adapter] --> R[Razorpay]
  R --> H[Webhook intake<br/>verify, store, dedupe] --> Q
  K --> P
  K --> N[Notifications]
  K --> O[Metrics and alerts]
```

The queue can start as a Postgres table. Add a separate broker only when the database becomes the limit.

### Capacity estimate

Assume 1,000 businesses with 500 customers each, 5% of whom pause in a month.

- 500,000 customers, 25,000 pauses a month, so about 830 a day.
- Each pause needs about four gateway calls: roughly 3,300 a day.
- Even if every call of a day lands within one hour, that is about 1 request a second.

One Postgres and two small workers are enough. Correctness is the hard part, not scale. Check Razorpay's rate limits before relying on this.

## Key trade-offs

| Choice | Why | Cost |
|---|---|---|
| One app, not services | One person can run and understand it | Parts scale together |
| Never hold money | Far smaller risk and compliance surface | Depends on gateway features |
| Check status before every call | Safe to retry | One extra request |
| Fall back to manual tasks | Works without gateway access | A person must act on time |
| Customers use links or codes, no passwords | Less friction | A shared link lets someone else pause the plan |
