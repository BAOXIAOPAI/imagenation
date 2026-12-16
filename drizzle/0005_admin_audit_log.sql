CREATE TABLE `admin_audit_log` (
	`action` text NOT NULL,
	`actor_user_id` text,
	`created_at` integer NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`target_id` text,
	`target_type` text NOT NULL,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `admin_audit_created_idx` ON `admin_audit_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `admin_audit_actor_created_idx` ON `admin_audit_log` (`actor_user_id`,`created_at`);