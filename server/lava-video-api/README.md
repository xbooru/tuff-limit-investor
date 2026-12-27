# Lava Video API (PHP, hosting bookboo.ru)

Копия проверенного backend-php из xbooru/grafik, настроенная под продукт `lava-video`.

## Куда класть на хостинге

- `public_html/lava-video-api/` ← файлы из `public_html/grafik-pro-api/`
- `lava-video-secret/` ВНЕ public_html ← `bootstrap.php` из `grafik-pro-secret/` и свой `config.php`, сделанный из `config.example.php`; там же приватный ключ лицензии ECDSA P-256 (можно тот же `license-private.pem`, публичный ключ тогда совпадает с Grafik).

`config.php` в git не кладём: вписать боевые `yookassa_shop_id`, `yookassa_secret_key`, цену, `return_url`, `allowed_origins`; при необходимости `yookassa_api_url`.

## Эндпоинты

- GET `…/lava-video-api/pro-settings.php` — продукт и цена
- POST `…/lava-video-api/create-payment.php` — создать платёж ЮKassa → `{paymentId, confirmationUrl}`
- GET `…/lava-video-api/license.php?payment_id=…` — проверить платёж и получить подписанный код лицензии
- GET `…/lava-video-api/health.php` — проверка

Схема и формат лицензии — как в Grafik (`app/pro.js`): подписанный ECDSA P-256 код, проверяется офлайн публичным ключом. Для Lava Video нужен адрес API в конфиге каталога/ядра; после оплаты — разблокировка выдачи `plugins/video-player/video-player.zip`.
