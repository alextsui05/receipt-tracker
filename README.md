# receipt-tracker

Save photos of paper receipts, read them with OCR, and find them again by date or keyword. The spec is the "Receipt tracker spec" doc.

Stack: TanStack Start on Cloudflare Workers, D1 with Drizzle, R2 for photos, a Cloudflare Queue for OCR through [paddleocr-app](https://github.com/alextsui05/paddleocr-app), and Better Auth (email link, plus Google when configured).

## What's here

- `cloudflare.config.ts`: the Worker, its bindings and the OCR queue consumer. Production and Previews get different D1 databases and bucket prefixes (`ctx.isPreview`).
- `src/server.ts`: the Worker entrypoint. TanStack Start serves requests; `queue()` reads receipts one at a time.
- `src/db/schema.ts`: `receipts` and `ocr_results`, plus Better Auth's tables in `auth-schema.ts`. `migrations/0001_receipts_fts.sql` adds the `receipts_fts` trigram search table and the date index, which drizzle-kit can't write.
- `src/server/receipts.server.ts`: storing uploads in R2 and listing receipts. `src/server/ocr.server.ts`: one OCR attempt and what to do with each paddleocr-app answer (save, retry, or fail with a plain reason). `src/server/ocr-dispatch.server.ts`: sends to the queue in production, and in Previews, which have no queue consumer, reads the receipt before the upload or Try again answers.
- Routes: `/sign-in`, `/` (receipt list and Add receipt), `POST /api/receipts` (multipart `photo`, optional `thumb`), `GET /api/receipts/:id/photo` (`?size=thumb`), `/api/auth/*`.

Not built yet, from the spec: the crop and straighten screen, the receipt view with the text overlay, date and merchant guesses, search, and editing.

## Deploys

GitHub Actions does all of it, so nothing has to run on your own computer.

- **Every pull request** is checked (Biome, types, tests, build) and gets a Preview at `https://pr-<number>-receipt-tracker.alextsui05.workers.dev`, linked in a comment on the pull request. Previews use the `receipt-tracker-preview` database and the `preview/` prefix in the bucket, so they never touch real receipts. A Preview is deleted when its pull request closes. Google sign-in only works on the production address; use the email link on Previews.
- **Every push to main** applies new migrations to the `receipt-tracker` database and deploys to `https://receipt-tracker.alextsui05.workers.dev`.

### Repo secrets

Set these in Settings > Secrets and variables > Actions. The workflows pass the Worker's secrets on every deploy, so set them here rather than on the Worker.

| Secret | Needed for |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Every deploy. An account token with Workers Scripts, D1, Queues and Workers R2 Storage Edit on the whole account. |
| `CLOUDFLARE_ACCOUNT_ID` | Every deploy. |
| `BETTER_AUTH_SECRET` | Every deploy. Any long random string. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional. Google sign-in turns on when both are set. Redirect URI: `https://receipt-tracker.alextsui05.workers.dev/api/auth/callback/google`. |
| `OCR_API_KEY` | OCR. This app's own key in paddleocr-app's `OCR_API_KEYS`. Also set `OCR_API_URL` in `cloudflare.config.ts`. |

Sign-in emails come from `EMAIL_FROM` in `cloudflare.config.ts`, which must be on a domain onboarded in Cloudflare Email Service.

After changing the Cloudflare token, run **Cloudflare token check** from the Actions tab to see what it can reach.

## Local development

```bash
pnpm install
cp .dev.vars.example .dev.vars   # fill in BETTER_AUTH_SECRET (openssl rand -base64 32)
pnpm db:migrate:local            # creates the local D1 tables
pnpm dev                         # http://localhost:3000
```

The email sign-in link is printed in the dev server output. Uploads go to a local R2 simulation, and the local queue consumer runs too; without `OCR_API_KEY` in `.dev.vars`, paddleocr-app refuses the request and receipts show "OCR is not set up yet".

Other scripts: `pnpm test` (Vitest in the Workers runtime against local D1 and R2), `pnpm typecheck`, `pnpm check` (Biome), `pnpm build`.

## Changing the schema

1. Edit `src/db/schema.ts`.
2. `pnpm db:generate` writes a new migration in `migrations/`. For SQL that drizzle-kit can't express, use `pnpm exec drizzle-kit generate --custom --name <name>`.
3. `pnpm db:migrate:local`. The Preview and production databases get the migration from GitHub Actions.
