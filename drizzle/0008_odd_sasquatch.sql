CREATE TABLE `invitation_batch` (
	`created_at` integer NOT NULL,
	`created_by` text,
	`id` text PRIMARY KEY NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`total_count` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "invitation_batch_total_count_check" CHECK("invitation_batch"."total_count" BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE INDEX `invitation_batch_created_idx` ON `invitation_batch` (`created_at`);--> statement-breakpoint
CREATE TABLE `invitation_code` (
	`batch_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`hint` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`reserved_until` integer,
	`reservation_id` text,
	`state` text DEFAULT 'unused' NOT NULL,
	`used_at` integer,
	`used_by` text,
	FOREIGN KEY (`batch_id`) REFERENCES `invitation_batch`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`used_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "invitation_code_state_check" CHECK("invitation_code"."state" IN ('unused', 'reserved', 'used', 'void')),
	CONSTRAINT "invitation_code_reservation_check" CHECK((("invitation_code"."state" = 'reserved' AND "invitation_code"."reservation_id" IS NOT NULL AND "invitation_code"."reserved_until" IS NOT NULL) OR ("invitation_code"."state" != 'reserved' AND "invitation_code"."reservation_id" IS NULL AND "invitation_code"."reserved_until" IS NULL))),
	CONSTRAINT "invitation_code_used_at_check" CHECK(("invitation_code"."state" = 'used') = ("invitation_code"."used_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `invitation_code_batch_state_idx` ON `invitation_code` (`batch_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_code_hash_unique` ON `invitation_code` (`code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `invitation_code_reservation_unique` ON `invitation_code` (`reservation_id`);