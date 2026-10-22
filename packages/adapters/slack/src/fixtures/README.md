Drafted, not recorded: no live workspace was used. Each `block_actions` payload is shaped from Slack's reference (docs.slack.dev/reference/interaction-payloads/block_actions-payload), with made-up ids: a press of a decision button, a press of Open in OfRecord, and one from a workspace in an Enterprise organization.

These are posts the platform sends to OfRecord. The live check (`pnpm --filter @ofrecord/adapter-slack test:live`) records only what the adapter asks, so it cannot record them. Recording one needs a deployment the platform can reach. Until then they stay drafted.
