<?php
declare(strict_types=1);

/*
 * Общая библиотека PHP-API «График смен Pro».
 * Лежит вне public_html; снаружи недоступна.
 */

function gp_config(): array
{
    static $config = null;
    if ($config === null) {
        $loaded = require __DIR__ . '/config.php';
        if (!is_array($loaded)) {
            throw new RuntimeException('config.php должен возвращать массив');
        }
        foreach ([
            'yookassa_shop_id',
            'yookassa_secret_key',
            'yookassa_api_url',
            'price',
            'currency',
            'product',
            'return_url',
            'allowed_origins',
            'license_private_key_pem',
        ] as $key) {
            if (!array_key_exists($key, $loaded)) {
                throw new RuntimeException('В config.php нет поля ' . $key);
            }
        }
        $config = $loaded;
    }
    return $config;
}

set_exception_handler(static function (Throwable $error): void {
    error_log('grafik-pro: ' . $error->getMessage());
    if (!headers_sent()) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        echo json_encode(
            ['error' => 'Внутренняя ошибка'],
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
        );
    }
});

function gp_allowed_origins(): array
{
    $origins = gp_config()['allowed_origins'] ?? [];
    return array_map(
        static fn($origin) => rtrim((string) $origin, '/'),
        is_array($origins) ? $origins : []
    );
}

function gp_send_cors_headers(): void
{
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin !== '' && in_array($origin, gp_allowed_origins(), true)) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Accept');
        header('Access-Control-Max-Age: 86400');
        header('Vary: Origin');
    }
}

function gp_json(int $status, array $data): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    gp_send_cors_headers();
    echo json_encode(
        $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}

function gp_preflight(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'OPTIONS') {
        return;
    }
    http_response_code(204);
    header('Cache-Control: no-store');
    gp_send_cors_headers();
    exit;
}

function gp_method(string $method): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== $method) {
        gp_json(405, ['error' => 'Метод не поддерживается']);
    }
}

function gp_require_origin(): void
{
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin === '' || !in_array($origin, gp_allowed_origins(), true)) {
        gp_json(403, ['error' => 'Недопустимый Origin']);
    }
}

function gp_client_ip(): string
{
    return (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
}

function gp_rate_limit(string $key, int $limit, int $windowSeconds): bool
{
    $dir = rtrim(sys_get_temp_dir(), '/\\') . '/grafik-pro-rate-'
        . substr(hash('sha256', __DIR__), 0, 12);
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        return true;
    }
    $file = $dir . '/' . hash('sha256', $key);
    $handle = @fopen($file, 'c+');
    if (!$handle) {
        return true;
    }
    if (!flock($handle, LOCK_EX)) {
        fclose($handle);
        return true;
    }
    $now = time();
    $raw = stream_get_contents($handle);
    $data = json_decode($raw ?: '', true);
    if (
        !is_array($data) ||
        !isset($data['start'], $data['count']) ||
        $now - (int) $data['start'] > $windowSeconds
    ) {
        $data = ['start' => $now, 'count' => 0];
    }
    if ((int) $data['count'] >= $limit) {
        flock($handle, LOCK_UN);
        fclose($handle);
        return false;
    }
    $data['count'] = (int) $data['count'] + 1;
    ftruncate($handle, 0);
    rewind($handle);
    fwrite($handle, json_encode($data));
    fflush($handle);
    flock($handle, LOCK_UN);
    fclose($handle);
    return true;
}

function gp_uuid4(): string
{
    $bytes = random_bytes(16);
    $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
    $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
    $hex = bin2hex($bytes);
    return substr($hex, 0, 8) . '-' . substr($hex, 8, 4) . '-'
        . substr($hex, 12, 4) . '-' . substr($hex, 16, 4) . '-'
        . substr($hex, 20, 12);
}

function gp_yookassa(string $method, string $path, ?array $body = null): array
{
    $config = gp_config();
    $url = rtrim((string) $config['yookassa_api_url'], '/') . $path;
    $headers = [
        'Authorization: Basic ' . base64_encode(
            trim((string) $config['yookassa_shop_id']) . ':'
            . trim((string) $config['yookassa_secret_key'])
        ),
        'Content-Type: application/json',
        'Accept: application/json',
    ];
    if ($method === 'POST') {
        $headers[] = 'Idempotence-Key: ' . gp_uuid4();
    }
    $curl = curl_init($url);
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 25,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
    ]);
    if ($body !== null) {
        curl_setopt(
            $curl,
            CURLOPT_POSTFIELDS,
            json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)
        );
    }
    $raw = curl_exec($curl);
    $errno = curl_errno($curl);
    $error = curl_error($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    if ($raw === false || $errno !== 0) {
        error_log('grafik-pro yookassa: ' . $error);
        return ['status' => 0, 'data' => null];
    }
    return ['status' => $status, 'data' => json_decode($raw, true)];
}

function gp_public_config(): array
{
    $config = gp_config();
    $price = (string) $config['price'];
    $number = (float) $price;
    $formatted = abs($number - floor($number)) < 0.00001
        ? number_format($number, 0, ',', ' ')
        : number_format($number, 2, ',', ' ');
    return [
        'product' => (string) $config['product'],
        'price' => $price,
        'currency' => (string) $config['currency'],
        'priceLabel' => $formatted . ' ₽',
    ];
}

function gp_b64url(string $data): string
{
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

function gp_der_read_length(string $der, int &$pos): int
{
    if ($pos >= strlen($der)) {
        throw new RuntimeException('Повреждённая подпись');
    }
    $length = ord($der[$pos++]);
    if ($length < 0x80) {
        return $length;
    }
    $bytes = $length & 0x7f;
    if ($bytes === 0 || $bytes > 4) {
        throw new RuntimeException('Повреждённая подпись');
    }
    $length = 0;
    for ($i = 0; $i < $bytes; $i++) {
        if ($pos >= strlen($der)) {
            throw new RuntimeException('Повреждённая подпись');
        }
        $length = ($length << 8) | ord($der[$pos++]);
    }
    return $length;
}

function gp_der_to_jose(string $der, int $partLength = 32): string
{
    $pos = 0;
    if (ord($der[$pos++] ?? "\0") !== 0x30) {
        throw new RuntimeException('Повреждённая подпись');
    }
    gp_der_read_length($der, $pos);
    if (ord($der[$pos++] ?? "\0") !== 0x02) {
        throw new RuntimeException('Повреждённая подпись');
    }
    $rLength = gp_der_read_length($der, $pos);
    $r = substr($der, $pos, $rLength);
    $pos += $rLength;
    if (ord($der[$pos++] ?? "\0") !== 0x02) {
        throw new RuntimeException('Повреждённая подпись');
    }
    $sLength = gp_der_read_length($der, $pos);
    $s = substr($der, $pos, $sLength);
    $r = ltrim($r, "\x00");
    $s = ltrim($s, "\x00");
    if (strlen($r) > $partLength || strlen($s) > $partLength) {
        throw new RuntimeException('Повреждённая подпись');
    }
    return str_pad($r, $partLength, "\x00", STR_PAD_LEFT)
        . str_pad($s, $partLength, "\x00", STR_PAD_LEFT);
}

function gp_sign_license(string $paymentId): string
{
    static $privateKey = null;
    $config = gp_config();
    if ($privateKey === null) {
        $pem = (string) $config['license_private_key_pem'];
        $privateKey = openssl_pkey_get_private($pem);
        if ($privateKey === false) {
            throw new RuntimeException('Не удалось загрузить приватный ключ лицензии');
        }
    }
    $header = gp_b64url(json_encode(['alg' => 'ES256', 'typ' => 'JWT'], JSON_UNESCAPED_SLASHES));
    $payload = gp_b64url(json_encode([
        'iss' => 'grafik-pro',
        'aud' => 'grafik',
        'sub' => (string) $config['product'],
        'pid' => $paymentId,
        'v' => 1,
        'iat' => time(),
    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    $input = $header . '.' . $payload;
    if (!openssl_sign($input, $der, $privateKey, OPENSSL_ALGO_SHA256)) {
        throw new RuntimeException('Не удалось подписать лицензию');
    }
    return $input . '.' . gp_b64url(gp_der_to_jose($der, 32));
}

function gp_handle_config(): void
{
    gp_preflight();
    gp_method('GET');
    gp_json(200, gp_public_config());
}

function gp_handle_health(): void
{
    gp_preflight();
    gp_method('GET');
    $config = gp_config();
    gp_json(200, [
        'ok' => true,
        'product' => (string) $config['product'],
        'price' => (string) $config['price'],
    ]);
}

function gp_handle_create_payment(): void
{
    gp_preflight();
    gp_method('POST');
    gp_require_origin();
    if (!gp_rate_limit('create:' . gp_client_ip(), 20, 300)) {
        gp_json(429, ['error' => 'Слишком много попыток. Попробуйте позже.']);
    }
    $config = gp_config();
    $result = gp_yookassa('POST', '/v3/payments', [
        'amount' => [
            'value' => (string) $config['price'],
            'currency' => (string) $config['currency'],
        ],
        'capture' => true,
        'confirmation' => [
            'type' => 'redirect',
            'return_url' => (string) $config['return_url'],
        ],
        'description' => 'График смен Pro — бессрочный доступ',
        'metadata' => [
            'product' => (string) $config['product'],
            'price' => (string) $config['price'],
            'version' => '1',
        ],
    ]);
    $data = $result['data'];
    $confirmationUrl = $data['confirmation']['confirmation_url'] ?? '';
    if (
        $result['status'] < 200 || $result['status'] >= 300 ||
        !is_array($data) || empty($data['id']) || $confirmationUrl === ''
    ) {
        error_log('grafik-pro create-payment: HTTP ' . $result['status']);
        gp_json(502, ['error' => 'Не удалось создать платёж. Попробуйте позже.']);
    }
    gp_json(200, [
        'paymentId' => (string) $data['id'],
        'confirmationUrl' => (string) $confirmationUrl,
        'price' => (string) $config['price'],
        'currency' => (string) $config['currency'],
    ]);
}

function gp_handle_license(): void
{
    gp_preflight();
    gp_method('GET');
    $paymentId = $_GET['payment_id'] ?? '';
    if (
        !is_string($paymentId) ||
        !preg_match('/^[a-zA-Z0-9_-]{10,64}$/', $paymentId)
    ) {
        gp_json(400, ['status' => 'error', 'error' => 'Некорректный номер платежа']);
    }
    if (!gp_rate_limit('license:' . gp_client_ip(), 120, 300)) {
        gp_json(429, ['status' => 'error', 'error' => 'Слишком много запросов']);
    }
    $config = gp_config();
    $result = gp_yookassa('GET', '/v3/payments/' . rawurlencode($paymentId));
    if ($result['status'] === 404) {
        gp_json(404, ['status' => 'not_found', 'error' => 'Платёж не найден']);
    }
    $payment = $result['data'];
    if (
        $result['status'] < 200 || $result['status'] >= 300 ||
        !is_array($payment)
    ) {
        error_log('grafik-pro license: HTTP ' . $result['status']);
        gp_json(502, ['status' => 'error', 'error' => 'Не удалось проверить платёж']);
    }
    $status = (string) ($payment['status'] ?? '');
    if ($status === 'succeeded' && ($payment['paid'] ?? false) === true) {
        $metadata = is_array($payment['metadata'] ?? null) ? $payment['metadata'] : [];
        $expectedPrice = isset($metadata['price']) && is_string($metadata['price'])
            ? $metadata['price']
            : (string) $config['price'];
        $valid =
            ($metadata['product'] ?? '') === $config['product'] &&
            (string) ($payment['amount']['value'] ?? '') === $expectedPrice &&
            ($payment['amount']['currency'] ?? '') === $config['currency'];
        if (!$valid) {
            error_log('grafik-pro payment validation failed: ' . $paymentId);
            gp_json(422, ['status' => 'invalid', 'error' => 'Платёж не подходит для Pro']);
        }
        gp_json(200, [
            'status' => 'paid',
            'paymentId' => $paymentId,
            'license' => gp_sign_license($paymentId),
        ]);
    }
    if (in_array($status, ['pending', 'waiting_for_capture'], true)) {
        gp_json(200, ['status' => 'pending', 'paymentId' => $paymentId]);
    }
    if ($status === 'canceled') {
        gp_json(200, ['status' => 'canceled', 'paymentId' => $paymentId]);
    }
    gp_json(200, ['status' => 'unknown', 'paymentId' => $paymentId]);
}
