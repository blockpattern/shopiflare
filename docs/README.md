# Shopiflare docs

| Read | For |
|---|---|
| [themes.md](themes.md) | How the design of a store works, and writing a theme |
| [custom-code.md](../packages/api/admin/public/guides/custom-code.md) | The prompt for having a design coded by a coding assistant |
| [addons.md](addons.md) | Installing and writing add-ons |
| [onboarding.md](onboarding.md) | The setup guide a new owner sees |
| [admin-information-architecture.md](admin-information-architecture.md), [admin-ui-patterns.md](admin-ui-patterns.md) | Where things are in the admin, and how its screens are built |
| [api-admin-catalogue.md](api-admin-catalogue.md), [api-admin-operations.md](api-admin-operations.md), [api-admin-analytics.md](api-admin-analytics.md) | The admin's API |
| [accounts.md](accounts.md) | Customer accounts: turning them on, privacy text, how they are protected |

| [backups.md](backups.md) | Backups, restoring one, and taking the database back in time |
| [email.md](email.md), [merchant-center.md](merchant-center.md) | Emails, and Google Shopping |
| [admin-test-report.md](admin-test-report.md) | What was tested in a browser, and what was not |

The other files are notes on why a part works the way it does ([analytics-plan.md](analytics-plan.md), [dsers-plan.md](dsers-plan.md),
[dsers-surfacing-plan.md](dsers-surfacing-plan.md)) and what is still to be checked against a vendor or a real run ([verify.md](verify.md)).

## First admin user (run once, after the D1 database exists)
Admin access needs two things: a Cloudflare Access policy that lets you in, and a row in `staff`. The Worker refuses
anyone who is not in `staff`, even with a valid Access login. Replace the email with yours:

```
npx wrangler d1 execute DB --remote --command "INSERT INTO staff (brand_id, email, role) VALUES (1, 'you@example.com', 'owner')"
```
