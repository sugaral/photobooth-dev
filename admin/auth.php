<?php

/**
 * Lightweight, session-based administrator authentication.
 *
 * The kiosk and the administration panel share the same origin, so the
 * administration panel must never be reachable without an explicit login.
 * The password hash lives in var/admin-auth.json (already outside the
 * web-served blacklist) and the session is regenerated on login.
 */

use Photobooth\Utility\PathUtility;

if (!function_exists('adminAuthFile')) {
    function adminAuthFile(): string
    {
        return PathUtility::getAbsolutePath('var/admin-auth.json');
    }
}

if (!function_exists('adminAuthConfigured')) {
    function adminAuthConfigured(): bool
    {
        $file = adminAuthFile();
        if (!is_file($file)) {
            return false;
        }
        $data = json_decode((string) @file_get_contents($file), true);
        return is_array($data) && !empty($data['hash']) && is_string($data['hash']);
    }
}

if (!function_exists('adminAuthReadHash')) {
    function adminAuthReadHash(): string
    {
        $file = adminAuthFile();
        if (!is_file($file)) {
            return '';
        }
        $data = json_decode((string) @file_get_contents($file), true);
        return is_array($data) && isset($data['hash']) && is_string($data['hash']) ? $data['hash'] : '';
    }
}

if (!function_exists('adminAuthSaveHash')) {
    function adminAuthSaveHash(string $hash): bool
    {
        $file = adminAuthFile();
        $directory = dirname($file);
        if (!is_dir($directory) && !@mkdir($directory, 0700, true) && !is_dir($directory)) {
            return false;
        }
        $payload = json_encode([
            'hash' => $hash,
            'updated_at' => date(DATE_ATOM),
        ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
        if ($payload === false) {
            return false;
        }
        $tmp = $file . '.' . bin2hex(random_bytes(6)) . '.tmp';
        if (@file_put_contents($tmp, $payload, LOCK_EX) === false) {
            return false;
        }
        @chmod($tmp, 0600);
        if (!@rename($tmp, $file)) {
            @unlink($tmp);
            return false;
        }
        return true;
    }
}

if (!function_exists('adminIsAuthenticated')) {
    function adminIsAuthenticated(): bool
    {
        if (!isset($_SESSION['admin_auth_at']) || !is_int($_SESSION['admin_auth_at'])) {
            return false;
        }
        // Eight hours is enough for an operating day, short enough not to
        // leave an unattended kiosk logged in for days.
        if (time() - $_SESSION['admin_auth_at'] > 8 * 3600) {
            unset($_SESSION['admin_auth_at']);
            return false;
        }
        return true;
    }
}

if (!function_exists('adminIsApiRequest')) {
    function adminIsApiRequest(): bool
    {
        $path = parse_url((string) ($_SERVER['REQUEST_URI'] ?? ''), PHP_URL_PATH) ?: '';
        if (str_contains($path, '/api/')) {
            return true;
        }
        $accept = strtolower((string) ($_SERVER['HTTP_ACCEPT'] ?? ''));
        if (str_contains($accept, 'application/json')) {
            return true;
        }
        return strtolower((string) ($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '')) === 'xmlhttprequest';
    }
}

if (!function_exists('adminRequireAuth')) {
    function adminRequireAuth(): void
    {
        $config = \Photobooth\Service\ConfigurationService::getInstance()->getConfiguration();
        $protect = is_array($config['protect'] ?? null) ? $config['protect'] : [];
        if (empty($protect['admin'])) {
            return;
        }
        if (adminIsAuthenticated()) {
            return;
        }

        $setupRequired = !adminAuthConfigured();
        $loginUrl = PathUtility::getPublicPath($setupRequired ? 'admin/setup.php' : 'admin/login.php');
        $requestUri = (string) ($_SERVER['REQUEST_URI'] ?? '');

        if (adminIsApiRequest()) {
            http_response_code(401);
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode([
                'success' => false,
                'error' => $setupRequired ? '管理员密码尚未设置' : '需要管理员登录',
                'auth_required' => true,
                'setup_required' => $setupRequired,
                'login_url' => $loginUrl,
            ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            exit();
        }

        $target = $loginUrl;
        if ($requestUri !== '' && !$setupRequired) {
            $target .= '?redirect=' . rawurlencode($requestUri);
        }
        header('Location: ' . $target, true, 302);
        exit();
    }
}

if (!function_exists('adminLoginSession')) {
    function adminLoginSession(): void
    {
        if (function_exists('session_regenerate_id')) {
            @session_regenerate_id(true);
        }
        $_SESSION['admin_auth_at'] = time();
        $_SESSION['admin_auth_fingerprint'] = hash('sha256', (string) ($_SERVER['HTTP_USER_AGENT'] ?? ''));
        unset($_SESSION['admin_login_attempts'], $_SESSION['admin_login_locked_until']);
    }
}

if (!function_exists('adminLogoutSession')) {
    function adminLogoutSession(): void
    {
        unset($_SESSION['admin_auth_at'], $_SESSION['admin_auth_fingerprint']);
        if (function_exists('session_regenerate_id')) {
            @session_regenerate_id(true);
        }
    }
}

if (!function_exists('adminLoginLockedSeconds')) {
    function adminLoginLockedSeconds(): int
    {
        $until = (int) ($_SESSION['admin_login_locked_until'] ?? 0);
        return max(0, $until - time());
    }
}

if (!function_exists('adminRegisterFailedLogin')) {
    function adminRegisterFailedLogin(): void
    {
        $attempts = (int) ($_SESSION['admin_login_attempts'] ?? 0) + 1;
        $_SESSION['admin_login_attempts'] = $attempts;
        if ($attempts >= 5) {
            $_SESSION['admin_login_locked_until'] = time() + 60;
            $_SESSION['admin_login_attempts'] = 0;
        }
    }
}
