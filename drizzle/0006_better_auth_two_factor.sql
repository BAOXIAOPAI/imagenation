CREATE TABLE `two_factor` (
	`backup_codes` text NOT NULL,
	`created_at` integer NOT NULL,
	`failed_verification_count` integer DEFAULT 0 NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`locked_until` integer,
	`secret` text NOT NULL,
	`updated_at` integer NOT NULL,
	`user_id` text NOT NULL,
	`verified` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `two_factor_user_id_unique` ON `two_factor` (`user_id`);--> statement-breakpoint
CREATE INDEX `two_factor_locked_until_idx` ON `two_factor` (`locked_until`);--> statement-breakpoint
ALTER TABLE `user` ADD `two_factor_enabled` integer DEFAULT false NOT NULL;