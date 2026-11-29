# CRex – running the server as a GitHub App

In server mode CRex is the backend of a GitHub App. GitHub sends a webhook when a pull request is opened, CRex reviews it and answers as the App: a summary comment, a review with inline comments and a `crex/review` check run. In M2 the App is registered by hand and given to CRex in environment variables (D54). There is no setup page yet.

This procedure runs CRex on your machine with `docker compose up` and forwards webhooks from GitHub through smee.io (D56). It is also how the CRex repository reviews its own pull requests during M2.

Time: about 20 minutes.

## What you need

- Docker with Compose, and a clone of the CRex repository.
- Node.js 26, for `npx smee-client`.
- Admin rights on the repositories CRex should review (to install the App).
- An API key for the model, as in CI mode (`CREX_AI_PROVIDER`, `CREX_AI_MODEL`, `CREX_AI_API_KEY`).

## 1. Open a smee channel

Go to <https://smee.io> and click **Start a new channel**. Note the channel URL, e.g. `https://smee.io/AbC123xYz`. GitHub sends webhooks there, and `smee-client` on your machine passes them on to CRex.

Anyone who knows the channel URL can read the deliveries, so do not share it.

## 2. Register the GitHub App

On GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App** (for an organization: the organization's **Settings → Developer settings → GitHub Apps**).

Fill in:

- **GitHub App name**: any free name, e.g. `crex-yourname`. Reviews appear under `<name>[bot]`.
- **Homepage URL**: any URL, e.g. the CRex repository.
- **Webhook**: **Active** checked.
- **Webhook URL**: the smee channel URL from step 1. CRex itself receives webhooks at `/webhooks/github`; smee forwards there (step 6). Without smee, the webhook URL is `https://<your-host>/webhooks/github`.
- **Webhook secret**: a long random string. Generate one with `openssl rand -hex 32` and keep it for `.env`.
- **SSL verification**: leave it enabled.

**Repository permissions** (everything else stays **No access**):

| Permission    | Access         | What CRex does with it                                |
| ------------- | -------------- | ----------------------------------------------------- |
| Pull requests | Read and write | Reads the diff, posts the summary comment and review. |
| Contents      | Read-only      | Reads changed files and `.crex.yaml`.                 |
| Checks        | Read and write | Creates and completes the `crex/review` check run.    |

GitHub adds **Metadata: Read-only** by itself; it is mandatory for every App. Without **Checks: Read and write** every review run fails before any model call.

**Subscribe to events**: check only **Pull request**.

**Where can this GitHub App be installed?**: **Only on this account**.

Click **Create GitHub App**. On the App's page:

- note the **App ID** (a number, near the top of **General**),
- open **Credentials → Key pairs** and click **New key**. GitHub downloads a `.pem` file. Keep it safe and outside the repository: it lets anyone act as the App.

## 3. Install the App

On the App's page: **Install App**, pick your account or organization, choose **Only select repositories** and select the repositories CRex should review. CRex reviews pull requests only in repositories where the App is installed.

For the CRex repository (dogfooding): install it on `whit33y/crex`. From then on the App reviews its pull requests, and the CI workflow runs only when dispatched by hand (D57, see `.github/workflows/crex-review.yml`).

## 4. Fill `.env`

In the CRex directory:

```sh
cp .env.example .env
```

Set at least these:

```sh
CREX_MASTER_KEY=          # openssl rand -base64 32
CREX_GITHUB_APP_ID=       # the App ID from step 2
CREX_GITHUB_APP_PRIVATE_KEY=
CREX_GITHUB_WEBHOOK_SECRET=   # the same string as in the App settings
CREX_AI_PROVIDER=anthropic
CREX_AI_MODEL=claude-sonnet-5-5
CREX_AI_API_KEY=
```

The private key goes on one line, with the line breaks written as `\n`:

```sh
awk 'NF {printf "%s\\n", $0}' ~/Downloads/crex-yourname.*.private-key.pem
```

Paste the output after `CREX_GITHUB_APP_PRIVATE_KEY=`. The other variables in `.env.example` are optional; each one has a comment.

## 5. Start CRex

```sh
docker compose up --build
```

CRex checks the configuration first and names every missing or malformed variable. Then it asks GitHub who the App is. When everything works, the log ends with a line like:

```
CRex 0.0.0 (all) listening on http://0.0.0.0:3000 as crex-yourname[bot]
```

In another terminal:

```sh
curl localhost:3000/readyz
```

## 6. Forward webhooks with smee

In a third terminal:

```sh
npx smee-client --url https://smee.io/AbC123xYz --target http://localhost:3000/webhooks/github
```

Keep it running. When smee is not running, GitHub's deliveries are lost; resend them from the App's **Advanced** tab (step 8).

## 7. Open a pull request

Open a pull request in a repository where the App is installed. A draft pull request is reviewed when it is marked ready for review. In the CRex log you should see the delivery and then the review run.

## 8. What to check

On the pull request:

- **A summary comment** from `<name>[bot]`.
- **A review** from `<name>[bot]` with inline comments, if the model found anything inside the diff. CRex never approves or requests changes.
- **A `crex/review` check run** in the Checks tab, completed with `success` and a title such as `2 inline comment(s), 1 finding(s) in the summary comment`. A skipped review run completes as `skipped`, a failed one as `failure` with the error.

On GitHub, in the App's **Advanced** tab (**Recent Deliveries**): the delivery has response `202`. You can **Redeliver** it; CRex does not start a second review run while the first one is queued or running.

## smee and the signature check

smee does not forward the body byte for byte. `smee-client` parses the JSON and writes it again with `JSON.stringify`, so a delivery whose body has non-ASCII characters or unusual escapes (an emoji or a Polish letter in the pull request title, for example) can arrive with different bytes than GitHub signed ([probot/smee-client#325](https://github.com/probot/smee-client/issues/325)). CRex then rejects it with `401` and logs `Rejected webhook delivery ...`.

That is expected while M2 is being built (D65). Never disable signature verification to get around it. Use a cloudflared quick tunnel instead, which forwards the bytes unchanged:

```sh
cloudflared tunnel --url http://localhost:3000
```

It prints an address like `https://random-words.trycloudflare.com`. Set the App's **Webhook URL** to that address plus `/webhooks/github`, and redeliver the failed delivery. The address changes every time cloudflared starts, so update the App each time.

## Split the API and the worker

`CREX_ROLE` picks what one process runs: `api` (receives webhooks and queues review runs), `worker` (performs review runs) or `all` (both, the default). To split them, run the same image twice:

- **api**: `DATABASE_URL`, `CREX_MASTER_KEY`, `CREX_GITHUB_WEBHOOK_SECRET`, `CREX_ROLE=api`; its port receives webhooks.
- **worker**: `DATABASE_URL`, `CREX_MASTER_KEY`, `CREX_GITHUB_APP_ID`, `CREX_GITHUB_APP_PRIVATE_KEY`, `CREX_GITHUB_API_URL` (GitHub Enterprise Server only), the `CREX_AI_*` variables, `CREX_ROLE=worker` and optionally `CREX_WORKER_CONCURRENCY`. It answers only `/healthz` and `/readyz`.

## Common problems

| Symptom                                                    | Cause and what to do                                                                                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid configuration:` at startup                        | The listed variables are missing or malformed. Fix `.env` and start again.                                                                                 |
| `CREX_GITHUB_APP_PRIVATE_KEY must be ...`                  | The key is not a PEM, or its line breaks were lost. Generate the line again with the `awk` command from step 4.                                            |
| Nothing in the CRex log after opening a pull request       | smee-client is not running, the App's webhook URL is not the smee channel, the **Pull request** event is not checked, or the App is not installed there.   |
| `Rejected webhook delivery ...` and `401` in GitHub        | The webhook secret in `.env` differs from the App's, or smee changed the body (see above). Check the secret; if it matches, use cloudflared.               |
| `Ignored webhook delivery ...`                             | Not an error. CRex reviews only `pull_request` `opened`, `reopened` and `ready_for_review`; other events, such as `ping`, are ignored.                      |
| The check run fails with `Resource not accessible by integration` | A permission is missing. Compare the App's permissions with step 2. After changing them, accept the new permissions in the installation settings. |

## Recording the result

In the description of the pull request that completes the check, add a short note:

```md
GitHub App checked by hand (docs/05-github-app.md), YYYY-MM-DD

- App: <name>[bot], installed on OWNER/NAME
- Forwarding: smee / cloudflared
- PR: OWNER/NAME#NUMBER: summary comment OK, review OK, crex/review check run OK
- Notes: ...
```
