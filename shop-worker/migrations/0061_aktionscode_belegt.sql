-- Aktionscodes mit "einmal" (AKTIONSCODES, z. B. THANKS19:19:einmal): je Code und
-- E-Mail-Adresse haelt nur eine Bestellung den Rabatt. Bisher zaehlten nur bezahlte
-- Bestellungen - zwei gleichzeitig offene bekamen beide den Rabatt.
-- adresse_hash: SHA-256 mit Pepper, keine Klartext-Adresse. Rein additiv; VOR dem
-- Worker einspielen.
CREATE TABLE IF NOT EXISTS aktionscode_belegt (
  code TEXT NOT NULL,
  adresse_hash TEXT NOT NULL,
  order_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (code, adresse_hash)
);
CREATE INDEX IF NOT EXISTS idx_aktionscode_belegt_order ON aktionscode_belegt(order_id);
