-- Package 1.8 (review finding 1): record mailbox ownership separately from
-- email_verified_at, which setPassword also fills from a provider's claim.
-- Deliberately no backfill: older timestamps have uncertain provenance and
-- must not satisfy an address-restricted invitation. Holders can confirm again
-- by opening a fresh link. Additive and nullable; older code ignores it.
ALTER TABLE `auth_credentials` ADD `mailbox_verified_at` text;
