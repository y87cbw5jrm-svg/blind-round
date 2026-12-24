# Meeting

**Live:** https://blind-round.expo.app (Supabase project `vlckgnkcayrbmhvrokpt`, hosted on Expo).

Anonymous forecasting meetings. Everyone writes a question, a vote or an estimate in private, and nothing is
shown until the host opens that round for everyone at once. Then answers appear without names. Talking comes
after the numbers are sealed, so nobody anchors the room. Outcomes are scored later, which builds a team record
of whether the discussion helped.

The meeting has eight steps: **Ask → Sort → Pick → Estimate → Reveal → Talk → Re-estimate → Score**.
A built-in demo with a simulated team runs without signing in.

## How sign-in works

- **Passkeys only.** Face ID, Touch ID, Windows Hello, a device PIN, a security key, or a phone nearby.
  No email, no password.
- **Signing up** takes a name. The `create-account` edge function makes an account with a placeholder address
  that can't receive mail (`u-<random>@passkey.invalid`) and returns a one-time token. The page swaps it for a
  session, and the person creates their passkey on the next tap (Safari only lets a page create a passkey right
  after a tap, which is why it's two steps). Until the passkey exists, the app shows nothing else, and signing
  out asks for confirmation, because the account would have no way back in.
- **Signing in** on another device: use a passkey that syncs (iCloud Keychain, Google Password Manager,
  1Password and others), or choose "use a phone" when the browser asks. People can add, rename and remove
  passkeys under **Your account**; the last one can't be removed.
- **Limits.** The function allows 10 new accounts per network address per hour and 300 in total per hour.
  It stores a hash of the address for a day, never the address. Public sign-up through Supabase Auth's own
  endpoints is turned off, so every account comes through this function.
- **Email codes** are still in the code, off by default. Build with `VITE_EMAIL_SIGNIN=on` to show them, and turn
  sign-ups back on in Supabase if new people should be able to use them (see the email steps under Deploy).

Sign-in is [Supabase Auth](https://supabase.com/docs/guides/auth). Passkeys there are new (beta), and this
app uses `signInWithPasskey()`, `registerPasskey()` and `auth.passkey.*` from `@supabase/supabase-js`.
A lost device with an unsynced passkey means a lost account: there is no email to recover it with.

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

You need Node 20.19+ or 22.12+, Docker, and `psql` for the database tests.

```sh
npm install
npx supabase start          # local Postgres, Auth (passkeys on), Realtime, Edge Functions
cp .env.example .env.local  # then set the URL and publishable key that `supabase start` printed
npm run dev                 # http://localhost:5173
```

Passkeys work on `localhost`: the relying party is set in `supabase/config.jsonc` (`auth.webauthn`).

### Tests

```sh
npm run test:db    # 52 checks of the database access rules, as different users (rolled back afterwards)
npm run test:e2e   # three browsers with virtual passkey devices run a whole meeting against the local stack
```

The end-to-end test needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`)
and the dev server running. It signs three people up with just a name, creates and uses passkeys, runs all
eight steps, and checks what the database holds at each point, for example that accounts hold no real email,
that the pool is empty until the host opens a round, and that ending a meeting deletes every answer.

`test:db` also runs against a hosted project: everything happens in one transaction that is rolled back.

## Deploy

The live site is set up like this. To run your own copy, do the same with your own project and address.

### 1. Supabase project

1. Create a project at [supabase.com](https://supabase.com).
2. Apply the schema and deploy the sign-up function:
   ```sh
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   npm run deploy:functions     # create-account, without JWT checks: people call it before they have an account
   ```
3. **Authentication settings**, with your app's address in place of `blind-round.expo.app`:
   - **Passkeys**: on. **Relying Party ID** `blind-round.expo.app` (no `https://`), allowed origin
     `https://blind-round.expo.app`, display name `Meeting`. Choose the address carefully: passkeys belong to
     it, so changing it later makes everyone's passkeys stop working. That's why the live site keeps the address it
     had when the app was called Blind Round.
   - **Site URL** `https://blind-round.expo.app`, redirect URLs `https://blind-round.expo.app/**`.
   - **Allow new users to sign up**: off. The `create-account` function still creates accounts; this only closes
     Supabase's public email sign-up.

### 2. Host the web app

It's a static site. The live one is on [Expo Hosting](https://docs.expo.dev/eas/hosting/introduction/), in the
Expo project `@bolt-mobile/blind-round` (`hosting/app.json`):

```sh
npx eas-cli login     # or set EXPO_TOKEN
npm run deploy        # builds with .env.live into hosting/dist, uploads it, and makes it the production version
```

`.env.live` holds the project URL and publishable key. Both are meant for browsers; the access rules protect the data.

Any other static host works too (Vercel, Netlify, Cloudflare Pages and others; `netlify.toml` is ready for
Netlify): build command `npm run build`, output folder `dist`, with `VITE_SUPABASE_URL` and
`VITE_SUPABASE_PUBLISHABLE_KEY` set. Passkeys need HTTPS (except on `localhost`).

### Optional: email codes

If people should also be able to sign in with an emailed code, build with `VITE_EMAIL_SIGNIN=on`, turn sign-ups
on, and set up custom SMTP (Supabase's built-in sender has a low hourly limit and may only send to your own team).
Replace the **Magic link** template with `supabase/templates/magic_link.html` and the **Confirm signup** template
with `supabase/templates/confirmation.html`; both show the code with `{{ .Token }}`.

### Who can sign up

Anyone who can reach the app can create an account, but an account sees nothing until someone shares a
meeting link with them: meetings, names and answers are visible only to people in the same meeting.

## Project layout

```
index.html                 page shell
src/app.js                 the meeting screens, the demo, read-aloud, live meetings and the sign-in screens
src/db.js                  every database read and write
src/auth.js                sign-up, passkeys, passkey management, optional email codes
src/style.css              the look: colours, type, cards and the row of steps, in light and dark
src/art.js                 the faces of the people in the room, the icon tiles and the line between the steps
src/icons.js               the icons, from Lucide
src/glow.webp              the colour field behind the start card
supabase/migrations/       tables, access rules and functions
supabase/functions/        create-account: makes a passkey-only account
supabase/tests/            access-rule tests
supabase/templates/        emails for the optional email codes
supabase/config.jsonc      local stack settings (passkeys on, public sign-up off)
hosting/app.json           the Expo Hosting project the site deploys to
.env.live                  public settings for the live build
tests/e2e.cjs              browser test of the whole flow
```

## Not included yet

- **AI assist.** The prototype could reword answers, merge duplicates and check sources with Claude. This app keeps
  that code but turns it off, because it needs a server-side model call. Showing the switch again is a matter of
  providing that call.
- Read-aloud uses the device's own voice.
