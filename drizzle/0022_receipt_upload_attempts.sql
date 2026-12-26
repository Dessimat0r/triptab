-- Keeps a bounded replay record even after receipt/orphan cleanup removes the live image.
CREATE TABLE `receipt_upload_attempts` (
	`owner` text NOT NULL,
	`attempt_key` text NOT NULL,
	`receipt_id` text NOT NULL,
	`trip_id` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`expires_at` integer NOT NULL,
	PRIMARY KEY(`owner`, `attempt_key`),
	FOREIGN KEY (`owner`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `receipt_upload_attempts_expiry_idx` ON `receipt_upload_attempts` (`expires_at`);
