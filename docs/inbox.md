# Set up your own inbox

The inbox is a web app that you run in your own Cloudflare account. It lists what your agents are working on and puts their questions to you on your phone. This guide goes from nothing to that. Allow about an hour, half of it in Cloudflare's dashboard, and longer if your domain is not on Cloudflare yet.

It is for one person. Everyone your sign-in lets through can answer as you.

What could not be tried while writing this is under [What has not been tried](#what-has-not-been-tried). Cloudflare's screens are described as its documentation had them on December 29, 2026.

## What you need

| | Cost |
|---|---|
| A Cloudflare account. The Workers Free plan is enough to start | Free. Past a daily limit the app fails until 00:00 UTC; Workers Paid lifts that |
| A domain in that account, as an [active zone](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/). The inbox takes one name under it, and the rest of the domain is untouched | What the domain costs you each year |
| Zero Trust, Cloudflare's sign-in, on its Free plan | Free, but it asks for a card |
| R2, which keeps the pictures and documents agents attach | Free up to 10 GB, but it asks for a card |
| `git`, [Node 24](https://nodejs.org) and [pnpm](https://pnpm.io/installation) on your computer | Free |
| The [plugin](../README.md#install), set up with `/lasso:setup` | See there |

A domain is needed: a free `workers.dev` address will not do. Cloudflare's one-click sign-in for a Worker does not pass WebSockets, which the app uses to stay current.

In this guide the domain is `example.com`, the inbox is `lasso.example.com`, and you are `sam@example.com`. Use your own in their place.

## 1. Get the source (5 minutes)

```sh
git clone https://github.com/gethandroll/lasso.git
cd lasso
pnpm install --frozen-lockfile
pnpm exec wrangler login
pnpm exec wrangler whoami
```

`login` opens a browser to sign in to Cloudflare. `whoami` prints the accounts that your sign-in reaches. If there is more than one, open `wrangler.jsonc` and add `"account_id": "<the account's ID>",` where its comment says. With one account there is nothing to add.

## 2. Make the bucket (3 minutes)

In the [Cloudflare dashboard](https://dash.cloudflare.com), under **Storage & databases > R2 > Overview**, complete the checkout that turns R2 on. Then:

```sh
pnpm exec wrangler r2 bucket create lasso-files
```

If it offers to add the bucket to your configuration, say no: it is there.

## 3. Put a sign-in in front of the address (15 minutes)

Do this before the first deploy, so that the address is never open. All of it is in the dashboard, under **Zero Trust**.

1. **Turn it on.** Choose a team name and the **Free** plan. Your team's address, `<team name>.cloudflareaccess.com`, goes into step 5. The name is under **Settings** later.
2. **How you sign in.** A new team signs in with a Cloudflare account, which you have. To get a code by email instead, add **One-time PIN** under **Integrations > Identity providers**.
3. **A token for your agents.** Under **Access controls > Service credentials > Service Tokens**, select **Create Service Token**. Name it `lasso-agents`, choose how long it lasts, and generate it. Its secret is shown this once. Keep the page open and put both parts in a file on the computer your agents run on:

   ```sh
   mkdir -p ~/.config/lasso
   (umask 077; cat > ~/.config/lasso/token)
   ```

   Type or paste one line, `<Client ID>:<Client Secret>`, without the names of the headers, then press Return and Ctrl-D.
4. **Two policies.** Under **Access controls > Policies**, select **Add a policy** twice:

   | Name | Action | Include |
   |---|---|---|
   | `Lasso owner` | Allow | Emails: `sam@example.com` |
   | `Lasso agents` | Service Auth | Service Token: `lasso-agents` |

   The action of the second must be **Service Auth**. With Allow, agents are sent to a sign-in page.
5. **The app.** Under **Access controls > Applications**, select **Create new application**, then **Self-hosted and private**, then **Add public hostname**: subdomain `lasso`, domain `example.com`, no path. Add both policies. Set the session duration to one month, or your phone asks you to sign in every day. Select **Create**.
6. **What a phone reads without signing in.** Open the app again with **Edit**. Under **Destinations > Public path overrides**, select **Manage public paths** and add these two patterns for the hostname, then **Apply** and **Save**:

   ```text
   /manifest.json
   /icons/*
   ```

   They hold the app's name and icon, and nothing of yours.
7. **The audience tag.** In the same app, under **Additional settings**, copy the **Application Audience (AUD) Tag** for step 5.

Do not use **Protect this Worker behind Access** on the Worker's own page: that is the sign-in that does not pass WebSockets.

## 4. Make the push keys (1 minute)

Notifications are signed with a pair of keys. This prints the public one and puts the private one in a file that only you can read:

```sh
node -e '
const { d, x, y } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
fs.writeFileSync("push-key.private", d, { mode: 0o600, flag: "wx" });
console.log(Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]).toString("base64url"));
'
```

## 5. Say whose it is (5 minutes)

Everything that says whose Lasso it is stands in one file, [`wrangler.jsonc`](../wrangler.jsonc), under comments that begin with "Yours". The values there are made up or empty. Replace every one of them:

| Setting | Yours |
|---|---|
| `routes`, its `pattern` | `lasso.example.com` |
| `ACCESS_TEAM_DOMAIN` | `<team name>.cloudflareaccess.com`, with no `https://` |
| `ACCESS_AUD` | The tag from step 3 |
| `VAPID_PUBLIC_KEY` | The line that step 4 printed |
| `PROJECTS` | Your projects, each with its repositories: `[{ "name": "Widgets", "repos": ["acme/widgets"] }, { "name": "Home", "repos": [] }]`. `[]` will do |

Leave the rest as it is. Never rename the class `Lasso` or the migration `v1`, then or later: that deletes everything the inbox holds.

Keep your change as a commit, so that updates can be merged into it:

```sh
git diff --stat                     # wrangler.jsonc, and nothing else
git commit -am "Make this Lasso mine"
```

## 6. Deploy (5 minutes)

```sh
pnpm check
pnpm release
pnpm exec wrangler secret put VAPID_PRIVATE_KEY < push-key.private
rm push-key.private
```

`pnpm check` builds the app and tries the deploy without making it. Its last lines list what the Worker will be given: look for your own values there. `pnpm release` deploys it and makes the DNS record and the certificate, which can take a few minutes. The private key is kept nowhere else once its file is gone, and needs no copy: a new pair can take its place.

**Check that it is shut, and that it works:**

```sh
curl -sI https://lasso.example.com/ | head -3                             # 302, to your team's address
curl -s -o /dev/null -w '%{http_code}\n' https://lasso.example.com/manifest.json    # 200
```

Then open `https://lasso.example.com` in a browser and sign in. It says "Nothing in motion". At `https://lasso.example.com/api/health`, `ok` is `true`, `commit` is the one you deployed, and `vapid_public_key` is your key. If that is `null`, the secret is not set.

If a page says `{"error":"forbidden"}`, `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is not that app's: correct it, commit, and run `pnpm check` and `pnpm release` again.

## 7. Put it on your phone (3 minutes)

- **iPhone or iPad** (iOS 16.4 or later): open the address in Safari and sign in. Tap **Share**, then **Add to Home Screen**. Open Lasso from its icon, and sign in once more if it asks.
- **Android:** open the address in Chrome and sign in. In the menu, tap **Add to Home screen**, then **Install**.

In the installed app, tap the bell and allow notifications. On an iPhone the bell is only in the installed app. Step 8 sends the first notification.

## 8. Connect your agents (5 minutes)

**The plugin.** Add this to `~/.config/lasso/settings.json`, beside what `/lasso:setup` wrote there:

```json
"lasso": { "url": "https://lasso.example.com", "token": { "file": "~/.config/lasso/token" } }
```

On a Mac the token can be in the keychain instead, or in 1Password: see [RUNNER.md](../plugin/skills/code/RUNNER.md), under Settings. Now read the inbox and file a question in it, as an agent would:

```sh
P=$(claude plugin list --json | python3 -c 'import json,sys; print(next(p["installPath"] for p in json.load(sys.stdin) if p["id"].startswith("lasso@")))')
python3 "$P/scripts/lasso.py" brief          # Nothing in motion.
echo '{"key":"hello/first","repo":"hello","title":"First plan","stage":"planned"}' | python3 "$P/scripts/lasso.py" plan
echo '{"key":"hello/first/q","on":{"plan":"hello/first"},"type":"decision","kind":"question","stated_name":"Setup","where":"phone","minutes":1,"question":"Does this reach your phone?","summary":"A test of the set-up. Yes means that the question and its notification both came. No means that one of them did not.","options":[{"label":"Yes"},{"label":"No"}],"recommended":0}' | python3 "$P/scripts/lasso.py" ask
```

Each of the last two prints what was kept, and your phone shows the question. Answer it, then archive the plan: open it, then **Everything else**. If a command prints nothing, Lasso was not reached or refused the token: look at the `Lasso agents` policy and at the token's file.

Restart any open Claude Code session. From then on the plugin keeps the inbox current by itself.

**Claude's own apps and cloud sessions** do not read that file. They reach Lasso through a connector.

1. In the Access app, under **Edit > Advanced settings**, turn on **Managed OAuth**. In its settings, add `https://claude.ai/api/mcp/auth_callback` to **Allowed redirect URIs**, and set the grant session duration to two weeks or more. Save.
2. At [claude.ai/customize/connectors](https://claude.ai/customize/connectors), select **Add**, then **Add custom connector**. Enter `https://lasso.example.com/mcp`, keep what Claude detects, add it and connect. You sign in as you do on your phone.
3. Ask Claude to "read the brief in Lasso". It says what is in motion, or that nothing is.

You sign the connector in, but Lasso takes whatever comes through it for an agent: it can file a question and cannot answer one.

## 9. GitHub, if you want it (10 minutes)

**Plan documents in private repositories.** Agents attach these as links to GitHub, which the app can only show with a token. Make a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) for the repositories your plans are in, with **Contents: Read-only** and nothing else. Then:

```sh
pnpm exec wrangler secret put GITHUB_READ_TOKEN      # paste the token when it asks
```

To check it, open a plan that has such a document: its text is on the page. Without the token there is only a link.

**Pull requests and merges.** With a webhook, a plan shows that its pull request was opened or merged even when no session saw it.

1. In the Access app, add `/api/hooks/github` to the public path patterns of step 3. The Worker checks GitHub's signature on each of these requests itself.
2. Make a secret, and give it to the Worker. It is printed once, for the next step:

   ```sh
   openssl rand -hex 32
   pnpm exec wrangler secret put GITHUB_WEBHOOK_SECRET      # paste it when it asks
   ```
3. In the repository or organization on GitHub, under **Settings > Webhooks > Add webhook**: payload URL `https://lasso.example.com/api/hooks/github`, content type `application/json`, the same secret, and the events **Pull requests**, **Pushes** and **Deployment statuses**.

To check it, open the webhook's **Recent Deliveries**: the first, a `ping`, was answered with 200. A 503 means that the secret is not set, a 403 that the two differ, and a 302 that the path is not public.

## Updating

```sh
git pull --no-rebase
pnpm install --frozen-lockfile
pnpm check
pnpm release
```

What the inbox holds stays. If `git` reports a conflict in `wrangler.jsonc`, keep your values where the comments say "Yours" and take the rest from the update. Then open the app: it offers to reload when it has a new version.

**When something is wrong after an update,** roll back in the dashboard: **Workers & Pages**, `lasso`, **Deployments**, the last good version.

**To change your projects or a key,** edit `wrangler.jsonc`, commit, and run `pnpm check` and `pnpm release` again. After a new pair of push keys, turn the bell off and on again on each device. When the service token runs out, make a new one, add it to the `Lasso agents` policy and replace the line in its file.

## What has not been tried

The steps were followed with made-up values as far as they go without signing in to Cloudflare: the push keys, the file's values, the check, the build and the deploy without making it. The plugin's commands in step 8 were run against the app on the same computer, with a stand-in for Cloudflare's sign-in. Not tried:

- anything in Cloudflare's dashboard, and `wrangler login`, `r2 bucket create`, `secret put` and the real deploy, which are from its documentation and the commands' own help;
- the connector, with Managed OAuth, from Claude to an address set up this way;
- the webhook's and the token's set-up on GitHub;
- installing it on a phone from an address set up this way.
