<?php

/** @var array $config */
require_once __DIR__ . '/../lib/boot.php';
require_once __DIR__ . '/../admin/auth.php';

use Photobooth\Service\ConfigurationService;
use Photobooth\Service\LoggerService;
use Photobooth\Service\PrintManagerService;

header('Content-Type: application/json');

$isLocalRequest = function_exists('photoboothIsLoopbackRequest') ? photoboothIsLoopbackRequest() : in_array((string) ($_SERVER['REMOTE_ADDR'] ?? ''), ['127.0.0.1', '::1'], true);
if (!adminIsAuthenticated() && !$isLocalRequest) {
    http_response_code(401);
    echo json_encode(['status' => 'error', 'error' => 'Administrator authentication required'], JSON_UNESCAPED_UNICODE);
    exit();
}

$loggerService = LoggerService::getInstance();
$configurationService = ConfigurationService::getInstance();
$printManager = PrintManagerService::getInstance();

$logger = $loggerService->getLogger('main');
$logger->debug(basename($_SERVER['PHP_SELF']));

$increaseCount = $_GET['increaseCount'] ?? null;

if ($increaseCount === null || !filter_var($increaseCount, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0]])) {
    $LogData = [
        'error' => 'Invalid count. It must be a non-negative integer.',
    ];
    http_response_code(400);
    die(json_encode($LogData));
}

$increaseCount = (int) $increaseCount;

$logger->debug('Saving Photobooth configuration with new print limit');
$config['print']['limit'] = ($config['print']['limit'] ?? 0) + $increaseCount;

try {
    $configurationService->update($config);
    $printManager->unlockPrint();
    $logger->debug('New config saved.');
    echo json_encode([
        'status' => 'success',

        'message' => 'New config saved.',
    ]);
} catch (\Exception $exception) {
    $logger->error('ERROR: Config can not be saved!');
    echo json_encode([
        'status' => 'error',
            'message' => $exception->getMessage(),
    ]);
}

exit();
