ALTER TABLE `user` ADD `user_pool` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `user` ADD `external_email` text;--> statement-breakpoint
ALTER TABLE `user` ADD `external_username` text;--> statement-breakpoint
ALTER TABLE `user` ADD `zenshi_checked_at` integer;--> statement-breakpoint
CREATE INDEX `user_pool_created_idx` ON `user` (`user_pool`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `account_provider_account_unique` ON `account` (`provider_id`,`account_id`) WHERE `provider_id` <> 'credential';
