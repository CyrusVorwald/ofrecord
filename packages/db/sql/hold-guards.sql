-- The hold guards belong to ofrecord_records, and only their triggers call them. Whoever creates a
-- trigger needs EXECUTE on its function, so the guards stay open to PUBLIC until their triggers
-- exist, and are closed here, inside the same transaction.
SET ROLE ofrecord_records;
REVOKE ALL ON FUNCTION context_items_hold_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION personal_notes_hold_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION unsent_texts_hold_delete() FROM PUBLIC;
REVOKE ALL ON FUNCTION unsent_texts_hold_update() FROM PUBLIC;
RESET ROLE;
