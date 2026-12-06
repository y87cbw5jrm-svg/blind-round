# Blind Round

Anonymous forecasting meetings. Everyone writes a question, a vote or an estimate in private, and nothing is
shown until the host opens that round for everyone at once. Then answers appear without names. Talking comes
after the numbers are sealed, so nobody anchors the room. Outcomes are scored later, which builds a team record
of whether the discussion helped.

The meeting has eight steps: **Ask → Sort → Pick → Estimate → Reveal → Talk → Re-estimate → Score**.
A built-in demo with a simulated team runs without signing in.

## How sign-in works

- **Passkeys** are the normal way in: Face ID, Touch ID, Windows Hello, a device PIN or a security key.
  There are no passwords.
- A person's **first sign-in** uses a 6-digit code sent by email, which also creates the account. Then the app
  offers to create a passkey on that device. A device without a passkey can always use an emailed code.
- People can rename and remove their passkeys under **Your account**.

Sign-in is [Supabase Auth](https://supabase.com/docs/guides/auth). Passkeys there are new (beta), and this
app uses `signInWithPasskey()`, `registerPasskey()` and `auth.passkey.*` from `@supabase/supabase-js`.

## Privacy model

| What | Who can read it |
| --- | --- |
| What you write before a round opens (`private_answers`) | Only you |
| Who joined, and who has sealed each round (`participants`) | Everyone in the meeting |
| Opened answers (`answers`) | Everyone in the meeting. These rows have **no author column and no timestamp**, and are sorted by a random id |
| Meeting state: step, open rounds, merges, timer (`meetings`) | Everyone in the meeting. Only the host can change it |
| Team record of scored forecasts (`results`) | The host, and anyone who has joined one of the host's meetings |
| Names (`profiles`) | People who share a meeting with you |

The database enforces all of this with row-level security (`supabase/migrations`). The app is not trusted:
a round accepts answers only while the host has it open, and nobody can edit or delete an opened answer.
Ending a meeting deletes every answer in it, shared and private, and keeps the score.

Limits, also shown in the app:

- Anyone in the meeting can see *when* an answer arrives. An answer copied in late (its author wasn't on the
  page when the round opened) can point to that person. With fewer than 3 people, answers are easy to tell apart.
- **Whoever administers the Supabase project** can read sealed answers, and the API logs record which account
  sent each request and when. So the operator can de-anonymize answers. Run it for people who trust the operator.

## Run it locally

You need Node 20+, Docker, and `psql` for the database tests.

```sh
npm install
npx supabase start          # local Postgres, Auth (passkeys on), Realtime, and a mail catcher
cp .env.example .env.local  # then set the URL and publishable key that `supabase start` printed
npm run dev                 # http://localhost:5173
```

Sign-in codes go to the local mail catcher at http://localhost:54324.
Passkeys work on `localhost`: the relying party is set in `supabase/config.jsonc` (`auth.webauthn`).

### Tests

```sh
npm run test:db    # 45 checks of the database access rules, as different users (rolled back afterwards)
npm run test:e2e   # three browsers with virtual passkey devices run a whole meeting against the local stack
```

The end-to-end test needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`)
and the dev server running. It signs three people up with emailed codes, creates and uses passkeys, runs all
eight steps, and checks what the database holds at each point, for example that the pool is empty until the host
opens a round and that ending a meeting deletes every answer.

## Deploy

### 1. Supabase project

1. Create a project at [supabase.com](https://supabase.com).
2. Apply the schema. Either link the CLI and push:
   ```sh
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   ```
   or paste `supabase/migrations/20261206000000_blind_round.sql` into the SQL editor and run it.
3. **Authentication → URL configuration**: set the Site URL to your app's address, for example
   `https://blindround.example.com`.
4. **Passkeys**: turn them on in the Authentication settings. Set the **Relying Party ID** to your app's domain
   without `https://`, for example `blindround.example.com`, and the allowed origin to the full address.
   Choose this carefully: passkeys belong to that domain, so changing it later makes everyone's passkeys stop working.
5. **Email**: the built-in email sender is only meant for trying things out (it has a low hourly limit and may only
   send to your own team). Set up custom SMTP under Authentication settings, with any email provider.
6. **Email templates**: the app signs people in with a code, so the emails must show the code.
   Replace the **Magic link** template with `supabase/templates/magic_link.html` and the **Confirm signup**
   template with `supabase/templates/confirmation.html`. Both use `{{ .Token }}`.

### 2. Host the web app

It's a static site. Any static host works (Vercel, Netlify, Cloudflare Pages and others):

- Build command: `npm run build`, output folder: `dist`
- Environment variables: `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (Project settings → API keys).
  Both are meant for browsers; the access rules protect the data.

Passkeys need HTTPS (except on `localhost`).

### Who can sign up

Anyone who can reach the app can create an account, but an account sees nothing until someone shares a
meeting link with them: meetings, names and answers are visible only to people in the same meeting. To limit
sign-ups to your company, turn off sign-ups in Supabase and invite people from the dashboard, or add an
[auth hook](https://supabase.com/docs/guides/auth/auth-hooks) that checks the email domain.

## Project layout

```
index.html                 page shell
src/app.js                 the meeting screens, the demo, read-aloud, live meetings and the sign-in screens
src/db.js                  every database read and write
src/auth.js                passkeys, email codes, passkey management
src/style.css
supabase/migrations/       tables, access rules and functions
supabase/tests/            access-rule tests
supabase/templates/        sign-in and sign-up emails
supabase/config.jsonc      local stack settings (passkeys on, code emails)
tests/e2e.cjs              browser test of the whole flow
```

## Not included yet

- **AI assist.** The prototype could reword answers, merge duplicates and check sources with Claude. This app keeps
  that code but turns it off, because it needs a server-side model call. Showing the switch again is a matter of
  providing that call.
- Read-aloud uses the device's own voice.
