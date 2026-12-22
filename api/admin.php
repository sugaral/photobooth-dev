<?php

/** @var array $config */
/** @var array $defaultConfig */

require_once __DIR__ . '/../admin/admin_boot.php';

use Photobooth\Collage;
use Photobooth\Enum\FolderEnum;
use Photobooth\Environment;
use Photobooth\Service\ConfigurationService;
use Photobooth\Service\DatabaseManagerService;
use Photobooth\Service\ImageMetadataCacheService;
use Photobooth\Service\LoggerService;
use Photobooth\Service\MailService;
use Photobooth\Service\PrintManagerService;
use Photobooth\Service\ProcessService;
use Photobooth\Utility\ArrayUtility;
use Photobooth\Utility\PathUtility;
use Symfony\Component\Filesystem\Filesystem;
use Symfony\Component\Finder\Finder;

header('Content-Type: application/json');
$loggerService = LoggerService::getInstance();
$logger = $loggerService->getLogger('main');
$logger->debug(basename($_SERVER['PHP_SELF']));

checkCsrfOrFail($_POST);

$configurationService = ConfigurationService::getInstance();
$defaultConfig = $configurationService->getDefaultConfiguration();

$data = ArrayUtility::replaceBooleanValues($_POST);
$action = $data['type'] ?? null;

// Admin inputs submit every scalar as a string. Cast values back to the types
// declared by the effective defaults before the Symfony configuration tree
// validates them (otherwise integer options such as rembg.cpu_threads fail).
$coerceConfigTypes = static function (array $input, array $defaults) use (&$coerceConfigTypes): array {
    $result = [];
    foreach ($input as $key => $value) {
        $default = $defaults[$key] ?? null;
        if (is_array($value) && is_array($default)) {
            $result[$key] = $coerceConfigTypes($value, $default);
            continue;
        }
        if ($key === 'take_frame' && is_bool($value)) {
            $result[$key] = $value ? 'always' : 'off';
            continue;
        }
        if (is_int($default) && is_string($value) && preg_match('/^-?\d+$/', trim($value))) {
            $result[$key] = (int) $value;
            continue;
        }
        if (is_float($default) && is_string($value) && is_numeric(trim($value))) {
            $result[$key] = (float) $value;
            continue;
        }
        if (is_bool($default) && is_string($value)) {
            $result[$key] = filter_var($value, FILTER_VALIDATE_BOOLEAN);
            continue;
        }
        $result[$key] = $value;
    }
    return $result;
};
$data = $coerceConfigTypes($data, $defaultConfig);

// Reset
if ($action === 'reset') {
    // First step in resetting the photobooth is always resetting the logs
    // This ensures we are able to write logmessages afterwards.
    $loggerService->addLogger('main');
    $loggerService->addLogger('synctodrive');
    $loggerService->addLogger('remotebuzzer');
    $loggerService->reset();

    $logger->debug(basename($_SERVER['PHP_SELF']));
    $resetOptions = [
        'remove_media' => (bool) ($data['reset']['remove_media'] ?? false),
        'remove_print_db' => (bool) ($data['reset']['remove_print_db'] ?? false),
        'remove_mail_db' => (bool) ($data['reset']['remove_mail_db'] ?? false),
        'remove_config' => (bool) ($data['reset']['remove_config'] ?? false),
    ];
    $logger->info('Resetting Photobooth.', $resetOptions);

    // Remove images, videos and database
    if ($resetOptions['remove_media']) {
        $logger->info('Remove media.');
        $imageFolders = [
            FolderEnum::IMAGES->absolute(),
            FolderEnum::KEYING->absolute(),
            FolderEnum::PRINT->absolute(),
            FolderEnum::QR->absolute(),
            FolderEnum::TEST->absolute(),
            FolderEnum::THUMBS->absolute(),
            FolderEnum::TEMP->absolute(),
        ];
        $filesystem = (new Filesystem());
        $finder = (new Finder())
            ->files()
            ->in($imageFolders)
            ->name(['*.jpg', '*.mp4', '*.gif']);
        foreach ($finder as $file) {
            $logger->info($file->getRealPath() . ' deleted.');
            $filesystem->remove($file->getRealPath());
        }

        // delete db.txt
        $database = DatabaseManagerService::getInstance();
        if (is_file($database->databaseFile)) {
            // delete file
            unlink($database->databaseFile);
            $logger->debug($database->databaseFile . ' deleted.');
        }

        // Clear gallery image metadata cache as media has been removed
        ImageMetadataCacheService::getInstance()->clear();
        $logger->debug('Image metadata cache cleared.');
    }

    // Remove print database
    if ($resetOptions['remove_print_db']) {
        $logger->info('Remove print database.');
        $printManager = PrintManagerService::getInstance();
        if ($printManager->removePrintDb()) {
            $logger->info('printed.csv deleted.');
        }
        if ($printManager->unlockPrint()) {
            $logger->info('print.lock deleted.');
        }
        if ($printManager->removePrintCounter()) {
            $logger->info('print.count deleted.');
        }
    }

    // Remove mail database
    if ($resetOptions['remove_mail_db']) {
        $logger->info('Remove mail database.');
        try {
            $mailService = MailService::getInstance();
            if ($mailService->isAvailable()) {
                $mailService->resetDatabase();
            }
        } catch (\Throwable $mailError) {
            $logger->warning('Could not reset mail database: ' . $mailError->getMessage());
        }
    }

    // Remove personal config
    if ($resetOptions['remove_config']) {
        $logger->info('Remove "config/my.config.inc.php".');
        if (is_file(PathUtility::getAbsolutePath('config/my.config.inc.php'))) {
            unlink(PathUtility::getAbsolutePath('config/my.config.inc.php'));
        }
    }

    echo json_encode([
        'status' => 'success',
        'message' => 'Photobooth resetted.'
    ]);
} elseif ($action === 'config') {
    $logger->debug('Saving Photobooth configuration...');

    // SMTP password is intentionally rendered empty in the admin form. Keep
    // the existing secret when the operator leaves the field blank, and only
    // persist it when "remember credentials" is enabled.
    $currentConfig = $configurationService->getConfiguration();
    if (isset($data['mail']) && is_array($data['mail'])) {
        $rememberMailPassword = filter_var(
            $data['mail']['remember_credentials'] ?? true,
            FILTER_VALIDATE_BOOLEAN
        );
        $postedMailPassword = trim((string) ($data['mail']['password'] ?? ''));
        if (!$rememberMailPassword) {
            $data['mail']['password'] = '';
        } elseif ($postedMailPassword === '') {
            $data['mail']['password'] = (string) ($currentConfig['mail']['password'] ?? '');
        }
    }

    $newConfig = ArrayUtility::mergeRecursive($defaultConfig, $data);

    $rootPath = PathUtility::getRootPath();

    $normalizePath = static function (?string $path) use ($rootPath): ?string {
        if ($path === null || $path === '') {
            return $path;
        }

        // Strip installation root from absolute filesystem paths written by the file chooser
        if ($rootPath !== '' && str_starts_with($path, $rootPath)) {
            $path = substr($path, strlen($rootPath));
        }

        // Trim leading slashes so we store project-relative paths like
        // "private/..." or "resources/..." instead of "/private/...".
        return ltrim($path, '/');
    };

    // Logo and UI images
    $newConfig['logo']['path']             = $normalizePath($newConfig['logo']['path'] ?? null);
    $newConfig['ui']['shutter_cheese_img'] = $normalizePath($newConfig['ui']['shutter_cheese_img'] ?? null);

    // Frames and backgrounds which may be selected via image picker
    $newConfig['picture']['frame']       = $normalizePath($newConfig['picture']['frame'] ?? null);
    $newConfig['collage']['frame']       = $normalizePath($newConfig['collage']['frame'] ?? null);
    $newConfig['background']['defaults'] = $normalizePath($newConfig['background']['defaults'] ?? null);
    $newConfig['background']['admin']    = $normalizePath($newConfig['background']['admin'] ?? null);
    $newConfig['background']['chroma']   = $normalizePath($newConfig['background']['chroma'] ?? null);
    $newConfig['collage']['placeholderpath'] = $normalizePath($newConfig['collage']['placeholderpath'] ?? null);
    $newConfig['screensaver']['image_source']   = $normalizePath($newConfig['screensaver']['image_source'] ?? null);
    $newConfig['screensaver']['video_source']   = $normalizePath($newConfig['screensaver']['video_source'] ?? null);
    if (isset($newConfig['screensaver']['switch_seconds'])) {
        $newConfig['screensaver']['switch_seconds'] = (int)$newConfig['screensaver']['switch_seconds'];
    }
    if (isset($newConfig['screensaver']['timeout_minutes'])) {
        $newConfig['screensaver']['timeout_minutes'] = (int)$newConfig['screensaver']['timeout_minutes'];
    }
    if (isset($newConfig['screensaver']['text_backdrop_opacity'])) {
        $newConfig['screensaver']['text_backdrop_opacity'] = (float)$newConfig['screensaver']['text_backdrop_opacity'];
    }

    // Fonts selected via font picker
    $newConfig['textonpicture']['font'] = $normalizePath($newConfig['textonpicture']['font'] ?? null);
    $newConfig['textoncollage']['font'] = $normalizePath($newConfig['textoncollage']['font'] ?? null);
    $newConfig['textonprint']['font']   = $normalizePath($newConfig['textonprint']['font'] ?? null);
    $newConfig['print']['frame']        = $normalizePath($newConfig['print']['frame'] ?? null);

    // Normalize screensaver boolean values (checkbox submits strings)
    if (isset($newConfig['screensaver']['enabled'])) {
        $newConfig['screensaver']['enabled'] = filter_var($newConfig['screensaver']['enabled'], FILTER_VALIDATE_BOOLEAN);
    }

    if (isset($newConfig['filters']['enabled']) && $newConfig['filters']['enabled'] == true) {
        if (isset($newConfig['picture']['keep_original']) && !$newConfig['picture']['keep_original']) {
            $newConfig['filters']['enabled'] = false;
            $logger->debug('Filters disabled, you must keep original images in tmp folder to use this function.', [$newConfig['filters'], $newConfig['picture']]);
        }
    }

    if (isset($newConfig['filters']['disabled']) && $newConfig['filters']['disabled'] == false) {
        $newConfig['filters']['disabled'] = [];
    }

    if (isset($newConfig['commands']['preview']) && !empty($newConfig['commands']['preview'])) {
        if (strpos($newConfig['commands']['preview'], 'cameracontrol') !== false) {
            $newConfig['preview']['bsm'] = strpos($newConfig['commands']['preview'], '--bsm') !== false;
        }
    }

    if ($newConfig['preview']['camTakesPic'] && $newConfig['preview']['mode'] != 'device_cam' && $newConfig['preview']['mode'] != 'gphoto') {
        $newConfig['preview']['camTakesPic'] = false;
        $logger->debug('Device cam takes picture disabled. Can take images from preview only from gphoto2 and device cam preview.');
    }

    if (Environment::isWindows()) {
        if (!empty($newConfig['remotebuzzer']['enabled'])) {
            $newConfig['remotebuzzer']['enabled'] = false;
            $logger->debug('Remotebuzzer server unsupported on Windows.');
        }
        if (!empty($newConfig['synctodrive']['enabled'])) {
            $newConfig['synctodrive']['enabled'] = false;
            $logger->debug('Sync pictures to USB stick unsupported on Windows.');
        }
    }

    if (isset($newConfig['remotebuzzer']['port']) && empty($newConfig['remotebuzzer']['port'])) {
        $newConfig['remotebuzzer']['port'] = 14711;
    }

    if (isset($newConfig['database']['file']) && empty($newConfig['database']['file'])) {
        $newConfig['database']['file'] = 'db';
    }

    if (isset($newConfig['mail']['file']) && empty($newConfig['mail']['file'])) {
        $newConfig['mail']['file'] = 'mail-adresses';
    }

    if ($newConfig['get_request']['countdown'] || $newConfig['get_request']['processed']) {
        if (isset($newConfig['get_request']['server']) && empty($newConfig['get_request']['server'])) {
            $newConfig['get_request']['countdown'] = false;
            $newConfig['get_request']['processed'] = false;
            $logger->debug('No GET request server entered. Disabled GET request options.');
        }
    }

    // Collage json config
    $newConfig['collage']['limit'] = $newConfig['collage']['limit'] ?? $defaultConfig['collage']['limit'];
    if ($newConfig['collage']['enabled']) {
        $limitData = Collage::calculateLimit($newConfig['collage'], $logger);
        $newConfig['collage']['limit'] = $limitData['limit'];
        $newConfig['collage']['placeholder'] = $limitData['placeholderEnabled'];
        if ($newConfig['collage']['limit'] < 1) {
            $newConfig['collage']['enabled'] = false;
        }
    }

    if ($newConfig['picture']['take_frame'] && $newConfig['picture']['frame'] === '') {
        $newConfig['picture']['take_frame'] = false;
        $logger->debug('Picture frame empty. Disabled picture frame.');
    }

    if ($newConfig['collage']['take_frame'] && $newConfig['collage']['frame'] === '') {
        $newConfig['collage']['take_frame'] = false;
        $logger->debug('Collage frame empty. Disabled collage frame.');
    }

    if ($newConfig['print']['print_frame'] && $newConfig['print']['frame'] === '') {
        $newConfig['print']['print_frame'] = false;
        $logger->debug('Print frame empty. Disabled frame on print.');
    }

    if ($newConfig['textonpicture']['enabled'] && $newConfig['textonpicture']['font'] === '') {
        $newConfig['textonpicture']['enabled'] = false;
        $logger->debug('Picture font is empty. Disabled text on picture.');
    }

    if ($newConfig['textoncollage']['enabled'] && $newConfig['textoncollage']['font'] === '') {
        $newConfig['textoncollage']['enabled'] = false;
        $logger->debug('Collage font is empty. Disabled text on picture.');
    }

    if ($newConfig['textonprint']['enabled'] && $newConfig['textonprint']['font'] === '') {
        $newConfig['textonprint']['enabled'] = false;
        $logger->debug('Print font is empty. Disabled text on print.');
    }

    if ($newConfig['logo']['enabled']) {
        $logoPath = $newConfig['logo']['path'];

        if (empty($logoPath)) {
            $newConfig['logo']['enabled'] = false;
            $logger->debug('Logo path empty. Logo disabled.', $newConfig['logo']);
        } else {
            try {
                $absoluteLogoPath = PathUtility::resolveFilePath($logoPath);
            } catch (\Exception $e) {
                $newConfig['logo']['enabled'] = false;
                $logger->debug('Logo file path does not exist or is not readable. Logo disabled.', [
                    'logo'  => $newConfig['logo'],
                    'error' => $e->getMessage(),
                ]);
                $absoluteLogoPath = null;
            }

            if ($absoluteLogoPath !== null) {
                $newConfig['logo']['path'] = PathUtility::fixFilePath($logoPath);
                $ext                       = pathinfo($absoluteLogoPath, PATHINFO_EXTENSION);

                if ($ext === 'svg') {
                    $logger->debug('Logo file is SVG, path saved.', $newConfig['logo']);
                } else {
                    $imageInfo = @getimagesize($absoluteLogoPath);
                    if ($imageInfo === false) {
                        $newConfig['logo']['enabled'] = false;
                        $logger->debug(
                            'Logo file is not a supported image type [' . $ext . ']. Logo disabled.',
                            $newConfig['logo'],
                        );
                    }
                }
            }
        }
    }

    try {
        // Keep cpu_threads dynamically synchronized with cpu_usage_percent based on system logical cores
        try {
            $rembgCfg = is_array($newConfig['rembg'] ?? null) ? $newConfig['rembg'] : [];
            $maxThreads = 0;
            if (Environment::isWindows()) {
                $envCores = (int) getenv('NUMBER_OF_PROCESSORS');
                if ($envCores > 0) $maxThreads = $envCores;
            }
            if ($maxThreads <= 0) {
                $nproc = @shell_exec('nproc 2>/dev/null');
                $maxThreads = is_string($nproc) && (int) trim($nproc) > 0 ? (int) trim($nproc) : 4;
            }
            if (!empty($rembgCfg['cpu_usage_percent'])) {
                $pct = (int) $rembgCfg['cpu_usage_percent'];
                $pct = $pct <= 30 ? 20 : ($pct <= 50 ? 40 : ($pct <= 70 ? 60 : ($pct <= 90 ? 80 : 100)));
                $newConfig['rembg']['cpu_usage_percent'] = $pct;
                $newConfig['rembg']['cpu_threads'] = $pct >= 100 ? $maxThreads : max(1, min($maxThreads, (int) floor(($maxThreads * $pct + 50) / 100)));
            }
        } catch (\Throwable $cpuErr) {
            $logger->debug('CPU thread sync skipped: ' . $cpuErr->getMessage());
        }

        $configurationService->update($newConfig);
        $logger->debug('New config saved.');

        // Hot-sync resident Python AI service on port 8001 so device/engine/CPU changes apply immediately
        try {
            $rembgCfg = is_array($newConfig['rembg'] ?? null) ? $newConfig['rembg'] : [];
            $serviceBase = rtrim((string) ($rembgCfg['service_url'] ?? 'http://127.0.0.1:8001'), '/');
            $rawGpuMode = (string) ($rembgCfg['gpu_mode'] ?? 'auto');
            $syncPayload = [
                'device' => $rawGpuMode,
                'engine' => (string) ($rembgCfg['engine'] ?? 'rmbg14'),
                'relight_model' => (string) ($rembgCfg['relight_model'] ?? 'dpr_lightweight'),
            ];
            if (!empty($rembgCfg['cpu_usage_percent'])) {
                $syncPayload['cpu_usage_percent'] = (int) $rembgCfg['cpu_usage_percent'];
            }
            if (!empty($rembgCfg['cpu_threads'])) {
                $syncPayload['threads'] = (int) $rembgCfg['cpu_threads'];
            }
            $jsonBody = json_encode($syncPayload);
            if ($jsonBody !== false) {
                $syncCtx = stream_context_create([
                    'http' => [
                        'method' => 'POST',
                        'header' => "Content-Type: application/json\r\nContent-Length: " . strlen($jsonBody) . "\r\n",
                        'content' => $jsonBody,
                        'timeout' => 1.5,
                        'ignore_errors' => true,
                    ],
                ]);
                @file_get_contents($serviceBase . '/device', false, $syncCtx);
            }
        } catch (\Throwable $syncErr) {
            $logger->debug('AI service hot-sync skipped: ' . $syncErr->getMessage());
        }

        echo json_encode([
            'status' => 'success',
            'message' => 'New config saved.',
        ]);
    } catch (\Exception $exception) {
        $logger->error('ERROR: Config can not be saved!', ['error' => $exception->getMessage()]);
        echo json_encode([
            'status' => 'error',
            'message' => $exception->getMessage(),
        ]);
    }
} else {
    $logger->error('ERROR: Unknown action.');
    echo json_encode([
        'status' => 'error',
        'message' => 'Unknown action.',
    ]);
    die();
}

// Kill service daemons after config has changed
ProcessService::getInstance()->shutdown();
exit();
