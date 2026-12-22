/* globals openToast */
$(function () {
    const $root = $('#adminCameraManager');
    if ($root.length === 0) {
        return;
    }

    const $select = $('#adminCameraSelect');
    const $hint = $('#adminCameraHint');
    const $savedLabel = $('#adminCameraSavedLabel');
    const $refreshBtn = $('#adminCameraRefreshBtn');
    const $previewBtn = $('#adminCameraPreviewBtn');
    const $saveBtn = $('#adminCameraSaveBtn');
    const $resetBtn = $('#adminCameraResetBtn');
    const $previewWrap = $('#adminCameraPreviewWrap');
    const $resolutionBadge = $('#adminCameraResolutionBadge');
    const videoEl = document.getElementById('adminCameraPreviewVideo');

    const API_URL = '../api/cameraConfig.php';
    const LS_ID = 'photobooth_preferred_camera_id';
    const LS_LEGACY_ID = 'photobooth_preferred_camera';
    const LS_LABEL = 'photobooth_preferred_camera_label';

    let activeStream = null;
    let previewActive = false;
    let savedCamera = {
        id: String($savedLabel.attr('data-saved-id') || '').trim(),
        label: String($savedLabel.attr('data-saved-label') || '').trim()
    };

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function setHint(iconClass, color, message) {
        $hint.html(
            '<i class="' +
                iconClass +
                '" style="color:' +
                color +
                '"></i><span>' +
                escapeHtml(message) +
                '</span>'
        );
    }

    function updateSavedDisplay(cam) {
        savedCamera = {
            id: String((cam && cam.id) || '').trim(),
            label: String((cam && cam.label) || '').trim()
        };
        const display = savedCamera.label || savedCamera.id || '自动选择（系统默认）';
        $savedLabel
            .attr('data-saved-id', savedCamera.id)
            .attr('data-saved-label', savedCamera.label)
            .text(display);
    }

    function getEffectivePreferred() {
        if (savedCamera.id || savedCamera.label) {
            return savedCamera;
        }
        try {
            return {
                id: localStorage.getItem(LS_ID) || localStorage.getItem(LS_LEGACY_ID) || '',
                label: localStorage.getItem(LS_LABEL) || ''
            };
        } catch (e) {
            return { id: '', label: '' };
        }
    }

    function syncLocalStorage(id, label) {
        try {
            if (id) {
                localStorage.setItem(LS_ID, id);
                localStorage.setItem(LS_LEGACY_ID, id);
                if (label) {
                    localStorage.setItem(LS_LABEL, label);
                } else {
                    localStorage.removeItem(LS_LABEL);
                }
            } else {
                localStorage.removeItem(LS_ID);
                localStorage.removeItem(LS_LEGACY_ID);
                localStorage.removeItem(LS_LABEL);
            }
        } catch (e) {
            // ignore storage errors
        }
    }

    function stopPreview() {
        if (activeStream) {
            activeStream.getTracks().forEach(function (track) {
                try {
                    track.stop();
                } catch (e) {
                    // ignore
                }
            });
            activeStream = null;
        }
        if (videoEl) {
            try {
                videoEl.srcObject = null;
            } catch (e) {
                // ignore
            }
        }
        previewActive = false;
        $previewWrap.addClass('hidden');
        $resolutionBadge.text('');
        $previewBtn.html('<i class="fa fa-play"></i><span>开启预览测试</span>');
    }

    function applyPreviewTransform() {
        if (!videoEl) {
            return;
        }
        const flip = String($('select[name="preview[flip]"]').val() || 'off');
        let transform = '';
        if (flip === 'flip-horizontal') {
            transform = 'scaleX(-1)';
        } else if (flip === 'flip-vertical') {
            transform = 'scaleY(-1)';
        }
        videoEl.style.transform = transform;
    }

    function updateResolutionBadge(label) {
        if (!videoEl) {
            return;
        }
        const w = videoEl.videoWidth || 0;
        const h = videoEl.videoHeight || 0;
        const parts = [];
        if (w > 0 && h > 0) {
            parts.push(w + ' × ' + h);
        }
        if (label) {
            parts.push(label);
        }
        $resolutionBadge.text(parts.join(' | '));
    }

    function getSelectedOptionInfo() {
        const val = String($select.val() || '');
        const $opt = $select.find('option:selected');
        const label = String($opt.attr('data-label') || $opt.text() || '').trim();
        return {
            id: val,
            label: val ? label : ''
        };
    }

    function listVideoInputs() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
            return Promise.resolve([]);
        }
        return navigator.mediaDevices.enumerateDevices().then(function (devices) {
            return devices.filter(function (d) {
                return d.kind === 'videoinput';
            });
        });
    }

    function unlockLabelsAndEnumerate() {
        return listVideoInputs().then(function (devices) {
            const hasLabels = devices.some(function (d) {
                return Boolean(d.label);
            });
            if (hasLabels || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                return devices;
            }
            return navigator.mediaDevices
                .getUserMedia({ video: true, audio: false })
                .then(function (stream) {
                    stream.getTracks().forEach(function (t) {
                        t.stop();
                    });
                    return new Promise(function (resolve) {
                        setTimeout(resolve, 200);
                    });
                })
                .catch(function () {
                    // User denied or camera busy; fall back to passive list
                })
                .then(listVideoInputs);
        });
    }

    function renderCameraOptions(devices) {
        $select.empty();
        if (!devices || devices.length === 0) {
            $select.append($('<option>').val('').text('未检测到可用摄像头'));
            setHint('fa fa-triangle-exclamation', '#ef4444', '未检测到视频输入设备，请检查摄像头连接或浏览器权限');
            return;
        }

        const pref = getEffectivePreferred();
        let matchedIndex = -1;

        devices.forEach(function (cam, index) {
            const fallbackLabel = '摄像头 ' + (index + 1);
            const label = cam.label || fallbackLabel;
            const $opt = $('<option>').val(cam.deviceId).text(label).attr('data-label', label);
            if (pref.id && cam.deviceId === pref.id) {
                matchedIndex = index;
            } else if (
                matchedIndex === -1 &&
                pref.label &&
                label.toLowerCase().indexOf(pref.label.toLowerCase()) !== -1
            ) {
                matchedIndex = index;
            }
            $select.append($opt);
        });

        if (matchedIndex >= 0) {
            $select.val(devices[matchedIndex].deviceId);
        } else {
            $select.val(devices[0].deviceId);
        }

        const hasEmptyLabels = devices.some(function (d) {
            return !d.label;
        });
        if (hasEmptyLabels) {
            setHint(
                'fa fa-info-circle',
                '#f59e0b',
                '已检测到 ' + devices.length + ' 个设备，点击“刷新设备”或“开启预览测试”可显示完整设备名称'
            );
        } else {
            setHint('fa fa-circle-check', '#10b981', '共检测到 ' + devices.length + ' 个可用摄像头设备');
        }
    }

    function refreshDevices(unlockLabels) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
            $select.empty().append($('<option>').val('').text('当前环境不支持枚举摄像头'));
            setHint('fa fa-triangle-exclamation', '#ef4444', '请使用 localhost 或 HTTPS 访问以启用摄像头检测');
            return Promise.resolve();
        }
        $refreshBtn.prop('disabled', true);
        setHint('fa fa-spinner fa-spin', '#6b7280', '正在读取系统摄像头设备...');
        const promise = unlockLabels ? unlockLabelsAndEnumerate() : listVideoInputs();
        return promise
            .then(function (devices) {
                renderCameraOptions(devices);
            })
            .catch(function (err) {
                $select.empty().append($('<option>').val('').text('检测摄像头失败'));
                setHint('fa fa-triangle-exclamation', '#ef4444', '读取摄像头失败：' + (err && err.message ? err.message : err));
            })
            .finally(function () {
                $refreshBtn.prop('disabled', false);
            });
    }

    function startPreview() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !videoEl) {
            setHint('fa fa-triangle-exclamation', '#ef4444', '当前浏览器不支持摄像头预览');
            return;
        }
        stopPreview();

        const selected = getSelectedOptionInfo();
        const reqWidth = parseInt($('input[name="preview[videoWidth]"]').val(), 10) || 0;
        const reqHeight = parseInt($('input[name="preview[videoHeight]"]').val(), 10) || 0;

        const baseConstraint = {};
        if (selected.id) {
            baseConstraint.deviceId = { exact: selected.id };
        }
        if (reqWidth > 0) {
            baseConstraint.width = { ideal: reqWidth };
        }
        if (reqHeight > 0) {
            baseConstraint.height = { ideal: reqHeight };
        }

        const attempts = [
            Object.keys(baseConstraint).length ? baseConstraint : true,
            selected.id ? { deviceId: { ideal: selected.id } } : true,
            true
        ];

        $previewBtn.prop('disabled', true);
        setHint('fa fa-spinner fa-spin', '#6b7280', '正在打开摄像头预览...');

        function tryAttempt(idx) {
            if (idx >= attempts.length) {
                return Promise.reject(new Error('无法打开所选摄像头'));
            }
            return navigator.mediaDevices
                .getUserMedia({ video: attempts[idx], audio: false })
                .catch(function () {
                    return tryAttempt(idx + 1);
                });
        }

        tryAttempt(0)
            .then(function (stream) {
                activeStream = stream;
                previewActive = true;
                videoEl.muted = true;
                videoEl.srcObject = stream;
                applyPreviewTransform();
                $previewWrap.removeClass('hidden');
                $previewBtn.html('<i class="fa fa-stop"></i><span>停止预览</span>');

                const track = stream.getVideoTracks()[0];
                const trackLabel = (track && track.label) || selected.label || '';
                videoEl.onloadedmetadata = function () {
                    updateResolutionBadge(trackLabel);
                };
                const playPromise = videoEl.play();
                if (playPromise && typeof playPromise.catch === 'function') {
                    playPromise.catch(function () {});
                }
                updateResolutionBadge(trackLabel);
                setHint('fa fa-circle-check', '#10b981', '预览已开启：' + (trackLabel || '默认摄像头'));

                // Re-enumerate passively so labels fill in after permission granted
                listVideoInputs().then(function (devices) {
                    const prevId = selected.id;
                    renderCameraOptions(devices);
                    if (prevId && $select.find('option[value="' + prevId.replace(/"/g, '\\"') + '"]').length > 0) {
                        $select.val(prevId);
                    }
                });
            })
            .catch(function (err) {
                stopPreview();
                setHint('fa fa-circle-exclamation', '#ef4444', '打开预览失败：' + (err && err.message ? err.message : err));
                if (typeof openToast === 'function') {
                    openToast('无法打开摄像头预览，请检查设备是否被占用或权限设置', 'isError', 3000);
                }
            })
            .finally(function () {
                $previewBtn.prop('disabled', false);
            });
    }

    function saveCameraPreference(id, label, successMsg) {
        $saveBtn.prop('disabled', true);
        $resetBtn.prop('disabled', true);
        fetch(API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8'
            },
            body: JSON.stringify({ id: id, label: label })
        })
            .then(function (res) {
                return res.json();
            })
            .then(function (data) {
                if (!data || !data.success) {
                    throw new Error((data && data.error) || '保存失败');
                }
                updateSavedDisplay(data.camera || { id: id, label: label });
                syncLocalStorage(id, label);
                setHint(
                    'fa fa-circle-check',
                    '#10b981',
                    id ? '已设为默认摄像头：' + (label || id) : '已恢复自动选择系统默认摄像头'
                );
                if (typeof openToast === 'function') {
                    openToast(successMsg, 'isSuccess', 2500);
                }
            })
            .catch(function (err) {
                setHint('fa fa-circle-exclamation', '#ef4444', '保存失败：' + (err && err.message ? err.message : err));
                if (typeof openToast === 'function') {
                    openToast('保存摄像头设置失败', 'isError', 3000);
                }
            })
            .finally(function () {
                $saveBtn.prop('disabled', false);
                $resetBtn.prop('disabled', false);
            });
    }

    // Bind events
    $refreshBtn.on('click', function () {
        refreshDevices(true);
    });

    $previewBtn.on('click', function () {
        if (previewActive) {
            stopPreview();
            setHint('fa fa-info-circle', '#6b7280', '预览已关闭');
        } else {
            startPreview();
        }
    });

    $select.on('change', function () {
        if (previewActive) {
            startPreview();
        }
    });

    $('select[name="preview[flip]"]').on('change', function () {
        applyPreviewTransform();
    });

    $saveBtn.on('click', function () {
        const selected = getSelectedOptionInfo();
        if (!selected.id) {
            setHint('fa fa-triangle-exclamation', '#f59e0b', '请先选择一个可用摄像头设备');
            return;
        }
        saveCameraPreference(selected.id, selected.label, '默认摄像头已保存');
    });

    $resetBtn.on('click', function () {
        saveCameraPreference('', '', '已恢复自动选择摄像头');
    });

    window.addEventListener('beforeunload', stopPreview);
    window.addEventListener('pagehide', stopPreview);

    // Initial load: fetch saved server preference, then passively enumerate devices
    fetch(API_URL, { cache: 'no-store' })
        .then(function (res) {
            return res.json();
        })
        .then(function (data) {
            if (data && data.success && data.camera) {
                updateSavedDisplay(data.camera);
            }
        })
        .catch(function () {
            // keep server-rendered value
        })
        .finally(function () {
            refreshDevices(false);
        });
});
