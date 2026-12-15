-- ÖğrenciHaber V8.2 — en fazla 20 videoluk sıralı reklam oynatma listesi.
-- Mevcut tek reklam kaydı ilk sıraya taşınır; eski kolonlar geri dönüş için korunur.

CREATE TABLE IF NOT EXISTS ad_videos (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 20),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  video_url TEXT NOT NULL,
  video_name TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('video/mp4', 'video/webm')),
  size INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
  duration_seconds REAL NOT NULL DEFAULT 20 CHECK (duration_seconds > 0 AND duration_seconds <= 20),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ad_videos_position ON ad_videos(position, created_at);

CREATE TRIGGER IF NOT EXISTS trg_ad_videos_max_20
BEFORE INSERT ON ad_videos
WHEN (SELECT COUNT(*) FROM ad_videos) >= 20
BEGIN
  SELECT RAISE(ABORT, 'ad_playlist_limit');
END;

INSERT OR IGNORE INTO ad_videos (
  id, position, active, video_url, video_name, storage_key, content_type,
  size, duration_seconds, created_at, updated_at
)
SELECT
  'ad-legacy-001', 1, ad_video_active, ad_video_url, ad_video_name,
  ad_video_storage_key, COALESCE(NULLIF(ad_video_content_type, ''), 'video/mp4'),
  ad_video_size, 20, COALESCE(ad_video_updated_at, datetime('now')),
  COALESCE(ad_video_updated_at, datetime('now'))
FROM site_controls
WHERE id = 1 AND TRIM(ad_video_url) <> '';
