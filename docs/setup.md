# Recall setup and reference

Everything needed to build Recall, connect Supabase, run the optional backend and host it. Back to the [README](../README.md).

## Build and load the extension

Install Node.js 24. From the repository root:

```powershell
npm ci --prefix extension
npm run build --prefix extension
```

Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `extension/dist` (not `extension` or `public`). Click Recall's toolbar icon. That is everything needed to use Recall; no backend has to run. To share it with someone else, send them the `extension/dist` folder (zipped) and they load it the same way, or publish it to the Chrome Web Store.

Rebuild and reload the extension after source changes. For frontend development, use `npm run dev --prefix extension`; the installed extension uses built assets, not Vite hot reload.

## The AI key

Users are never asked for a key, and with Supabase connected the key is never in the extension either. It lives in Supabase as an Edge Function secret (see "Recall AI without a key in the extension" below).

Without Supabase you can still put a key in `extension/.env.local` (`VITE_AI_PROVIDER=groq`, `VITE_AI_KEY=...`), but then it is inside the built extension and anyone who installs that build can read it. The production build refuses to include `VITE_AI_KEY` when Supabase is configured.

Groq retires models over time. `llama-3.3-70b-versatile` stopped working on free plans in August 2026; Recall now defaults to `openai/gpt-oss-120b`. To change it, set the `GROQ_MODEL` secret in Supabase.

## Accounts that save to the cloud (Supabase, no server)

Recall saves study data only to an account. To have accounts, connect a free Supabase project. The extension talks to Supabase directly, so there is no backend to host.

1. Create a project at Supabase.
2. Open **SQL Editor**, paste the contents of `supabase/schema.sql`, and press **Run**. This creates one `progress` table where each person can only read and write their own row.
3. Open **Project Settings**, then **API**. Copy the **Project URL** and the **anon** (publishable) key.
4. Copy `extension/.env.example` to `extension/.env.local` and fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
5. Optional: under **Authentication**, then **Sign In / Providers**, then **Email**, turn off "Confirm email" if you want people signed in the moment they register. Left on, they must open the emailed link first.
6. Run `npm run build --prefix extension` and reload the extension.

With this on, sign-in is the first screen, people stay signed in between sessions, and notes, quizzes and progress are saved to their account. Without it, nothing is saved and work is lost when Recall closes.

The Project URL and anon key are meant to be public; row-level security is what protects the data. **Never** use the `service_role` or secret key in the extension: it bypasses that security. As the project owner you can read stored notes in the Supabase dashboard, so tell your users.

**Forgot password?** on the sign-in screen emails a one-time code. The person types it into Recall, picks a new password and is signed in. It needs one change in Supabase, because the default email sends only a link:

1. Set up custom SMTP first (step 4 below): Supabase only lets you edit email templates once your own SMTP is on, and the default template has no code in it. Then open **Authentication**, then **Emails** (Email Templates), then **Reset Password**.
2. Replace the body with something like the text below and save. `{{ .Token }}` is the code; leave out `{{ .ConfirmationURL }}`, since the link cannot open inside the extension.

   ```html
   <h2>Reset your Recall password</h2>
   <p>Enter this code in Recall: <strong>{{ .Token }}</strong></p>
   <p>It expires in one hour. If you did not ask for it, ignore this email.</p>
   ```
3. Optional: under **Authentication**, then **Sign In / Providers**, then **Email**, **Email OTP Expiration** sets how long the code works (3600 seconds by default) and **Email OTP Length** its length (6 by default; Recall accepts 6 to 10 digits). There is nothing else to enable: reset codes work as long as the Email provider is on.
4. Supabase's built-in email service sends only a few emails an hour for the whole project. For real users, set up your own SMTP under **Authentication**, then **Emails**, then **SMTP Settings**, and raise the limit under **Authentication**, then **Rate Limits**.

No redirect URL is needed for this. Recall uses a typed code rather than a link because an emailed link opens in an ordinary browser tab (or on a phone), where the extension cannot pick up the sign-in; the Google redirect only works because Recall opens and watches that window itself. Whether or not an email has an account, Recall shows the same "If an account exists" message, and it treats Supabase's "wait a minute before asking again" reply the same way, so the screen never reveals who is registered.

Password reset is only offered with Supabase accounts. The optional Java backend's own email and password accounts cannot reset a password: the backend has no way to send email, so there is nothing that proves the person owns the address. Signing in with Google, or asking whoever runs the backend, are the only ways back into such an account.

**Continue with Google** in this mode needs two more steps in Supabase: enable the Google provider under Authentication (it asks for a Google OAuth client ID and secret, which stay in Supabase), and add `https://ifmdloapoicdfaonmlpndogbinlpdggk.chromiumapp.org/` under Authentication, URL Configuration, Redirect URLs. That ID is the same on every computer because of the `key` line in `extension/public/manifest.json`; without it, Chrome makes the ID from the folder's location and Google sign-in only works on one computer. Recall Connect (phone photos) still needs the Java backend.

## Recall AI without a key in the extension (Supabase Edge Function)

With accounts on Supabase, Recall AI runs through `supabase/functions/ai`, so the Groq key stays on Supabase and never ships in the extension. Only signed-in users get answers, with a daily limit each (200 by default). Guests can use everything else, but not Recall AI.

1. Run `supabase/schema.sql` again in the SQL Editor. It adds the `ai_usage` counter and the `use_ai` function.
2. In Supabase open **Edge Functions**, then **Deploy a new function**, then **Via Editor**. Name it `ai`, paste `supabase/functions/ai/index.ts`, and deploy. Leave **Verify JWT** on.
3. Open **Edge Functions**, then **Secrets**, and add `GROQ_API_KEY` with your Groq key (console.groq.com/keys). Optional: `GROQ_MODEL` (default `openai/gpt-oss-120b`) and `AI_DAILY_LIMIT` (default 200 requests per person per day).
4. Delete the `VITE_AI_KEY` line from `extension/.env.local`. The production build refuses to run while it is there, because anything in that file ends up inside the extension.
5. Run `npm run build --prefix extension` and reload the extension.

### Search by meaning (optional)

Recall AI finds the parts of your notes that match a question and sends only those to the model. Without this step it matches keywords. With it, "how do plants make food?" also finds a note about photosynthesis. It uses gte-small, a model built into Supabase, so it needs no key and has no separate bill. The model is trained on English; notes in other languages still have the keyword search.

1. Run `supabase/schema.sql` again in the SQL Editor. It turns on the `vector` extension and adds the `note_chunks` table and its functions.
2. Open **Edge Functions**, then **Deploy a new function**, then **Via Editor**. Name it `search`, paste `supabase/functions/search/index.ts`, and deploy. Leave **Verify JWT** on. It needs no secrets.
3. Rebuild and reload the extension. Opening Recall AI prepares your notes in the background, in small batches; long notes take longer the first time, and later only changed parts are sent.

If the function is missing or fails, Recall goes back to keyword search. `node scripts/compare-search.mjs` in `extension/` compares the two searches on a set of written questions; the top of the file explains how to run it.

### Hugging Face as a backup (optional)

Groq answers every request first. If Groq fails (down, rate limited or a retired model) and an `HF_TOKEN` secret is set, the same request goes to Hugging Face Inference Providers instead. Without `HF_TOKEN` nothing changes.

1. Hugging Face gives free accounts no inference credits. Buy credits or subscribe to PRO at huggingface.co/settings/billing.
2. At huggingface.co/settings/tokens create a **fine-grained** token with only the **Make calls to Inference Providers** permission.
3. In Supabase open **Edge Functions**, then **Secrets**, and add it as `HF_TOKEN`. Optional: `HF_MODEL` (default `openai/gpt-oss-120b:cheapest`) and `HF_VISION_MODEL` (default `google/gemma-4-31B-it:cheapest`).
4. Deploy `supabase/functions/ai/index.ts` again.

A Groq failure is written to the function's logs even when Hugging Face answers. To use only Hugging Face, leave out `GROQ_API_KEY`.

## Camera focus

Open **Focus** and switch on **Camera focus**. It works in the side panel. Chrome cannot show its camera question inside a side panel, so the first time Recall shows **Allow camera**, which opens a tab where Chrome asks once; choose Allow and camera focus turns on in the panel by itself. The first start also downloads Google's face-landmark model (a few megabytes), so it needs a connection that one time.

It estimates head direction and eye closure, not what you are thinking, so treat the percentage as a rough signal. A browser extension is not allowed to lock the computer, so Recall pauses the timer and checks in instead.

## The optional backend

Only needed for accounts that sync, Recall Connect, or one AI key shared by all signed-in users. Install JDK 21, then:

```powershell
cd backend
.\mvnw.cmd spring-boot:run
```

On Windows you can instead run `.\start-backend.cmd` from the repository root (or double-click it). `mvnw.cmd` must be run as `.\mvnw.cmd` from inside `backend`. The backend is ready when the log shows `Started BackendApplication`. Health check: `http://localhost:8080/api/health`.

## How Supabase and AWS fit in

Neither is needed to use Recall. They matter only if you want accounts that follow people between computers:

```
Chrome extension  ->  Recall backend (Spring Boot jar on AWS Elastic Beanstalk)  ->  Supabase PostgreSQL
```

1. **Supabase** holds the accounts table. Create a free project, copy the Session pooler address, user and password, and give them to the backend (see Database below). You never talk to Supabase from the extension, so no Supabase key goes in it.
2. **AWS** runs the backend jar so it has a public HTTPS address (see Hosting below). The database values go in as environment properties there.
3. **The extension** is built with `VITE_API_BASE` set to that address, so sign-in and sync use your hosted backend instead of `localhost`.

## Private settings

Keys and passwords never go in the repository. Copy `backend/recall.example.properties` to `backend/recall.local.properties` and fill in only the parts you use; Git ignores that file. On a hosting platform, set the matching environment variables instead (named in each section below).

## Database: Supabase or any PostgreSQL (no Docker)

By default accounts are stored in local files under `backend/data`. To use a real database, give the backend a PostgreSQL address; nothing else needs installing.

1. Create a free project at Supabase (or Neon, or use a PostgreSQL you installed yourself).
2. In Supabase open **Connect** and copy the **Session pooler** address, user and password.
3. Put them in `backend/recall.local.properties` as `recall.database.url`, `recall.database.username` and `recall.database.password` (environment: `RECALL_DATABASE_URL`, `RECALL_DATABASE_USER`, `RECALL_DATABASE_PASSWORD`).
4. Start the backend. `http://localhost:8080/api/health` shows `"storage":"database"` when it is in use.

The address can be the `postgresql://...` form providers show or a JDBC address. TLS is required for any host other than this computer. The table is created on first start, and accounts made earlier in local-file mode are copied into the database once so they keep working. A small connection pool keeps hosted free tiers within their connection limits. Login sessions stay in memory, so sign in again after a backend restart. MongoDB is not supported; the account store is SQL.

## A shared AI key on the backend (optional)

To keep the AI key hidden from users, a hosted backend can hold one key for all signed-in users, using any OpenAI-compatible API. Several providers have a free tier with a free key: Groq, Google Gemini (AI Studio) and OpenRouter's free models. Ollama runs a model on your own computer with no key at all.

1. Create a key on the provider's site and pick a model name from its model list.
2. In `backend/recall.local.properties` set `recall.ai.provider` (`groq`, `gemini`, `openrouter`, `openai` or `ollama`), `recall.ai.model` and `recall.ai.key` (environment: `RECALL_AI_PROVIDER`, `RECALL_AI_MODEL`, `RECALL_AI_KEY`; `RECALL_AI_BASE_URL` for any other compatible service).
3. Restart the backend and sign in to the extension. Recall AI shows which model is on.

How the key stays private: the extension never sees it. It sends your question and the matching note lines to your backend, which adds the key and calls the provider. Only signed-in users can use it, each limited to 20 questions per five minutes, so a hosted backend cannot be used as an open proxy. Replies that would reveal a hidden quiz answer are refused. Free tiers have their own limits and terms, and the provider receives the text sent to it. Without this setup Recall AI uses Chrome's on-device model where available, otherwise notes search.

## Hosting the backend on AWS (no Docker)

The backend is one runnable jar, which AWS Elastic Beanstalk's Java platform runs directly.

1. Build it from `backend`: `.\mvnw.cmd -DskipTests package`. The jar is `backend/target/backend-0.0.1-SNAPSHOT.jar`.
2. In the AWS console create an Elastic Beanstalk application on the **Java (Corretto 21)** platform, single instance, and upload the jar.
3. In the environment's configuration add environment properties: `PORT=5000`, the three `RECALL_DATABASE_*` values (a hosted database is required, because the instance's disk is not permanent), and optionally the `RECALL_AI_*` values and `RECALL_GOOGLE_CLIENT_ID`.
4. Put HTTPS in front before anyone signs in, for example a CloudFront distribution pointing at the environment, or a load balancer with a certificate for your own domain. Do not send passwords to the plain `http://` address.
5. Build the extension against it: set `VITE_API_BASE=https://your-address/api` in `extension/.env.local`, run `npm run build --prefix extension`, and reload the extension. The build adds permission for that address to the manifest.

AWS bills by usage once any free allowance runs out, so check the pricing for the instance type you choose and delete the environment when you stop using it. These steps have not been run from this repository.

## Sign in with Google (optional)

Email and password accounts work without any setup. Passwords are never stored in readable form: the backend keeps only a salted PBKDF2-HMAC-SHA256 hash (210,000 iterations). To also allow **Continue with Google**:

1. In Google Cloud Console, create an OAuth client ID of type **Web application**.
2. Load the extension, open `chrome://extensions`, and copy Recall's ID. Add `https://<that-id>.chromiumapp.org/` as an authorised redirect URI on the client.
3. Give the backend the client ID through the environment, in the same terminal you start it from. Do not put it in a file in this repository.
4. Start the backend and reload the extension so it picks up the new `identity` permission.

The client ID is a public identifier, not a secret; no client secret or API key is used. The extension receives a Google ID token, and the backend asks Google to verify it and checks that it was issued for this client and this sign-in attempt. A Google sign-in with the same verified email as an existing Recall account opens that account. Until a client ID is set, the button explains that Google sign-in is not set up.

## Recall Connect: phone to desktop

1. Sign in on the extension and open **Connect**.
2. Enter the address of this same backend that your phone can reach. For local tests, both devices must be on the same trusted Wi-Fi and the address must use your computer's LAN IP, not localhost. Windows Firewall must allow the backend on that trusted network.
3. Generate a pairing and scan its QR code with the phone's camera. The link opens a browser page; no app or Shortcut is required.
4. Send one JPEG/PNG up to 20 MB. You may also type/paste text from the photo.
5. Refresh Recall's inbox. Open the photo, review or transcribe the text, and select **Import text to notes**. Imports that would exceed the 200,000-character notes limit are rejected without changing your notes.

Pairing expires in five minutes and allows one upload. Generating a new pairing invalidates the previous one. You can cancel a pending pairing in Connect; signing out of the session that created it also revokes it. Photos expire after an hour, can be deleted, and are cleared on restart. The inbox is limited to five photos per account and 50 MB globally. Images are decoded and re-encoded to remove metadata; original filenames are not retained.

Transfer is **through the backend**, including a local backend on your laptop. It is not peer-to-peer, not an iPhone Share Sheet extension and not automatic OCR. For access beyond trusted local testing, deploy the backend behind HTTPS and configure access controls before exposing it. Do not publicly expose a development server.

## Hosted extension configuration

Set `VITE_API_BASE` at build time to the HTTPS backend `/api` URL. The build adds that origin to `host_permissions` in the built manifest. The default permission covers only localhost:8080. The phone page is served by the same backend, so its uploads use same-origin requests.

## Website blocking

After installing or updating, reload Recall at chrome://extensions and approve the added storage/request-blocking permissions if Chrome asks. Open **Block sites**, add a domain (for example, youtube.com), then turn **Blocking on**. Remove entries or turn blocking off to allow them again. Rules persist across browser restarts and apply to new page loads in this Chrome profile; they do not close existing tabs, block other browsers or restrict Chrome internal pages. Chrome displays its native blocked-request page. Every request to a blocked domain is refused, not only the page, so sites that answer from their own service-worker cache (such as YouTube) cannot load any content either; that also blocks their embeds on other sites while blocking is on. The list is saved to your account, not the device; signing in applies it and signing out clears the rules. You can save up to 100 domains. URL paths and query strings are stripped; local addresses and IP addresses are rejected. This is a study aid used for deep focus sessions rather than parental control.

## Data disclaimer

Recall is a student project, provided as is with no warranty. Read this before putting anything sensitive in it.

- **Your notes and progress** are saved only to your account in the Supabase project the builder connected. Whoever owns that project can read them. Nothing study-related is written to the device; only your sign-in session and the light/dark setting are kept in the browser.
- **AI.** Your questions, the relevant parts of your notes, quiz questions and written answers go from your browser to the Recall AI Edge Function in the builder's Supabase project, then to Groq, and are handled under Groq's terms and privacy policy. If the builder has turned on the Hugging Face backup, a request Groq cannot answer goes to Hugging Face and the partner host it picks, under their terms instead. Do not put personal, confidential or exam-restricted material in your notes. With Chrome's on-device model, nothing leaves the computer.
- **Search by meaning.** If the builder has turned it on, pieces of your notes are sent to an Edge Function in the same Supabase project, which stores a list of numbers for each piece and a hash of it, not the text. Pieces you delete from your notes are removed the next time your notes are prepared.
- **Camera.** Frames are processed in memory on your computer to get face landmarks and are then discarded. No image, video or face data is saved, uploaded, or used to identify anyone. The only request made is the one-time download of the model file from Google. Turning the switch off stops the camera.
- **The AI key** belongs to whoever built the extension and is kept in their Supabase project as a secret. It is not in the extension, and users do not enter one. Recall AI needs an account; guests do not get it.
- **Accounts (optional backend).** Email, name, a salted PBKDF2 password hash and your progress snapshot are stored on whichever backend and database you or the host configure. Whoever runs that backend can read the stored notes. This application does not encrypt data at rest.
- **Site blocker.** The list of sites is saved to your account, not the device. While blocking is on, Chrome holds the active rules; signing out clears them. No browsing history is recorded or sent.
- **Accuracy.** AI answers, hints, marks and generated questions can be wrong. The attention percentage is an estimate of where your face points, not a measure of focus. Do not rely on either for grades, assessment or anything medical.
- Recall collects no analytics. Its only server-side code is the Recall AI and search Edge Functions in the builder's Supabase project. It is not affiliated with Google, Groq, Hugging Face, OpenRouter, OpenAI, Supabase or AWS.

## Privacy and limits

Passwords use salted PBKDF2 hashes. Local files and PostgreSQL application data are not encrypted by this application; secure storage and backups at deployment time.

Pairing capabilities are kept in URL fragments on the phone link, removed from its address bar after loading, and sent in a header rather than a query string. The server retains a hash of the capability. Keep pairing links private. Uploads are accessible only through the paired account's authenticated inbox. Validation errors return generic messages instead of echoing rejected values.

Not built: text recognition for scanned PDFs and phone photos, locking the computer, trained attention models, semantic grading of long answers and direct device-to-device sharing. AI-written questions can be wrong, so check anything surprising against your notes. Without an AI engine, questions come from conservative English-language text patterns and can miss equations and unusual sentences; use Focus topic or edit the notes to narrow scope. The camera check, the on-device model, provider keys and Google sign-in have automated tests for their logic but have not been exercised end to end from this repository.

## Checks

From the root:

```powershell
npm run lint --prefix extension
npm test --prefix extension
npm run build --prefix extension
cd backend
.\mvnw.cmd --batch-mode --no-transfer-progress verify
```

GitHub Actions runs these on pushes and pull requests. Its backend job starts a disposable PostgreSQL service and enables the real PostgreSQL persistence tests. Without `RECALL_TEST_POSTGRES_URL`, those integration tests are skipped locally; H2 PostgreSQL-mode tests still exercise the repository contract. No provider keys are needed. CI does not deploy the app.
