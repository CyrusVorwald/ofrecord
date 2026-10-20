-- Each Case's own token in its Case mailbox address, 64 random bits, so the address cannot be guessed
-- from the case number (static review SB-4; ADR 0014, section 7). A volatile default gives each
-- existing Case its own.
ALTER TABLE "cases" ADD COLUMN "mailbox_token" text DEFAULT substr(md5(gen_random_uuid()::text), 1, 16) NOT NULL;
