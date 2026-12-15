-- ÖğrenciHaber V38 — web arşiv durumları ve minimal admin işlem kaydı.
-- BU DOSYA OTOMATİK ÇALIŞTIRILMAZ. Canlı deploy öncesi ayrıca onayla uygulanmalıdır.
--
-- Mevcut yayın hattı değişmez. Yeni haberler varsayılan olarak "published" gelir.
-- Admin yalnız durum değiştirir: published / archived / removed.

ALTER TABLE news ADD COLUMN status TEXT NOT NULL DEFAULT 'published'
  CHECK (status IN ('published', 'archived', 'removed'));

ALTER TABLE news ADD COLUMN updated_at TEXT;

UPDATE news
   SET updated_at = COALESCE(updated_at, created_at)
 WHERE updated_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_news_status_published
  ON news (status, published_at DESC);

CREATE TABLE IF NOT EXISTS news_admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  news_id TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_news_admin_audit_news
  ON news_admin_audit (news_id, created_at DESC);
