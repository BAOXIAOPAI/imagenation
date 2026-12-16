CREATE TABLE image_reservation (
  generation_id TEXT PRIMARY KEY NOT NULL,
  object_key TEXT UNIQUE NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0)
);
--> statement-breakpoint
CREATE TABLE image_storage (
  id INTEGER PRIMARY KEY CHECK(id=1),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes>=0)
);
--> statement-breakpoint
INSERT INTO image_storage(id) VALUES(1);
--> statement-breakpoint
CREATE TRIGGER image_reservation_insert
AFTER INSERT ON image_reservation
BEGIN
  UPDATE image_storage SET used_bytes=used_bytes+NEW.bytes WHERE id=1;
END;
--> statement-breakpoint
CREATE TRIGGER image_reservation_update
AFTER UPDATE OF bytes ON image_reservation
BEGIN
  UPDATE image_storage SET used_bytes=used_bytes+NEW.bytes-OLD.bytes WHERE id=1;
END;
--> statement-breakpoint
CREATE TRIGGER image_reservation_delete
AFTER DELETE ON image_reservation
BEGIN
  UPDATE image_storage SET used_bytes=used_bytes-OLD.bytes WHERE id=1;
END;
