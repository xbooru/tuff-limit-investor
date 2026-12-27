<?php
// Скопируйте в config.php рядом с этим файлом и заполните.
// Файл лежит ВНЕ public_html и в git не попадает.
return [
    'yookassa_shop_id' => '',
    'yookassa_secret_key' => '',
    'yookassa_api_url' => 'https://api.yookassa.ru',

    'price' => '299.00',
    'currency' => 'RUB',
    'product' => 'lava-video',

    // Куда ЮKassa вернёт пользователя после оплаты.
    'return_url' => 'https://xbooru.github.io/lava/?paid=success&plugin=video-player',

    // Origin сайта без слэша в конце.
    'allowed_origins' => [
        'https://xbooru.github.io',
    ],

    // Приватный ключ ECDSA P-256 в PEM. Рядом лежит license-private.pem.
    'license_private_key_pem' => rtrim(file_get_contents(__DIR__ . '/license-private.pem')) . "\n",
];
