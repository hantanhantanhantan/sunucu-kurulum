#!/usr/bin/env bash
# Hantan site sunucusu kurulumu (Ubuntu 24.04 / 22.04). Root olarak bir kez çalıştırılır; tekrar çalıştırmak güvenlidir.
# Yaptıkları: güncellemeler, otomatik güvenlik güncellemesi, güvenlik duvarı, SSH sertleştirme, fail2ban,
# Caddy (otomatik HTTPS), Node.js, GitHub'dan YALNIZ OKUMA anahtarıyla otomatik site güncelleme (2 dk).
# Gizli bilgi içermez. Parola, jeton, anahtar istemez ve yazdırmaz (yalnız GitHub'a eklenecek GENEL anahtarı gösterir).
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Bu betik root olarak çalıştırılmalı (sudo bash kur.sh)."; exit 1; }
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || { echo "Yalnız Ubuntu desteklenir (bulunan: ${ID:-?})."; exit 1; }
KAYNAK="$(cd "$(dirname "$0")" && pwd)"
adim() { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }
export DEBIAN_FRONTEND=noninteractive

adim "1/9 Sistem güncelleniyor"
apt-get update -q
apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
apt-get install -y -q ca-certificates curl git ufw fail2ban unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https gnupg
# Node 22 LTS (haber servisi node:sqlite kullanır). Ubuntu'nun kendi paketi 18'dir.
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)' 2>/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh && bash /tmp/nodesource_setup.sh >/dev/null && rm -f /tmp/nodesource_setup.sh
fi
apt-get install -y -q nodejs
timedatectl set-timezone Europe/Istanbul || true

adim "2/9 Otomatik güvenlik güncellemeleri"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'C'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
C
sed -i 's#^//\?\s*Unattended-Upgrade::Automatic-Reboot .*#Unattended-Upgrade::Automatic-Reboot "true";#' /etc/apt/apt.conf.d/50unattended-upgrades || true
grep -q 'Automatic-Reboot-Time' /etc/apt/apt.conf.d/50unattended-upgrades || echo 'Unattended-Upgrade::Automatic-Reboot-Time "04:30";' >> /etc/apt/apt.conf.d/50unattended-upgrades

adim "3/9 SSH sertleştirme (root ve parola ile SSH girişi kapalı; İlkbyte web konsolu çalışmaya devam eder)"
install -d -m 755 /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/10-hantan.conf <<'C'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
X11Forwarding no
AllowAgentForwarding no
C
sshd -t && systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true

adim "4/9 Güvenlik duvarı (yalnız SSH, HTTP, HTTPS)"
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw limit 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

adim "5/9 fail2ban (deneme-yanılma saldırılarını engeller)"
cat > /etc/fail2ban/jail.d/hantan.conf <<'C'
[sshd]
enabled = true
maxretry = 4
bantime = 1h
findtime = 10m
C
systemctl enable --now fail2ban
systemctl restart fail2ban

adim "6/9 Caddy (web sunucusu + otomatik HTTPS sertifikası)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -y -q caddy
fi
install -d -m 755 /etc/caddy/siteler /var/log/caddy
chown caddy:caddy /var/log/caddy
cat > /etc/caddy/Caddyfile <<'C'
{
	email info@hantan.net
	servers {
		protocols h1 h2 h3
	}
}
# Her site kendi dosyasında: /etc/caddy/siteler/<ad>.caddy (güncelleyici yazar)
import /etc/caddy/siteler/*.caddy
C

adim "7/9 Yayın kullanıcısı ve klasörler"
id deploy >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/deploy --shell /usr/sbin/nologin deploy
# Merkez'den doğrudan yükleme için SSH kabuğu gerekir; anahtarlar 'restrict' + sabit komutla kilitli (aşağıda)
usermod -s /bin/bash deploy
install -d -m 755 -o deploy -g deploy /srv/siteler
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
chown -R deploy:deploy /etc/caddy/siteler
install -d -m 755 /etc/hantan /opt/hantan
install -m 644 "$KAYNAK/siteler.conf" /etc/hantan/siteler.conf
install -m 755 "$KAYNAK/guncelle.mjs" /opt/hantan/guncelle.mjs
# deploy kullanıcısı yalnız Caddy'yi doğrulayıp yeniden yükleyebilir; başka root yetkisi yok
cat > /etc/sudoers.d/hantan-deploy <<'C'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload caddy
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart hantan-haber
C
chmod 440 /etc/sudoers.d/hantan-deploy && visudo -cf /etc/sudoers.d/hantan-deploy >/dev/null
# GitHub'ın gerçek sunucu imzası (sahte sunucuya bağlanmayı engeller)
curl -fsSL https://api.github.com/meta | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const m=JSON.parse(s);(m.ssh_keys||[]).forEach(k=>console.log("github.com "+k))})' > /home/deploy/.ssh/known_hosts
chown deploy:deploy /home/deploy/.ssh/known_hosts; chmod 644 /home/deploy/.ssh/known_hosts

adim "8/9 Her site için GitHub yalnız okuma anahtarı"
grep -vE '^\s*(#|$)' /etc/hantan/siteler.conf | while IFS='|' read -r ad depo _; do
  ad="$(echo "$ad" | xargs)"; depo="$(echo "$depo" | xargs)"
  anahtar="/home/deploy/.ssh/deploy_$ad"
  [ -f "$anahtar" ] || sudo -u deploy ssh-keygen -q -t ed25519 -N '' -C "hantan-sunucu-$ad" -f "$anahtar"
  echo
  echo "  ► $depo deposuna eklenecek GENEL anahtar (Settings → Deploy keys → yalnız okuma):"
  echo "    $(cat "$anahtar.pub")"
done

adim "9/9 Otomatik güncelleme (2 dakikada bir)"
cat > /etc/systemd/system/hantan-guncelle.service <<'C'
[Unit]
Description=Hantan siteleri GitHub'dan guncelle
After=network-online.target
[Service]
Type=oneshot
User=deploy
Group=deploy
Environment=HANTAN_CADDY_RELOAD=1
ExecStart=/usr/bin/node /opt/hantan/guncelle.mjs
NoNewPrivileges=false
ProtectSystem=full
ReadWritePaths=/srv/siteler /etc/caddy/siteler /home/deploy
PrivateTmp=true
TimeoutStartSec=15min
C
cat > /etc/systemd/system/hantan-guncelle.timer <<'C'
[Unit]
Description=Hantan siteleri 2 dakikada bir guncelle
[Timer]
OnBootSec=1min
OnUnitActiveSec=2min
Persistent=true
[Install]
WantedBy=timers.target
C
systemctl daemon-reload
systemctl enable --now caddy
# Yayın artık Merkez'den doğrudan (sudo hantan durum ile izlenir). GitHub yalnız yedek: otomatik çekme KAPALI,
# yoksa GitHub'daki eski sürüm canlıdaki yeni sürümün üstüne yazılırdı.
systemctl disable --now hantan-guncelle.timer 2>/dev/null || true

# Merkez yükleme alıcısı: arşivi açar, bağlantıları siler, yayına alır (yalnız deploy kullanıcısı, yalnız site klasörü)
cat > /usr/local/bin/hantan-al <<'C'
#!/bin/bash
set -euo pipefail
site="${1:?site adi}"; [[ "$site" =~ ^[a-z0-9-]+$ ]] || { echo "gecersiz site"; exit 2; }
kok="/srv/siteler/$site/surumler"; mkdir -p "$kok"
is=$(mktemp -d "$kok/.yukleme-XXXXXX"); trap 'rm -rf "$is"' EXIT
head -c 314572800 | tar -xzf - -C "$is" --no-same-owner --no-same-permissions
find "$is" -type l -delete
# Eski kopya/yedek dosyaları yayına girmez (Merkez de göndermez; burası ikinci kilit)
find "$is" -type f \( -name '*.bak*' -o -name '*oncesi*' -o -name '*.orig' -o -name '*.old' -o -name '*.zip' -o -name '*.tar' -o -name '*.tar.gz' -o -name '*.tgz' -o -name '*.rar' -o -name '*.7z' \) -delete
# Haber sitesi: Pages Functions kodu functions/ olarak gelir → sunucu servisi _functions/ okur (Caddy ikisini de 404 yapar)
if [ "$site" = "ogrencikart-web" ]; then
  if [ -d "$is/functions" ] && [ ! -e "$is/_functions" ]; then mv "$is/functions" "$is/_functions"; fi
  rm -rf "$is/dist" "$is/tools" "$is/docs"
fi
chmod -R u+rwX,go+rX,go-w "$is"
set +e
HANTAN_CADDY_RELOAD=1 /usr/bin/node /opt/hantan/guncelle.mjs --yerel "$site" "$is" 2>&1 | tee >(logger -t hantan-al)
rc=${PIPESTATUS[0]}
# Haber sitesi yayınlandıysa sunucu kodu (_functions) yenilensin
if [ "$rc" -eq 0 ] && [ "$site" = "ogrencikart-web" ]; then sudo -n /usr/bin/systemctl restart hantan-haber || true; fi
exit "$rc"
C
chmod 755 /usr/local/bin/hantan-al
# Merkez bilgisayarının GENEL anahtarları (depoda: yayin-anahtarlari/<site>.pub). Yalnız hantan-al çalıştırabilir.
: > /home/deploy/.ssh/authorized_keys
# Aynı bilgisayar anahtarı birden çok siteye yayın yapabilir: anahtar başına İZİNLİ site listesi kapıda denetlenir
# (istemci "hantan-al <site>" ister; listede olmayan site reddedilir).
declare -A IZIN=()
for pub in "$KAYNAK"/yayin-anahtarlari/*.pub; do
  [ -f "$pub" ] || continue
  site="$(basename "$pub" .pub)"
  if [ "$site" = "haber-yonetim" ]; then
    while read -r k; do case "$k" in ssh-ed25519\ *) kk="$(echo "$k" | awk '{print $1" "$2}')"; IZIN["$kk"]="${IZIN["$kk"]:+${IZIN["$kk"]},}haber-yonetim" ;; esac; done < "$pub"
    continue
  fi
  if [ "$site" = "anket-yonetim" ]; then
    while read -r k; do case "$k" in ssh-ed25519\ *) echo "restrict,command=\"/usr/local/bin/anket-yonetim\" $k" >> /home/deploy/.ssh/authorized_keys ;; esac; done < "$pub"
    continue
  fi
  grep -qE "^\s*$site\s*\|" /etc/hantan/siteler.conf || continue
  while read -r k; do
    case "$k" in ssh-ed25519\ *) kk="$(echo "$k" | awk '{print $1" "$2}')"; IZIN["$kk"]="${IZIN["$kk"]:+${IZIN["$kk"]},}$site" ;; esac
  done < "$pub"
done
for kk in "${!IZIN[@]}"; do
  echo "restrict,command=\"/usr/local/bin/hantan-kapi ${IZIN[$kk]}\" $kk" >> /home/deploy/.ssh/authorized_keys
done
cat > /usr/local/bin/hantan-kapi <<'C'
#!/bin/bash
# İzinli siteler: $1 (virgüllü). İstenen: SSH_ORIGINAL_COMMAND = "hantan-al <site>"
set -euo pipefail
read -r komut site fazla <<< "${SSH_ORIGINAL_COMMAND:-}"
if [ "$komut" = "haber-yonetim" ] && [ -z "${site:-}" ]; then
  case ",$1," in *",haber-yonetim,"*) exec /usr/local/bin/haber-yonetim ;; *) echo "bu anahtar haber yonetimi icin yetkili degil" >&2; exit 3 ;; esac
fi
[ "$komut" = "hantan-al" ] && [ -z "${fazla:-}" ] && [[ "$site" =~ ^[a-z0-9-]+$ ]] || { echo "gecersiz istek" >&2; exit 2; }
case ",$1," in *",$site,"*) exec /usr/local/bin/hantan-al "$site" ;; *) echo "bu anahtar $site icin yetkili degil" >&2; exit 3 ;; esac
C
chmod 755 /usr/local/bin/hantan-kapi
chown deploy:deploy /home/deploy/.ssh/authorized_keys; chmod 600 /home/deploy/.ssh/authorized_keys

# ÖğrenciKart anket servisi (Cloudflare anket worker'ının Türkiye karşılığı). Veri yalnız bu sunucuda.
id anket >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin anket
install -d -m 700 -o anket -g anket /var/lib/hantan-anket
install -m 644 "$KAYNAK/anket/anket-servis.mjs" /opt/hantan/anket-servis.mjs
cat > /etc/systemd/system/hantan-anket.service <<'C'
[Unit]
Description=OgrenciKart anket servisi (yalniz 127.0.0.1)
After=network.target
[Service]
User=anket
Group=anket
ExecStart=/usr/bin/node /opt/hantan/anket-servis.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/hantan-anket
[Install]
WantedBy=multi-user.target
C
systemctl daemon-reload
systemctl enable hantan-anket.service >/dev/null 2>&1
systemctl restart hantan-anket.service
# Anket paneli sonuçları yalnız bu betikle (kilitli SSH anahtarı) okur; yönetim portu internete kapalı.
cat > /usr/local/bin/anket-yonetim <<'C'
#!/bin/bash
head -c 2097152 | curl -s --max-time 60 -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:8602/yonetim
C
chmod 755 /usr/local/bin/anket-yonetim

# Öğrenci Haber servisi (web.ogrencikart.net): sitenin kendi functions/ kodu + SQLite + disk. Veri yalnız bu sunucuda.
id haber >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin haber
install -d -m 700 -o haber -g haber /var/lib/hantan-haber
install -d -m 755 /opt/hantan/haber /opt/hantan/haber/migrations
install -m 644 "$KAYNAK/haber/haber-servis.mjs" "$KAYNAK/haber/haber-yonetim.mjs" "$KAYNAK/haber/ilk-haberler.json" /opt/hantan/haber/
install -m 644 "$KAYNAK"/haber/migrations/*.sql /opt/hantan/haber/migrations/
cat > /etc/systemd/system/hantan-haber.service <<'C'
[Unit]
Description=Ogrenci Haber servisi (yalniz 127.0.0.1)
After=network.target
ConditionPathExists=/srv/siteler/ogrencikart-web/current/_functions
[Service]
User=haber
Group=haber
ExecStart=/usr/bin/node --no-warnings /opt/hantan/haber/haber-servis.mjs --kok=/srv/siteler/ogrencikart-web/current
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/hantan-haber
[Install]
WantedBy=multi-user.target
C
systemctl daemon-reload
systemctl enable hantan-haber.service >/dev/null 2>&1
systemctl restart hantan-haber.service || true
printf '#!/bin/bash\nexec /usr/bin/node /opt/hantan/haber/haber-yonetim.mjs\n' > /usr/local/bin/haber-yonetim
chmod 755 /usr/local/bin/haber-yonetim

# Siteye özel sunucu kuralları (depoda ozel/<site>.caddy); olmayan siteler için boş dosya
install -d -m 755 /etc/hantan/ozel
while IFS='|' read -r ad _; do
  ad="$(echo "$ad" | xargs)"; [[ "$ad" =~ ^[a-z0-9-]+$ ]] || continue
  if [ -f "$KAYNAK/ozel/$ad.caddy" ]; then install -m 644 "$KAYNAK/ozel/$ad.caddy" "/etc/hantan/ozel/$ad.caddy"; else [ -f "/etc/hantan/ozel/$ad.caddy" ] || echo "# yok" > "/etc/hantan/ozel/$ad.caddy"; fi
done < <(grep -vE '^\s*(#|$)' /etc/hantan/siteler.conf)

# siteler.conf alan adı değişikliklerini yayındaki sürümlere uygula (dosya yayınlamadan)
# Henüz hiç yüklenmemiş site (ör. Instagram görsel adresi): boş bir başlangıç sayfası yayınla ki
# alan adı Caddy'de tanımlansın ve HTTPS sertifikası şimdiden alınsın (ilk gerçek yüklemede değişir).
grep -vE '^\s*(#|$)' "$KAYNAK/siteler.conf" | while IFS='|' read -r ad _; do
  ad="$(echo "$ad" | xargs)"; [ -n "$ad" ] || continue
  if [ ! -e "/srv/siteler/$ad/current" ]; then
    sudo -u deploy mkdir -p "/srv/siteler/$ad/surumler"
    bos="$(sudo -u deploy mktemp -d "/srv/siteler/$ad/surumler/.baslangic-XXXXXX")"
    chmod 755 "$bos"
    printf '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>%s</title><body></body>\n' "$ad" | sudo -u deploy tee "$bos/index.html" >/dev/null
    chmod 644 "$bos/index.html"
    sudo -u deploy HANTAN_CADDY_RELOAD=1 /usr/bin/node /opt/hantan/guncelle.mjs --yerel "$ad" "$bos" || echo "UYARI: $ad başlangıç sayfası yayınlanamadı"
    rm -rf "$bos"
  fi
done
# Caddy (ayrı kullanıcı) yayın klasörlerini okuyabilmeli: site/sürüm klasörleri herkese okunur, yazılamaz
chmod go+rx /srv/siteler 2>/dev/null || true
for d in /srv/siteler/*/ /srv/siteler/*/surumler/; do [ -d "$d" ] && chmod go+rx,go-w "$d"; done || true
for d in /srv/siteler/*/surumler/*/; do [ -d "$d" ] && chmod -R go+rX,go-w "$d"; done || true
sudo -u deploy HANTAN_CADDY_RELOAD=1 /usr/bin/node /opt/hantan/guncelle.mjs --esitle || echo "UYARI: alan adı eşitlemesi hata verdi (sudo hantan durum)"
echo "$KAYNAK" > /etc/hantan/kaynak

# Konsolda özel işaret yazmak zor olduğu için yalnız harfli yardımcı komut: sudo hantan durum|calistir|guncelle
cat > /usr/local/bin/hantan <<'C'
#!/usr/bin/env bash
[ "$(id -u)" -eq 0 ] || { echo "sudo hantan ... seklinde calistirin"; exit 1; }
K="$(cat /etc/hantan/kaynak 2>/dev/null || echo /opt/k)"
case "${1:-durum}" in
  durum)    systemctl is-active caddy; journalctl -t hantan-al -u hantan-guncelle -n 25 --no-pager; ls -1t /srv/siteler/*/surumler | head -12 ;;
  githubdan) echo "DIKKAT: canlidaki surum GitHub'daki surumle degisir"; systemctl start hantan-guncelle.service; journalctl -u hantan-guncelle -n 15 --no-pager ;;
  guncelle) git -C "$K" pull --ff-only && bash "$K/kur.sh" ;;
  *)        echo "kullanim: sudo hantan durum | guncelle | githubdan" ;;
esac
C
chmod 755 /usr/local/bin/hantan
systemctl reload caddy || true

echo
echo "KURULUM TAMAM. Yayin Merkez'den dogrudan. Durum: sudo hantan durum"
