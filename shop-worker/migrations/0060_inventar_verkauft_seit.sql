-- Seit wann D1 ein Stueck als verkauft kennt (inventory.catalog_status SOLD).
-- Kasse, Miete und Mietpaket uebernehmen den Katalogstatus ueber
-- ensureInventory (worker.js). Ein vor einem Verkauf gelesener Katalogstand
-- ("AVAILABLE") setzte ein gerade verkauftes Stueck dort wieder frei - die
-- Kasse bekam die Reservierung (Fuzzing 28.11.2026). Seit dieser Migration
-- bleibt SOLD stehen, bis ein Katalogstand kommt, der mindestens
-- VERKAUFT_VORRANG_MS nach catalog_sold_at gelesen wurde.
--
-- Rein additiv; vor dem Worker anwenden (er schreibt die Spalte). Bestehende
-- SOLD-Zeilen bekommen ihren letzten Stand (updated_at) als Zeitpunkt - meist
-- laengst aelter als die Frist, ein laengst wieder freigegebenes Stueck ist
-- dann sofort wieder kaufbar.
ALTER TABLE inventory ADD COLUMN catalog_sold_at TEXT;
UPDATE inventory SET catalog_sold_at=updated_at WHERE catalog_status='SOLD';
