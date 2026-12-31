# Email Marketing: setup and operation

PostGuru sends email campaigns to a CSV list or to saved contacts, personalised per recipient. This guide is for the person deploying and operating PostGuru.

## 1. What you need

| Item | Where | Required |
|---|---|---|
| An SMTP provider (Resend, SendGrid, Postmark, Mailgun, Amazon SES…) | API env: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Yes, to send |
| A sending domain with SPF, DKIM and DMARC records | your DNS, as your provider instructs | Yes, for inbox placement |
| Sender address on that domain | `MARKETING_EMAIL_FROM`, e.g. `"Acme <news@mail.acme.com>"` (falls back to `EMAIL_FROM`) | Yes |
| Postal address for the footer | `COMPANY_ADDRESS` | Yes (CAN-SPAM, GDPR/PECR practice) |
| Webhook secret for delivery and bounce events | `EMAIL_WEBHOOK_SECRET` (16+ random characters) | Recommended |
| Limits | `EMAIL_DAILY_LIMIT` (default 1000 per UTC day), `EMAIL_RATE_PER_MINUTE` (default 120) | Optional |
| A scheduler | Vercel Cron or the GitHub Actions `scheduler.yml` calling `POST /api/cron/email` every 5 minutes, or `ENABLE_INTERNAL_SCHEDULER=true` on a long-running server | Yes, for scheduled sends and large lists |

Without `SMTP_HOST`, the Email Marketing section still works for importing, building and previewing. Sending and test emails are refused with a clear message; nothing is ever marked as sent.

## 2. Delivery and bounce tracking

Point your provider's event webhook at:

```
https://<your-web-domain>/api/email/webhook?token=<EMAIL_WEBHOOK_SECRET>
```

Supported payloads: SendGrid Event Webhook, Postmark (Delivery, Bounce, SpamComplaint), Resend (`email.delivered`, `email.bounced`, `email.complained`) and a generic `[{ "messageId", "event": "delivered|bounced|complained", "email" }]`.

Without a webhook, a recipient's status stops at **Sent** (the SMTP server accepted the message). Immediate SMTP rejections (550–553) are still recorded as **Bounced**.

## 3. How sending works

1. **Import.** The CSV is parsed (RFC 4180; comma, semicolon or tab), validated and de-duplicated by email, case-insensitively. A `consent` column of `no` skips the row. The importer must confirm the list is opt-in.
2. **Compose.** `{{name}}`, `{{first_name}}`, `{{email}}` and any CSV column (as snake_case) are available; `{{name | there}}` sets a fallback. With **Use each row's own subject and message**, the CSV's `subject` and `message` columns override the campaign text per row.
3. **Send now or schedule.** Recipients are claimed in batches with row locks (`FOR UPDATE SKIP LOCKED`), so parallel workers never email anyone twice. The daily limit and per-minute rate are enforced. Temporary failures retry up to 3 times with backoff; permanent ones are marked Failed or Bounced.
4. **Compliance.** Every email carries an unsubscribe link and the RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` headers (one-click). Unsubscribes, bounces and complaints go to the suppression list and are never emailed again. Unsubscribe tokens are encrypted and tamper-proof and don't expose the address.
5. **Manage.** Cancel stops a scheduled or sending campaign. Retry re-queues failed and cancelled recipients but never suppressed ones. Each campaign shows per-recipient status and an activity log.

## 4. Sample CSV

Download it from **Email Marketing → Sample CSV** (`GET /api/email/sample.csv`). Columns: `email` (required), `name`, `subject`, `message`, `consent`, plus any extra columns you want as variables.

## 5. Verifying a deployment

1. Settings → the Email Marketing banner says **Sending enabled** and shows your sender.
2. Create a campaign with your own address in the CSV, then use **Send test** and check the message headers in your mail client.
3. Send it, then check the recipient shows **Sent** (and **Delivered** once the webhook is connected).
4. Click the unsubscribe link: the address appears in **Suppression list**.
