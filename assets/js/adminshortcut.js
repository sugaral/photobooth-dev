/* Hidden administrator entry: press and hold for 1.5s.
 * The actual authentication happens on admin/login.php; this only avoids a
 * visible settings button on the customer-facing screen. */
(function () {
    'use strict';
    var HOLD_MS = 1500;
    var timer = null;
    var fired = false;

    function target() {
        return document.querySelector('.adminshortcut');
    }

    function clear() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    }

    function start(event) {
        if (event) {
            event.preventDefault();
        }
        var button = target();
        if (!button) {
            return;
        }
        fired = false;
        button.classList.add('is-holding');
        clear();
        timer = setTimeout(function () {
            fired = true;
            button.classList.remove('is-holding');
            window.location.href = 'admin/login.php';
        }, HOLD_MS);
    }

    function cancel(event) {
        if (event && event.type === 'pointerup' && fired) {
            event.preventDefault();
        }
        var button = target();
        if (button) {
            button.classList.remove('is-holding');
        }
        clear();
    }

    function bind() {
        var button = target();
        if (!button) {
            return;
        }
        button.addEventListener('pointerdown', start);
        button.addEventListener('pointerup', cancel);
        button.addEventListener('pointercancel', cancel);
        button.addEventListener('pointerleave', cancel);
        button.addEventListener('contextmenu', function (event) {
            event.preventDefault();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();
