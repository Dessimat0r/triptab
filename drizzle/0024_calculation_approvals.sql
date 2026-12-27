CREATE TABLE `calculation_approvals` (
	`trip_id` text NOT NULL,
	`trip_revision` integer NOT NULL,
	`expense_id` text NOT NULL,
	`proposal` text NOT NULL,
	`member_id` text NOT NULL,
	`account_id` text NOT NULL,
	`approved_at` text NOT NULL,
	PRIMARY KEY(`trip_id`, `trip_revision`, `expense_id`, `proposal`, `member_id`, `account_id`)
);
