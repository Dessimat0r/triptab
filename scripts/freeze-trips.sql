-- Isolated rehearsal only. Refuse old workers even if they never consult
-- the current format binding. The host D1 batch rolls back on abort.
CREATE TRIGGER rehearsal_freeze_insert BEFORE INSERT ON trips
BEGIN SELECT RAISE(ABORT, 'Trip writes paused'); END;
--> statement-breakpoint
CREATE TRIGGER rehearsal_freeze_update BEFORE UPDATE ON trips
BEGIN SELECT RAISE(ABORT, 'Trip writes paused'); END;
--> statement-breakpoint
CREATE TRIGGER rehearsal_freeze_delete BEFORE DELETE ON trips
BEGIN SELECT RAISE(ABORT, 'Trip writes paused'); END;
