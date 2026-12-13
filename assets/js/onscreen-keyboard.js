/*
 * Photobooth on-screen keyboard.
 *
 * The kiosk is touch-only: system keyboards are unreliable, cover the form
 * and are frequently disabled by kiosk browsers. Any input carrying
 * data-pb-keyboard="email|password|text" is made read-only and edited through
 * this overlay instead.
 */
(function () {
    'use strict';

    var root = null;
    var activeInput = null;
    var shift = false;
    var bound = false;

    var rows = [
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '@', '.'],
        ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '_', '-'],
        ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ',', 'BACK'],
        ['SHIFT', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'SPACE', 'CLEAR', 'DONE']
    ];

    var domains = ['@qq.com', '@163.com', '@126.com', '@gmail.com'];

    function styleText() {
        return [
            '.pbk-overlay{position:fixed;inset:0;z-index:2147483000;display:none;align-items:flex-end;justify-content:center;background:rgba(10,12,18,.42);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);}',
            '.pbk-overlay.is-open{display:flex;}',
            '.pbk-panel{width:min(980px,100%);max-height:88vh;overflow:auto;background:#fffdf5;border:3px solid #1a1a1a;border-bottom:0;border-radius:22px 22px 0 0;box-shadow:0 -14px 40px rgba(0,0,0,.28);padding:14px 14px calc(14px + env(safe-area-inset-bottom));font-family:"Microsoft YaHei","PingFang SC",sans-serif;color:#1a1a1a;}',
            '.pbk-head{display:flex;align-items:center;gap:10px;margin:0 2px 10px;}',
            '.pbk-title{font-weight:900;font-size:16px;letter-spacing:.5px;flex:1;}',
            '.pbk-close{border:2px solid #1a1a1a;background:#fff;border-radius:12px;font-size:18px;width:44px;height:40px;font-weight:900;cursor:pointer;}',
            '.pbk-domain{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 10px;scrollbar-width:none;}',
            '.pbk-domain::-webkit-scrollbar{display:none;}',
            '.pbk-domain button{flex:0 0 auto;border:2px solid #1a1a1a;background:#FFD93D;border-radius:999px;padding:8px 12px;font-size:13px;font-weight:800;cursor:pointer;}',
            '.pbk-row{display:flex;gap:6px;margin:6px 0;}',
            '.pbk-key{flex:1 1 0;min-width:0;height:52px;border:2px solid #1a1a1a;border-radius:12px;background:#fff;box-shadow:0 3px 0 #1a1a1a;font-size:18px;font-weight:800;color:#1a1a1a;cursor:pointer;touch-action:manipulation;user-select:none;}',
            '.pbk-key:active{transform:translateY(2px);box-shadow:0 1px 0 #1a1a1a;}',
            '.pbk-key--wide{flex:1.8 1 0;font-size:14px;}',
            '.pbk-key--shift{flex:1.4 1 0;font-size:13px;}',
            '.pbk-key--done{flex:1.6 1 0;background:#1a1a1a;color:#fff;font-size:15px;}',
            '.pbk-key--clear{flex:1.2 1 0;background:#FF6B6B;font-size:13px;}',
            '.pbk-key--back{flex:1.3 1 0;background:#e9e4d8;font-size:13px;}',
            '.pbk-hint{text-align:center;color:#666;font-size:12px;margin-top:8px;}',
            'body.pbk-lock{overflow:hidden;}'
        ].join('');
    }

    function ensureRoot() {
        if (root) {
            return root;
        }
        var style = document.createElement('style');
        style.id = 'pbk-style';
        style.textContent = styleText();
        document.head.appendChild(style);

        root = document.createElement('div');
        root.className = 'pbk-overlay';
        root.id = 'pbkOverlay';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', '屏幕键盘');
        root.innerHTML = '<div class="pbk-panel">' +
            '<div class="pbk-head"><span class="pbk-title">输入</span><button type="button" class="pbk-close" aria-label="关闭键盘">×</button></div>' +
            '<div class="pbk-domain"></div>' +
            '<div class="pbk-rows"></div>' +
            '<div class="pbk-hint">点击按键输入 · 完成后点“完成”</div>' +
            '</div>';
        document.body.appendChild(root);

        root.querySelector('.pbk-close').addEventListener('click', close);
        root.addEventListener('pointerdown', function (event) {
            if (event.target === root) {
                event.preventDefault();
            }
        });
        return root;
    }

    function render() {
        var panel = ensureRoot();
        var domainBar = panel.querySelector('.pbk-domain');
        domainBar.innerHTML = '';
        domains.forEach(function (domain) {
            var button = document.createElement('button');
            button.type = 'button';
            button.textContent = domain;
            button.addEventListener('click', function () {
                applyDomain(domain);
            });
            domainBar.appendChild(button);
        });

        var rowsElement = panel.querySelector('.pbk-rows');
        rowsElement.innerHTML = '';
        rows.forEach(function (row) {
            var rowElement = document.createElement('div');
            rowElement.className = 'pbk-row';
            row.forEach(function (key) {
                var button = document.createElement('button');
                button.type = 'button';
                button.className = 'pbk-key';
                button.dataset.key = key;
                if (key === 'BACK') {
                    button.classList.add('pbk-key--back');
                    button.textContent = '退格';
                } else if (key === 'CLEAR') {
                    button.classList.add('pbk-key--clear');
                    button.textContent = '清空';
                } else if (key === 'DONE') {
                    button.classList.add('pbk-key--done');
                    button.textContent = '完成';
                } else if (key === 'SPACE') {
                    button.classList.add('pbk-key--wide');
                    button.textContent = '空格';
                } else if (key === 'SHIFT') {
                    button.classList.add('pbk-key--shift');
                    button.textContent = shift ? '小写' : '大写';
                } else {
                    button.textContent = shift && /^[a-z]$/.test(key) ? key.toUpperCase() : key;
                }
                button.addEventListener('click', function (event) {
                    event.preventDefault();
                    press(key);
                });
                rowElement.appendChild(button);
            });
            rowsElement.appendChild(rowElement);
        });
    }

    function open(input) {
        if (!input) {
            return;
        }
        activeInput = input;
        input.readOnly = true;
        input.setAttribute('inputmode', 'none');
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('autocorrect', 'off');
        input.setAttribute('autocapitalize', 'off');
        input.setAttribute('spellcheck', 'false');
        ensureRoot().querySelector('.pbk-title').textContent = input.dataset.pbkTitle || '输入';
        ensureRoot().querySelector('.pbk-domain').style.display = input.dataset.pbkKeyboard === 'password' ? 'none' : 'flex';
        render();
        root.classList.add('is-open');
        document.body.classList.add('pbk-lock');
        var first = root.querySelector('.pbk-key');
        if (first) {
            first.focus({ preventScroll: true });
        }
        input.dispatchEvent(new CustomEvent('pbk:open', { bubbles: true }));
    }

    function close() {
        if (!root || !root.classList.contains('is-open')) {
            return;
        }
        root.classList.remove('is-open');
        document.body.classList.remove('pbk-lock');
        if (activeInput) {
            activeInput.dispatchEvent(new CustomEvent('pbk:close', { bubbles: true }));
        }
        activeInput = null;
    }

    function setValue(value) {
        if (!activeInput) {
            return;
        }
        activeInput.value = value;
        activeInput.dispatchEvent(new Event('input', { bubbles: true }));
        activeInput.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function press(key) {
        if (!activeInput) {
            return;
        }
        var value = activeInput.value || '';
        if (key === 'DONE') {
            close();
            return;
        }
        if (key === 'CLEAR') {
            setValue('');
            return;
        }
        if (key === 'BACK') {
            setValue(value.slice(0, -1));
            return;
        }
        if (key === 'SHIFT') {
            shift = !shift;
            render();
            return;
        }
        if (key === 'SPACE') {
            setValue(value + ' ');
            return;
        }
        var character = shift && /^[a-z]$/.test(key) ? key.toUpperCase() : key;
        if (shift && /^[a-z]$/.test(key)) {
            shift = false;
            render();
        }
        setValue(value + character);
    }

    function applyDomain(domain) {
        if (!activeInput) {
            return;
        }
        var value = activeInput.value || '';
        var at = value.indexOf('@');
        if (at >= 0) {
            value = value.slice(0, at);
        }
        setValue(value + domain);
    }

    function bind() {
        if (bound) {
            return;
        }
        bound = true;
        document.addEventListener('focusin', function (event) {
            var input = event.target.closest ? event.target.closest('[data-pb-keyboard]') : null;
            if (!input) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            input.blur();
            open(input);
        }, true);
        document.addEventListener('click', function (event) {
            var input = event.target.closest ? event.target.closest('[data-pb-keyboard]') : null;
            if (!input) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            open(input);
        }, true);
        document.addEventListener('keydown', function (event) {
            if (!activeInput || !root || !root.classList.contains('is-open')) {
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                close();
            } else if (event.key === 'Enter') {
                event.preventDefault();
                close();
            } else if (event.key === 'Backspace') {
                event.preventDefault();
                press('BACK');
            } else if (event.key.length === 1) {
                event.preventDefault();
                setValue((activeInput.value || '') + event.key);
            }
        });
        var observer = new MutationObserver(function (mutations) {
            mutations.forEach(function (mutation) {
                mutation.addedNodes.forEach(function (node) {
                    if (node.nodeType !== 1) {
                        return;
                    }
                    var candidates = [];
                    if (node.matches && node.matches('[data-pb-keyboard]')) {
                        candidates.push(node);
                    }
                    if (node.querySelectorAll) {
                        candidates = candidates.concat(Array.prototype.slice.call(node.querySelectorAll('[data-pb-keyboard]')));
                    }
                    candidates.forEach(function (input) {
                        input.readOnly = true;
                        input.setAttribute('inputmode', 'none');
                        input.setAttribute('autocomplete', 'off');
                        input.setAttribute('autocorrect', 'off');
                        input.setAttribute('autocapitalize', 'off');
                        input.setAttribute('spellcheck', 'false');
                    });
                });
            });
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }

    window.PhotoboothKeyboard = {
        open: open,
        close: close,
        isOpen: function () {
            return Boolean(root && root.classList.contains('is-open'));
        }
    };
})();
