# Contributing to MiChanBot Twitch

The public source code in this repository is licensed under the [MIT License](LICENSE). This license applies strictly to the published open-source code and does not grant access to private production repositories, deployments, or runtime data. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md) in all interactions.

## Contribution policy

- **Feature requests:** Welcome! Please open an issue using the **Feature request** template.
- **Pull requests:** Not accepted. This repository is maintained privately and synced to GitHub as a public release.
- **Bug reports:** Not accepted. If you need a fix or customization for your own deployment, you are welcome to fork the repository under the MIT License.

## Security reports

Do not open a public issue containing secrets, OAuth tokens, EventSub secrets,
or exploit details. Follow [SECURITY.md](SECURITY.md) to report security
vulnerabilities privately.

## Local verification (for forks)

If you fork this repository for your own deployment, use Node.js **24** and run
checks without live production credentials:

```sh
npm ci
npm audit --audit-level=high
npm run typecheck
npm test
npx wrangler deploy --dry-run --config wrangler.example.jsonc
```

To configure your own Cloudflare deployment, run `npm run setup` to create a
git-ignored `wrangler.jsonc` from `wrangler.example.jsonc`, edit it with your
own resources, and validate with `npm run deploy:check` before running
`npm run deploy`. (If you keep a separate fork config alongside another
`wrangler.jsonc`, the `*:fork` commands manage `wrangler.fork.jsonc`.)
