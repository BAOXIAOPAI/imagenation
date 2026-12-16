CREATE INDEX user_created_idx ON user(created_at);
--> statement-breakpoint
CREATE INDEX generation_created_idx ON generation(created_at);
--> statement-breakpoint
CREATE INDEX generation_completed_idx ON generation(completed_at);
--> statement-breakpoint
CREATE INDEX redeem_code_redeemed_idx ON redeem_code(redeemed_at);
--> statement-breakpoint
CREATE INDEX credit_entry_created_idx ON credit_entry(created_at);
