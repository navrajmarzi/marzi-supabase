# Marzi Supabase Edge Functions

21 edge functions for event registration, payments (Razorpay), Zoho CRM sync, notifications, and travel inquiries.

## Prerequisites

- [Bun](https://bun.sh) runtime
- Supabase CLI (`npx supabase`)

## Setup

```bash
cd cmd
cp .env.example .env
# Add your SUPABASE_ACCESS_TOKEN to .env
bun install
```

## Deploy

Run from the `cmd/` folder:

```bash
cd cmd

bun run deploy                              # interactive menu
bun run deploy event-registration-check     # deploy one
bun run deploy create-lead razorpay-webhook # deploy multiple
bun run deploy:all                          # deploy all
bun run list                                # list all functions
```

Bun auto-loads `cmd/.env` — no manual exports needed.

## No-JWT Functions

These deploy with `--no-verify-jwt`:

`leads` · `md-submit` · `razorpay-webhook` · `send-registration-email` · `send-travel-inquiry-email` · `travel-register` · `verify-payment-v2`

## Project Structure

```
├── cmd/
│   ├── .env              # Your secrets (git-ignored)
│   ├── .env.example      # Template
│   ├── deploy.ts         # Bun deploy script
│   └── package.json
└── supabase/functions/
    ├── _shared/              # Shared utilities (zoho.ts)
    ├── create-lead/
    ├── create-payment-order/
    ├── event-registration-check/
    ├── event-registrations-to-gsheet/
    ├── events-registrations/
    ├── join-the-team/
    ├── lead-exists-by-field/
    ├── leads/
    ├── manage-events/
    ├── md-submit/
    ├── razorpay-webhook/
    ├── send-registration-email/
    ├── send-sms-msg91/
    ├── send-travel-inquiry-email/
    ├── travel-register/
    ├── update-lead-by-phone/
    ├── upsert-free-event-participant/
    ├── validate-coupon/
    ├── verify-payment/
    ├── verify-payment-v2/
    └── zoho-sync-registration/
```
