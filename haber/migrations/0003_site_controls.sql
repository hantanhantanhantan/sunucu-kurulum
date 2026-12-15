-- ÖğrenciHaber reklam, temel SEO ve ham sayfa görüntülenmesi yönetimi.
-- Yalnızca ogrenci-haber.html SEO alanını ve tek aktif reklam videosunu kapsar.

CREATE TABLE IF NOT EXISTS site_controls (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seo_title TEXT NOT NULL,
  seo_description TEXT NOT NULL,
  og_title TEXT NOT NULL,
  og_description TEXT NOT NULL,
  og_image_url TEXT NOT NULL DEFAULT '',
  search_visible INTEGER NOT NULL DEFAULT 1 CHECK (search_visible IN (0, 1)),
  ad_video_active INTEGER NOT NULL DEFAULT 1 CHECK (ad_video_active IN (0, 1)),
  ad_video_url TEXT NOT NULL DEFAULT 'assets/ads/reklam.mp4',
  ad_video_name TEXT NOT NULL DEFAULT 'reklam.mp4',
  ad_video_storage_key TEXT NOT NULL DEFAULT '',
  ad_video_content_type TEXT NOT NULL DEFAULT 'video/mp4',
  ad_video_size INTEGER NOT NULL DEFAULT 0,
  ad_video_updated_at TEXT,
  social_image_storage_key TEXT NOT NULL DEFAULT '',
  social_image_content_type TEXT NOT NULL DEFAULT '',
  social_image_size INTEGER NOT NULL DEFAULT 0,
  social_image_updated_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO site_controls (
  id, seo_title, seo_description, og_title, og_description, og_image_url
) VALUES (
  1,
  'Öğrenci Haber | Öğrenci Kart',
  'Öğrenci Haber; şehir, kampüs, burs, iş, staj ve öğrenci gündeminden seçili gelişmeleri Öğrenci Kart çatısı altında sunar.',
  'Öğrenci Haber | Öğrenci Kart',
  'Şehir, kampüs, burs, iş, staj ve öğrenci gündeminden seçili gelişmeler.',
  'assets/images/ogrenci-kart-logo.png'
);

CREATE TABLE IF NOT EXISTS page_views_daily (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'page' CHECK (content_type IN ('page', 'news')),
  content_id TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL CHECK (device IN ('mobile', 'desktop')),
  views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
  PRIMARY KEY (day, path, content_type, content_id, device)
);

CREATE INDEX IF NOT EXISTS idx_page_views_daily_day ON page_views_daily(day);
CREATE INDEX IF NOT EXISTS idx_page_views_daily_content ON page_views_daily(content_type, content_id, day);
