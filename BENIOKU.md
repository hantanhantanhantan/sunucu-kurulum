# Hantan site sunucusu — kurulum

Gizli bilgi içermez. Parola, jeton ya da özel anahtar bu depoda yoktur ve olmamalıdır.

## Ne kurar
- Ubuntu güncellemeleri + otomatik güvenlik güncellemesi (gerekirse 04:30'da yeniden başlatma)
- Güvenlik duvarı: yalnız 22 (SSH, hız sınırlı), 80, 443
- SSH: root ve parola ile giriş kapalı (yalnız anahtar). İlkbyte web konsolu etkilenmez.
- fail2ban: deneme-yanılma saldırılarını engeller
- Caddy: web sunucusu, otomatik HTTPS sertifikası (Let's Encrypt), sitenin `_headers` güvenlik başlıkları
- `deploy` kullanıcısı: her site için GitHub'da **yalnız okuma** yetkili ayrı anahtar
- 2 dakikada bir: GitHub'da yeni sürüm varsa çek → derle → sorunsuzsa tek hamlede yayına al (hata olursa eski sürüm yayında kalır, son 5 sürüm saklanır)

## Kullanım (sunucuda, root)
```
git clone https://github.com/hantanhantanhantan/sunucu-kurulum.git /root/sunucu-kurulum
bash /root/sunucu-kurulum/kur.sh
```
Betiğin yazdığı GENEL anahtarı ilgili deponun Settings → Deploy keys bölümüne "yalnız okuma" olarak ekleyin, sonra:
```
systemctl start hantan-guncelle.service
journalctl -u hantan-guncelle -n 20 --no-pager
```

## Siteler
`siteler.conf`: ad | depo | derleme komutu | yayın klasörü | alan adları.
Alan adı eklemeden önce DNS kaydı sunucunun IP'sine yönlendirilmelidir (HTTPS sertifikası için).

## Merkez'den doğrudan yayın (14.12.2026'dan beri)
- Yayın: Merkez → "Yayınla" → build → `dist` tar.gz olarak SSH ile `deploy@sunucu` → `hantan-al <site>` → anında yayında.
- `yayin-anahtarlari/<site>.pub`: Merkez bilgisayarının GENEL anahtarı. Sunucuda `restrict,command="hantan-al <site>"` ile kilitli:
  kabuk açamaz, port yönlendiremez, yalnız o sitenin klasörüne paket yükleyebilir.
- GitHub yalnız yedek; sunucunun GitHub'dan otomatik çekmesi KAPALI (`sudo hantan githubdan` ile elle çekilebilir — canlıyı GitHub sürümüyle değiştirir).
