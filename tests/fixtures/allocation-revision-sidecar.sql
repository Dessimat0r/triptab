-- Isolated D1 prototype. This file is deliberately outside drizzle/ and is
-- loaded only by the allocation dual-write tests.
CREATE TABLE allocation_revision_events (
  trip_id TEXT NOT NULL REFERENCES trips(id),
  expense_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  sha256 TEXT,
  content TEXT,
  PRIMARY KEY (trip_id, expense_id, revision),
  CHECK ((sha256 IS NULL AND content IS NULL) OR
    (sha256 IS NOT NULL AND content IS NOT NULL AND length(sha256) = 64
      AND json_extract(content, '$.tripId') IS trip_id
      AND json_extract(content, '$.expenseId') IS expense_id
      AND json_extract(content, '$.revision') IS revision))
) STRICT;
--> statement-breakpoint
CREATE TRIGGER allocation_revision_in_order BEFORE INSERT ON allocation_revision_events
WHEN NEW.revision <> COALESCE(
  (SELECT MAX(revision) FROM allocation_revision_events
    WHERE trip_id = NEW.trip_id AND expense_id = NEW.expense_id), 0) + 1
BEGIN
  SELECT RAISE(ABORT, 'allocation revision conflict');
END;
--> statement-breakpoint
CREATE TRIGGER allocation_revision_immutable_update BEFORE UPDATE ON allocation_revision_events
BEGIN
  SELECT RAISE(ABORT, 'allocation revision is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER allocation_revision_immutable_delete BEFORE DELETE ON allocation_revision_events
BEGIN
  SELECT RAISE(ABORT, 'allocation revision is immutable');
END;
--> statement-breakpoint
CREATE VIEW latest_allocation_revision AS
SELECT event.trip_id, event.expense_id, event.revision, event.sha256, event.content
FROM allocation_revision_events event WHERE event.revision = (
  SELECT MAX(revision) FROM allocation_revision_events
  WHERE trip_id = event.trip_id AND expense_id = event.expense_id
);
