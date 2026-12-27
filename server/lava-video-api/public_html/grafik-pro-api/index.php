<?php
require dirname(__DIR__, 2) . '/lava-video-secret/bootstrap.php';
gp_preflight();
gp_json(404, ['error' => 'Не найдено']);
