<?php

require_once __DIR__ . '/../lib/boot.php';

header('Content-Type: application/json');
checkCsrfOrFail($_POST);

echo json_encode(['state' => false]);

