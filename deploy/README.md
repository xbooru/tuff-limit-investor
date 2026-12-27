# Lava VPS deploy kit

Target: Ubuntu 24.04 LTS, Node 24 LTS, nginx, Let's Encrypt, systemd. All commands are for the VPS owner; no secrets belong in this repository.

## 1. Prepare the server (as root)

```bash
# During initial access only; then add the public key from ~/.ssh/lava_vps_ed25519.pub to /home/lava/.ssh/authorized_keys.
adduser --system --group --home /srv/lava --shell /bin/bash lava
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw enable
apt-get update && apt-get install -y nginx certbot python3-certbot-nginx curl sqlite3 rclone
# Install Node 24 LTS (for example via NodeSource). Verify: node -v >= v24
```

## 2. Layout and permissions

```bash
install -d -o lava -g lava -m 755 /srv/lava/www /srv/lava/server /srv/lava/deploy
install -d -o lava -g lava -m 700 /srv/lava/private /var/lib/lava /var/backups/lava
install -d -o root -g lava -m 750 /etc/lava
```

Copy from the release branch (on your workstation):

```bash
# static PWA build
rsync -av --delete dist/ root@SERVER:/srv/lava/www/
# API server
rsync -av server/payments.mjs server/public/ root@SERVER:/srv/lava/server/
# deploy files
rsync -av deploy/ root@SERVER:/srv/lava/deploy/
```

The paid archive is placed **outside** webroot by the owner; never in `dist/`, `public/` or git:

```bash
install -o lava -g lava -m 600 video-player-1.0.0/video-player.zip /srv/lava/private/video-player.zip
```

Generate the license signing key on the server (private key never leaves it):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out /etc/lava/license-private.pem
chown root:lava /etc/lava/license-private.pem && chmod 640 /etc/lava/license-private.pem
# Keep an encrypted offline backup of this key. Losing it invalidates all issued licenses.
```

## 3. Environment

```bash
cp deploy/payments.env.example /etc/lava/payments.env
# edit: domain, ADMIN_TOKEN (long random), YOOKASSA_SHOP_ID/SECRET_KEY, paths, price after approval
chown root:lava /etc/lava/payments.env && chmod 640 /etc/lava/payments.env
```

`MOCK_PAYMENTS=0` in production. `VIDEO_ARCHIVE_PATH=/srv/lava/private/video-player.zip`. `PUBLIC_BASE_URL=https://DOMAIN`. `ALLOWED_ORIGINS=https://DOMAIN`. Never put `MOCK_PAYMENTS=1`, the admin token, or YooKassa keys in the PWA or git.

## 4. nginx, TLS, systemd

```bash
cp deploy/nginx/lava.conf /etc/nginx/sites-available/lava
# replace lava.example.ru with the real domain
ln -s /etc/nginx/sites-available/lava /etc/nginx/sites-enabled/lava
rm -f /etc/nginx/sites-enabled/default
nginx -t
certbot --nginx -d DOMAIN   # obtains cert and reloads nginx
systemctl daemon-reload
systemctl enable --now lava-payments.service
systemctl enable --now lava-payments-backup.timer
systemctl status lava-payments --no-pager
```

The API listens only on `127.0.0.1:8787`; nginx terminates TLS. `mock-pay.html` and `/api/orders/:id/mock-pay` are unavailable when mock is off. The nginx config also returns 404 for any `/video-player.zip` path (defence in depth).

## 5. Backups and restore

`deploy/lava-payments-backup.sh` uses SQLite `VACUUM INTO` and gzip; the timer runs daily 03:20 UTC and keeps 14 days. For off-site copies set `LAVA_BACKUP_REMOTE` on the server to an rclone remote and configure rclone separately. Restore only with the service stopped:

```bash
systemctl stop lava-payments
gunzip -c /var/backups/lava/payments-YYYYMMDDTHHMMSSZ.sqlite3.gz > /var/lib/lava/payments.sqlite3
chown lava:lava /var/lib/lava/payments.sqlite3 && chmod 600 /var/lib/lava/payments.sqlite3
systemctl start lava-payments
```

Test a restore on a spare directory before taking money.

## 6. Smoke checks

```bash
LAVA_BASE_URL=https://DOMAIN bash deploy/healthcheck.sh
curl -s https://DOMAIN/api/products/video-player
```

- In mock mode locally: `npm run test:server` (4/4) and `mock-pay.html` works; in production it must be 404.
- With a YooKassa test shop: order → test payment → webhook verification → license → private zip → install → play. Do not open sales before this end-to-end test.
- Private archive: `curl` without a valid license → 402/403; missing archive → 503. `video-player.zip` must not be reachable from static paths.
- `journalctl -u lava-payments` must not print Authorization headers, tokens or YooKassa secrets. The server itself does not log requests.

## 7. Rollback

Stop accepting orders first (`systemctl stop lava-payments` or remove the public sale button). Keep the DB and backups. Restore the previous `dist` and `server/payments.mjs`, then `systemctl restart lava-payments`. Never delete the DB to roll back code.
