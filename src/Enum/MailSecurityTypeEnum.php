<?php

declare(strict_types=1);

namespace Photobooth\Enum;

use Photobooth\Enum\Interface\LabelInterface;

enum MailSecurityTypeEnum: string implements LabelInterface
{
    case SSL = 'ssl';
    case TLS = 'tls';

    public function label(): string
    {
        return match($this) {
            self::SSL => 'SSL - 安全套接层',
            self::TLS => 'TLS - 传输层安全',
        };
    }
}
