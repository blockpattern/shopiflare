# Security

**Do not open a public issue for a security problem.** On this repo's page on GitHub open **Security**, then **Report a vulnerability**. Only the maintainers
can read it.

Please say which version or commit you used, what somebody could do with the problem, and the steps to show it. Use a store of your own, such as `pnpm demo`,
never somebody else's shop, and leave out real customer details.

There is no paid bounty. Fixes go to the newest version, and [CHANGELOG.md](CHANGELOG.md) says when a store must update.

## In your own store
- Keep the admin behind Cloudflare Access. `pnpm go-live` helps you set it up, and the engine refuses requests without a valid sign-in.
- Secrets go to Cloudflare with `npx wrangler secret put`, never into a file that git keeps.
- A key that was ever committed or posted is no longer secret. Replace it at the company that gave it to you.
