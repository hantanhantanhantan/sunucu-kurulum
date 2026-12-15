-- ÖğrenciHaber V8.5 — reklam videoları artık 20 saniyeyle sınırlı değil.
-- Oynatıcı her videoyu kendi gerçek süresince oynatır ('ended'); bu kolon
-- yalnız bilgi amaçlı gerçek süreyi tutar. SQLite CHECK kısıtı ALTER ile
-- değiştirilemediği için tablo aynı kolon/sıra/kimliklerle yeniden kurulur.
-- Mevcut reklam sırası (position) ve aktif/pasif durumu aynen korunur.

CREATE TABLE ad_videos_v5 (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 20),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  video_url TEXT NOT NULL,
  video_name TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('video/mp4', 'video/webm')),
  size INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  duration_seconds REAL NOT NULL DEFAULT 20 CHECK (duration_seconds > 0 AND duration_seconds <= 3600),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO ad_videos_v5 (
  id, position, active, video_url, video_name, storage_key, content_type,
  size, duration_seconds, created_at, updated_at
)
SELECT
  id, position, active, video_url, video_name, storage_key, content_type,
  size, duration_seconds, created_at, updated_at
FROM ad_videos;

DROP TRIGGER IF EXISTS trg_ad_videos_max_20;
DROP INDEX IF EXISTS idx_ad_videos_position;
DROP TABLE ad_videos;
ALTER TABLE ad_videos_v5 RENAME TO ad_videos;

CREATE INDEX IF NOT EXISTS idx_ad_videos_position ON ad_videos(position, created_at);

CREATE TRIGGER IF NOT EXISTS trg_ad_videos_max_20
BEFORE INSERT ON ad_videos
WHEN (SELECT COUNT(*) FROM ad_videos) >= 20
BEGIN
  SELECT RAISE(ABORT, 'ad_playlist_limit');
END;
