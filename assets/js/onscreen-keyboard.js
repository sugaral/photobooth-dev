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
    var isPasswordMode = false;
    var showPassword = false;

    var rows = [
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '@', '.'],
        ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '_', '-'],
        ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ',', 'BACK'],
        ['SHIFT', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'SPACE', 'CLEAR', 'DONE']
    ];

    var domains = ['@qq.com', '@163.com', '@126.com', '@gmail.com'];

    function styleText() {
        return [
            '.pbk-overlay{position:fixed;inset:0;z-index:2147483000;display:none;align-items:flex-end;justify-content:center;background:transparent;pointer-events:none;}',
            '.pbk-overlay.is-open{display:flex;}',
            '.pbk-panel{width:min(980px,100%);max-height:88vh;overflow:auto;background:rgba(10,24,44,0.97);border:1px solid rgba(166,206,238,0.28);border-bottom:0;border-radius:22px 22px 0 0;box-shadow:0 -18px 48px rgba(0,0,0,.62);padding:14px 14px calc(14px + env(safe-area-inset-bottom));font-family:"Microsoft YaHei","PingFang SC",sans-serif;color:#edf8ff;pointer-events:auto;backdrop-filter:blur(14px);}',
            '.pbk-head{display:flex;align-items:center;gap:10px;margin:0 2px 10px;}',
            '.pbk-title{font-weight:800;font-size:16px;letter-spacing:.5px;flex:1;color:#edf8ff;}',
            '.pbk-close{border:1px solid rgba(166,206,238,0.28);background:#142a48;color:#edf8ff;border-radius:12px;font-size:18px;width:44px;height:40px;font-weight:800;cursor:pointer;}',
            '.pbk-preview{display:flex;align-items:center;gap:10px;min-height:48px;margin:0 2px 10px;padding:8px 12px;border:1px solid rgba(109,249,220,0.38);border-radius:12px;background:#071422;box-sizing:border-box;}',
            '.pbk-preview-text{flex:1 1 auto;min-width:0;font-size:20px;font-weight:700;line-height:1.3;color:#edf8ff;word-break:break-all;white-space:pre-wrap;}',
            '.pbk-preview-text.is-empty{color:#7191b2;font-weight:500;}',
            '.pbk-cursor{display:inline-block;width:2px;height:1.1em;background:#6df9dc;vertical-align:text-bottom;margin-left:1px;animation:pbkBlink 1s steps(1) infinite;}',
            '@keyframes pbkBlink{0%,49%{opacity:1;}50%,100%{opacity:0;}}',
            '.pbk-eye{flex:0 0 auto;border:1px solid rgba(166,206,238,0.28);background:#142a48;border-radius:10px;padding:6px 12px;font-size:13px;font-weight:700;color:#edf8ff;cursor:pointer;display:none;}',
            '.pbk-eye.is-visible{display:inline-flex;align-items:center;justify-content:center;}',
            '.pbk-domain{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 10px;scrollbar-width:none;}',
            '.pbk-domain::-webkit-scrollbar{display:none;}',
            '.pbk-domain button{flex:0 0 auto;border:1px solid rgba(109,249,220,0.4);background:rgba(56,189,248,0.16);color:#edf8ff;border-radius:999px;padding:8px 12px;font-size:13px;font-weight:700;cursor:pointer;}',
            '.pbk-row{display:flex;gap:6px;margin:6px 0;}',
            '.pbk-key{flex:1 1 0;min-width:0;height:52px;border:1px solid rgba(166,206,238,0.24);border-radius:12px;background:#142a48;box-shadow:0 3px 0 rgba(0,0,0,0.45);font-size:18px;font-weight:700;color:#edf8ff;cursor:pointer;touch-action:manipulation;user-select:none;}',
            '.pbk-key:active{transform:translateY(2px);box-shadow:0 1px 0 rgba(0,0,0,0.45);background:#1d3a61;}',
            '.pbk-key--wide{flex:1.8 1 0;font-size:14px;}',
            '.pbk-key--shift{flex:1.4 1 0;font-size:13px;background:#0f223b;}',
            '.pbk-key--done{flex:1.6 1 0;background:linear-gradient(135deg,#2563eb,#38bdf8);border-color:rgba(147,197,253,0.65);color:#fff;font-size:15px;}',
            '.pbk-key--clear{flex:1.2 1 0;background:rgba(239,68,68,0.24);border-color:rgba(248,113,113,0.45);color:#fca5a5;font-size:13px;}',
            '.pbk-key--back{flex:1.3 1 0;background:#1c3252;font-size:13px;color:#cbd5e1;}',
            '.pbk-hint{text-align:center;color:#9db7d4;font-size:12px;margin-top:8px;}',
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
            '<div class="pbk-preview"><span class="pbk-preview-text"></span><button type="button" class="pbk-eye" aria-label="显示或隐藏密码">显示</button></div>' +
            '<div class="pbk-domain"></div>' +
            '<div class="pbk-rows"></div>' +
            '<div class="pbk-hint">点击按键输入 · 完成后点“完成”</div>' +
            '</div>';
        document.body.appendChild(root);

        root.querySelector('.pbk-close').addEventListener('click', close);
        root.querySelector('.pbk-eye').addEventListener('click', function (event) {
            event.preventDefault();
            showPassword = !showPassword;
            updatePreview();
        });
        return root;
    }

    function updatePreview() {
        if (!root) {
            return;
        }
        var previewTextEl = root.querySelector('.pbk-preview-text');
        var eyeBtn = root.querySelector('.pbk-eye');
        if (!previewTextEl) {
            return;
        }
        var rawValue = activeInput ? (activeInput.value || '') : '';
        var displayValue = isPasswordMode && !showPassword
            ? new Array(rawValue.length + 1).join('•')
            : rawValue;

        if (eyeBtn) {
            eyeBtn.classList.toggle('is-visible', isPasswordMode);
            eyeBtn.textContent = showPassword ? '隐藏' : '显示';
        }

        previewTextEl.textContent = '';
        if (displayValue === '') {
            previewTextEl.classList.add('is-empty');
            var cursorEmpty = document.createElement('span');
            cursorEmpty.className = 'pbk-cursor';
            previewTextEl.appendChild(cursorEmpty);
            var placeholderText = (activeInput && activeInput.getAttribute('placeholder')) || '请输入内容…';
            previewTextEl.appendChild(document.createTextNode(placeholderText));
        } else {
            previewTextEl.classList.remove('is-empty');
            previewTextEl.appendChild(document.createTextNode(displayValue));
            var cursor = document.createElement('span');
            cursor.className = 'pbk-cursor';
            previewTextEl.appendChild(cursor);
        }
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
        var kbMode = input.dataset.pbKeyboard || input.dataset.pbkKeyboard || (input.type === 'password' ? 'password' : 'text');
        var kbTitle = input.dataset.pbTitle || input.dataset.pbkTitle || '输入';
        isPasswordMode = kbMode === 'password' || input.type === 'password';
        showPassword = false;
        input.readOnly = true;
        input.setAttribute('inputmode', 'none');
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('autocorrect', 'off');
        input.setAttribute('autocapitalize', 'off');
        input.setAttribute('spellcheck', 'false');
        ensureRoot().querySelector('.pbk-title').textContent = kbTitle;
        ensureRoot().querySelector('.pbk-domain').style.display = isPasswordMode ? 'none' : 'flex';
        render();
        updatePreview();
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
        isPasswordMode = false;
        showPassword = false;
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
        updatePreview();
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
        document.addEventListener('pointerdown', function (event) {
            if (!root || !root.classList.contains('is-open')) {
                return;
            }
            var target = event.target;
            if (!target || !target.closest) {
                return;
            }
            if (target.closest('.pbk-panel') || target.closest('[data-pb-keyboard]')) {
                return;
            }
            close();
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
