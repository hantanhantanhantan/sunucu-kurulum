-- ÖğrenciHaber — telefon reklamlarının ses modu (Merkez Kontrol'den yönetilir).
-- 'muted'       : her zaman sessiz, ses düğmesi gizli
-- 'user-toggle' : sessiz başlar, ziyaretçi düğmeyle açar (varsayılan, mevcut davranış)
-- 'on'          : sesli başlamayı dener; tarayıcı engellerse ilk tıklamada ses açılır
ALTER TABLE site_controls ADD COLUMN ad_sound_mode TEXT NOT NULL DEFAULT 'user-toggle';
