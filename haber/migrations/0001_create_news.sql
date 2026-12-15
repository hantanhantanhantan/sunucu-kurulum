-- Öğrenci Haber → Öğrenci Kart "Haberler" gerçek yayın tablosu.
--
-- Bu migration BİR SEFERLİK, elle çalıştırılır — bu görev kapsamında
-- ÇALIŞTIRILMADI/deploy edilmedi:
--   wrangler d1 create ogrencikart-haberler
--   wrangler d1 execute ogrencikart-haberler --file=migrations/0001_create_news.sql
-- (uzak D1 için --remote eklenmeli)
--
-- news_id: Merkez Kontrol/ÖğrenciHaber tarafındaki haberin kendi (n.id)
-- kimliğidir. UNIQUE kısıtı, aynı haberin ikinci kez yayınlanmasını veritabanı
-- seviyesinde engeller (bkz. functions/api/news.js onRequestPost, "UNIQUE"
-- hatasını 409 "duplicate" olarak çevirir).

CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  news_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  category TEXT NOT NULL,
  image TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_news_published_at ON news (published_at DESC);
