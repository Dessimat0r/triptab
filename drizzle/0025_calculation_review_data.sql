ALTER TABLE `calculation_approvals` ADD `review_data` text;
--> statement-breakpoint
-- Only pending payloads need expiry work. Completed/stale votes remain as
-- metadata while the trip is retained; their review payloads do not.
CREATE INDEX calculation_reviews_expiry_idx ON calculation_approvals(approved_at) WHERE review_data IS NOT NULL;
--> statement-breakpoint
-- A revision change invalidates every old approval, whatever writer caused
-- it (including membership changes, expense deletion and recoverable bills).
CREATE TRIGGER calculation_reviews_stale AFTER UPDATE OF revision ON trips
WHEN OLD.revision <> NEW.revision
BEGIN
  UPDATE calculation_approvals SET review_data = NULL
  WHERE trip_id = NEW.id AND trip_revision <> NEW.revision AND review_data IS NOT NULL;
END;
--> statement-breakpoint
-- All permanent deletion paths, including expiry of a restorable bill,
-- remove approval rows in the same transaction as the trip itself.
CREATE TRIGGER calculation_reviews_delete AFTER DELETE ON trips
BEGIN
  DELETE FROM calculation_approvals WHERE trip_id = OLD.id;
END;
