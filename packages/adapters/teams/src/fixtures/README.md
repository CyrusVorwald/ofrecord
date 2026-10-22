Drafted, not recorded: no live tenant was used. Each activity is shaped from Microsoft's Teams and Bot Framework documentation and the activity models of Microsoft's Teams SDK (`microsoft/teams.ts`, `packages/api`), with made-up ids:

- `invoke-action.json` and `invoke-refresh.json`: an `adaptiveCard/action` invoke.
- `installation-update.json`: an `installationUpdate`.
- `message.json`: a `message` activity.
- `webchat-action.json`: the same press as Web Chat's client sends it.

These are posts the platform sends to OfRecord. The live check (`pnpm --filter @ofrecord/adapter-teams test:live`) records only what the adapter asks, so it cannot record them. Recording one needs a deployment the platform can reach. Until then they stay drafted.
