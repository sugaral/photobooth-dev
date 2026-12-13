<?php

use Photobooth\Enum\FolderEnum;
use Photobooth\Service\ApplicationService;
use Photobooth\Service\AssetService;
use Photobooth\Service\ConfigurationService;
use Photobooth\Service\DatabaseManagerService;
use Photobooth\Service\LanguageService;
use Photobooth\Service\LoggerService;
use Photobooth\Service\MailService;
use Photobooth\Service\PrintManagerService;
use Photobooth\Service\ProcessService;
use Photobooth\Service\RemoteStorageService;
use Photobooth\Service\SoundService;
use Photobooth\Utility\FileUtility;
use Photobooth\Utility\PathUtility;

// Never show PHP warnings/stack traces to a customer-facing kiosk screen.
error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('display_startup_errors', '0');
ini_set('log_errors', '1');

// Harden session cookie defaults; auto-enable Secure on HTTPS
$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (isset($_SERVER['SERVER_PORT']) && $_SERVER['SERVER_PORT'] == 443)
    || (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https');

// Ensure sufficient memory for high-resolution photo processing & AI workflows
@ini_set('memory_limit', '512M');

// Longer-lived sessions for kiosk use, but not days: a shared touch screen
// must not keep one customer's edit state for two days.
ini_set('session.gc_maxlifetime', 28800);   // 8h server-side lifetime
ini_set('session.cookie_lifetime', 28800);  // 8h client cookie lifetime
ini_set('session.gc_probability', '1');
ini_set('session.gc_divisor', '100');

session_set_cookie_params([
    'httponly' => true,
    'samesite' => 'Lax',
    'secure' => $isHttps,
]);

// Keep sessions inside private data/tmp or system temp so project root stays clean.
$sessionCandidates = [
    sys_get_temp_dir() . '/photobooth-sessions',
    dirname(__DIR__) . '/data/tmp/sessions',
    sys_get_temp_dir() . '/photobooth-sessions-' . substr(hash('sha256', dirname(__DIR__)), 0, 12),
];

$documentRoot = realpath((string)($_SERVER['DOCUMENT_ROOT'] ?? '')) ?: '';
$sessionPathChosen = false;
foreach ($sessionCandidates as $sessionPath) {
    if (!is_dir($sessionPath)) {
        @mkdir($sessionPath, 0700, true);
    }

    if (!is_dir($sessionPath)) {
        continue;
    }

    $resolvedPath = realpath($sessionPath) ?: $sessionPath;
    // data/tmp/sessions is protected by local-router.php and is the only
    // reliable location on locked-down Windows kiosks where %TEMP% may deny
    // the service account. Other web-root paths are still skipped.
    $isProtectedDataPath = str_contains(str_replace('\\', '/', $resolvedPath), '/data/tmp/sessions');
    if (!$isProtectedDataPath && $documentRoot !== '' && str_starts_with($resolvedPath, $documentRoot . DIRECTORY_SEPARATOR)) {
        continue;
    }
    if (!$isProtectedDataPath && !is_writable($resolvedPath)) {
        continue;
    }

    session_save_path($resolvedPath);
    $sessionPathChosen = true;
    break;
}
if (!$sessionPathChosen) {
    // Never inherit a web-served session.save_path (data/tmp) from the CLI.
    $fallback = sys_get_temp_dir();
    if (is_dir($fallback)) {
        session_save_path($fallback);
    }
}

// Cleanup legacy sessions that may still exist in a formerly public path.
$legacyPublicSessionPath = dirname(__DIR__) . '/var/sessions';
if (is_dir($legacyPublicSessionPath) && is_writable($legacyPublicSessionPath)) {
    foreach (glob($legacyPublicSessionPath . DIRECTORY_SEPARATOR . 'sess_*') ?: [] as $legacySessionFile) {
        @unlink($legacySessionFile);
    }
    @rmdir($legacyPublicSessionPath);
}

session_start();

// Ensure a CSRF token exists for client-side requests
if (!isset($_SESSION['csrf']) || !is_string($_SESSION['csrf']) || $_SESSION['csrf'] === '') {
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

if (!function_exists('checkCsrfOrFail')) {
    /**
     * Validate a CSRF token from request data and exit with 403 on mismatch.
     *
     * @param  array   $source  Typically $_POST or $_GET
     * @param  string  $key     CSRF field name (defaults to session key)
     */
    function checkCsrfOrFail(array $source, string $key = 'csrf'): void
    {
        $sessionToken  = $_SESSION[$key] ?? '';
        $incomingToken = $source[$key] ?? '';
        if (!hash_equals((string)$sessionToken, (string)$incomingToken)) {
            $logger = Photobooth\Service\LoggerService::getInstance()->getLogger('main');
            $logger->debug('CSRF validation failed', [
                'expected' => $sessionToken,
                'provided' => $incomingToken,
                'path'     => $_SERVER['REQUEST_URI'] ?? '',
                'method'   => $_SERVER['REQUEST_METHOD'] ?? '',
            ]);
            http_response_code(403);
            echo json_encode(['error' => 'Invalid CSRF token']);
            exit();
        }
    }
}

// Basic security headers
header('X-Frame-Options: SAMEORIGIN');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');

// Autoload
require_once dirname(__DIR__) . '/vendor/autoload.php';

FileUtility::createDirectory(PathUtility::getAbsolutePath('config'));
FileUtility::createDirectory(FolderEnum::DATA->absolute());
FileUtility::createDirectory(FolderEnum::IMAGES->absolute());
FileUtility::createDirectory(FolderEnum::KEYING->absolute());
FileUtility::createDirectory(FolderEnum::PRINT->absolute());
FileUtility::createDirectory(FolderEnum::QR->absolute());
FileUtility::createDirectory(FolderEnum::TEST->absolute());
FileUtility::createDirectory(FolderEnum::THUMBS->absolute());
FileUtility::createDirectory(FolderEnum::TEMP->absolute());
FileUtility::createDirectory(FolderEnum::PRIVATE->absolute());
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/fonts'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/screensavers'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/background'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/frames'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/keyingBackgrounds'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/logo'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/placeholder'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/cheese'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/images/demo'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('private/videos/background'));
FileUtility::createDirectory(FolderEnum::VAR->absolute());
FileUtility::createDirectory(PathUtility::getAbsolutePath('var/log'));
FileUtility::createDirectory(PathUtility::getAbsolutePath('var/run'));

// Shared instances
//
// We are assigning shared instances to $GLOBALS
// to avoid needing to construct them multiple times
// through the runtime and provide an easy way
// to use them as Singleton.
//
// Instances assigned to $GLOBALS should implement
// a getInstance method to recieve the shared state
// again.
//
// public static function getInstance(): self
// {
//     if (!isset($GLOBALS[self::class])) {
//         $GLOBALS[self::class] = new self();
//     }
//
//     return $GLOBALS[self::class];
// }
//
// Example:
// $languageService = LanguageService::getInstance();
// $languageService->translate('abort');
//
$GLOBALS[ApplicationService::class] = new ApplicationService();
$GLOBALS[ConfigurationService::class] = new ConfigurationService();
$GLOBALS[AssetService::class] = new AssetService();
$GLOBALS[LanguageService::class] = new LanguageService();
$GLOBALS[SoundService::class] = new SoundService();
$GLOBALS[LoggerService::class] = new LoggerService();
$GLOBALS[PrintManagerService::class] = new PrintManagerService();
$GLOBALS[DatabaseManagerService::class] = new DatabaseManagerService();
$GLOBALS[ProcessService::class] = new ProcessService();
$GLOBALS[RemoteStorageService::class] = new RemoteStorageService();

$config = ConfigurationService::getInstance()->getConfiguration();

if (!function_exists('photoboothClientIp')) {
    function photoboothClientIp(): string
    {
        $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
        $forwarded = (string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
        if ($forwarded !== '' && in_array($remote, ['127.0.0.1', '::1'], true)) {
            $first = trim(explode(',', $forwarded)[0]);
            if (filter_var($first, FILTER_VALIDATE_IP)) {
                return $first;
            }
        }
        return $remote;
    }
}

if (!function_exists('photoboothIsLoopbackRequest')) {
    function photoboothIsLoopbackRequest(): bool
    {
        return in_array(photoboothClientIp(), ['127.0.0.1', '::1'], true);
    }
}

if (!function_exists('photoboothAiServiceBaseUrl')) {
    function photoboothAiServiceBaseUrl(?array $cfg = null): string
    {
        $envUrl = getenv('PHOTOBOOTH_AI_URL');
        if (is_string($envUrl) && trim($envUrl) !== '') {
            return rtrim(trim($envUrl), '/');
        }
        $envPort = getenv('PHOTOBOOTH_AI_PORT');
        if (is_string($envPort) && ctype_digit(trim($envPort))) {
            return 'http://127.0.0.1:' . trim($envPort);
        }
        $portFile = dirname(__DIR__) . '/var/run/ai-port.txt';
        if (is_file($portFile)) {
            $rawPort = trim((string)@file_get_contents($portFile));
            if (ctype_digit($rawPort) && (int)$rawPort >= 1 && (int)$rawPort <= 65535) {
                return 'http://127.0.0.1:' . $rawPort;
            }
        }
        $cfgUrl = (string)($cfg['rembg']['service_url'] ?? 'http://127.0.0.1:8001');
        return rtrim($cfgUrl !== '' ? $cfgUrl : 'http://127.0.0.1:8001', '/');
    }
}
if (!function_exists('photoboothAiServicePort')) {
    function photoboothAiServicePort(?array $cfg = null): int
    {
        $parsed = parse_url(photoboothAiServiceBaseUrl($cfg));
        return isset($parsed['port']) ? (int)$parsed['port'] : 8001;
    }
}

$activeAiUrl = photoboothAiServiceBaseUrl($config);
if (!isset($config['rembg']) || !is_array($config['rembg'])) {
    $config['rembg'] = [];
}
if (empty($config['rembg']['service_url']) || rtrim((string)$config['rembg']['service_url'], '/') === 'http://127.0.0.1:8001') {
    $config['rembg']['service_url'] = $activeAiUrl;
}
if (!isset($config['beauty']) || !is_array($config['beauty'])) {
    $config['beauty'] = [];
}
if (empty($config['beauty']['service_url']) || rtrim((string)$config['beauty']['service_url'], '/') === 'http://127.0.0.1:8001') {
    $config['beauty']['service_url'] = $activeAiUrl;
}
// Collect errors; never render PHP errors/stack traces to a customer-facing
// kiosk screen. Details go to var/log/main.log through the logger.
error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('display_startup_errors', '0');
ini_set('log_errors', '1');

date_default_timezone_set((string)$config['ui']['local_timezone']->value);

// Opportunistic housekeeping: temp originals and matting caches are working
// data, not a customer archive. Keep them for seven days, then remove them.
if (random_int(1, 100) === 1) {
    $cutoff = time() - 7 * 86400;
    foreach ([
        dirname(__DIR__) . '/data/tmp',
        dirname(__DIR__) . '/data/cache',
    ] as $cleanupDir) {
        foreach (glob($cleanupDir . '/*.{jpg,jpeg,png,webp}', GLOB_BRACE) ?: [] as $oldFile) {
            if (is_file($oldFile) && filemtime($oldFile) < $cutoff) {
                @unlink($oldFile);
            }
        }
    }
}

// Friendly failure path: a kiosk must never show a raw PHP stack trace.
if (!function_exists('photoboothFatalHandler')) {
    function photoboothFatalHandler(Throwable $error): void
    {
        @error_log('[photobooth] ' . $error->getMessage() . ' in ' . $error->getFile() . ':' . $error->getLine());
        if (!headers_sent()) {
            http_response_code(500);
        }
        $isApi = str_contains((string)($_SERVER['REQUEST_URI'] ?? ''), '/api/')
            || str_contains(strtolower((string)($_SERVER['HTTP_ACCEPT'] ?? '')), 'application/json');
        if ($isApi) {
            if (!headers_sent()) {
                header('Content-Type: application/json; charset=utf-8');
            }
            echo json_encode([
                'success' => false,
                'error' => '系统暂时繁忙，请稍后重试或呼叫店员。',
                'code' => 'internal_error',
            ], JSON_UNESCAPED_UNICODE);
            return;
        }
        if (!headers_sent()) {
            header('Content-Type: text/html; charset=utf-8');
        }
        echo '<!doctype html><meta charset="utf-8"><title>系统维护中</title>'
            . '<div style="font-family:Microsoft YaHei,sans-serif;max-width:560px;margin:12vh auto;padding:24px;border:2px solid #1a1a1a;border-radius:16px">'
            . '<h1 style="font-size:22px">系统正在维护</h1><p>拍照机暂时无法完成这个操作，请呼叫店员或稍后重试。</p></div>';
    }
}
set_exception_handler('photoboothFatalHandler');
