CREATE TABLE `receipt_inventory` (
	`id` integer PRIMARY KEY NOT NULL,
	`cursor` text NOT NULL,
	`generation` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `receipt_upload_leases` (
	`receipt_id` text PRIMARY KEY NOT NULL,
	`until` text NOT NULL,
	FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `receipt_upload_leases_due_idx` ON `receipt_upload_leases` (`until`,`receipt_id`);--> statement-breakpoint
CREATE TABLE `receipt_upload_retirements` (
	`receipt_id` text PRIMARY KEY NOT NULL,
	`start_sequence` integer NOT NULL
);

--> statement-breakpoint
-- The server-generated receipt UUID is also the upload attempt ID. Give all
-- pre-deploy pending writers a fresh full day, never infer age from legacy dates.
INSERT INTO receipt_upload_leases (receipt_id, until)
SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ','now','+24 hours') FROM receipts WHERE state='pending';
--> statement-breakpoint
INSERT INTO receipt_inventory (id, cursor, generation) VALUES (1,'',0);
--> statement-breakpoint
CREATE TRIGGER receipt_upload_start AFTER INSERT ON receipts WHEN NEW.state='pending'
BEGIN
  INSERT INTO receipt_upload_leases (receipt_id, until)
  VALUES (NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ','now','+24 hours'));
END;
--> statement-breakpoint
CREATE TRIGGER receipt_upload_finish AFTER UPDATE OF state ON receipts
WHEN OLD.state='pending' AND NEW.state!='pending'
BEGIN
  DELETE FROM receipt_upload_leases WHERE receipt_id=OLD.id;
END;
--> statement-breakpoint
-- Every deletion path (including account/trip removal and a lost response
-- after an ambiguous put) retains proof of an interrupted attempt. No account
-- or object key is copied. A successfully activated upload is not a candidate.
CREATE TRIGGER receipt_upload_retire BEFORE DELETE ON receipts
WHEN OLD.state IN ('pending','deleting')
BEGIN
  INSERT OR IGNORE INTO receipt_upload_retirements(receipt_id,start_sequence)
  SELECT OLD.id,e.sequence FROM activity_events e
  WHERE e.trip_id=OLD.trip_id AND e.entity_type='receipt' AND e.entity_id=OLD.id
    AND e.action='create' AND json_extract(e.after_data,'$.state')='pending'
    AND json_extract(e.after_data,'$.reason')='upload-started'
    AND json_extract(e.after_data,'$.uploaderId')=OLD.owner
    AND NOT EXISTS (SELECT 1 FROM activity_events completed
      WHERE completed.trip_id=OLD.trip_id AND completed.entity_type='receipt' AND completed.entity_id=OLD.id
        AND json_extract(completed.after_data,'$.state')='active')
  ORDER BY e.sequence DESC LIMIT 1;
END;
--> statement-breakpoint
-- A delayed writer or retry must not reclaim a key selected for R2 deletion.
CREATE TRIGGER receipt_upload_no_reuse BEFORE INSERT ON receipts
WHEN EXISTS (SELECT 1 FROM receipt_upload_retirements WHERE receipt_id=NEW.id)
BEGIN
  SELECT RAISE(ABORT,'Upload attempt already retired');
END;
