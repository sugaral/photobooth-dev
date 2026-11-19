
<div class="stage stage--loader rotarygroup" data-stage="loader">
    <div class="stage-inner">
        <canvas id="video--sensor"></canvas>
        <div class="stage-image <?=$config['picture']['flip']?>"></div>
        <div class="stage-message"></div>
        <div class="buttonbar buttonbar--bottom"></div>

        <!-- 白色主题半调点阵肖像加载层（完整保留 index v2 动画风格） -->
        <div id="pbCaptureLoader" class="pb-capture-loader" style="display:none;" aria-label="加载中" aria-live="polite">
            <div class="blobs" aria-hidden="true"><i class="b1"></i><i class="b2"></i><i class="b3"></i></div>
            <canvas></canvas>
            <div class="sheen" aria-hidden="true"></div>
            <div class="grain" aria-hidden="true"></div>

            <div class="top">
                <div class="logo"><i></i>NEURAL FACE</div>
                <div class="meta"><span class="ld-stage-no">01</span> / 05</div>
            </div>

            <div class="bottom">
                <div class="pct"><span class="ld-num">0</span><em>%</em></div>
                <div class="info">
                    <div class="ld-stage">检测人脸 · FACE DETECT</div>
                    <div class="sub">AI 抠图 · 换脸引擎初始化</div>
                </div>
            </div>
            <div class="ld-bar"><i></i></div>

            <!-- 加载页内眼镜/重新拍摄提示浮层（替代独立错误弹窗） -->
            <div id="pbLoaderPrompt" class="pb-loader-prompt" style="display:none;" role="alertdialog" aria-modal="true">
                <div class="pb-loader-prompt-card">
                    <div class="pb-loader-prompt-icon" aria-hidden="true">
                        <i class="fa fa-glasses"></i>
                    </div>
                    <h3 class="pb-loader-prompt-title" id="pbLoaderPromptTitle">请取下眼镜，重新开始拍摄</h3>
                    <p class="pb-loader-prompt-sub" id="pbLoaderPromptSub">检测到佩戴眼镜，请先摘下眼镜，再点击下方按钮重新开始拍摄</p>
                    <div class="pb-loader-prompt-actions">
                        <button type="button" class="pb-loader-btn pb-loader-btn--primary" id="pbLoaderRetryBtn">
                            <i class="fa fa-camera"></i> 重新开始拍摄
                        </button>
                        <button type="button" class="pb-loader-btn pb-loader-btn--ghost" id="pbLoaderHomeBtn">
                            <i class="fa fa-home"></i> 返回首页
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- 兼容隐藏占位：AI 时空穿梭与经典精修过渡锚点 -->
        <div id="aiShuttleOverlay" class="ai-shuttle-overlay" style="display:none;" aria-live="assertive">
            <div class="ai-shuttle-backdrop"></div>
            <div class="ai-shuttle-portal">
                <div class="ai-shuttle-ring ring-outer"></div>
                <div class="ai-shuttle-ring ring-middle"></div>
                <div class="ai-shuttle-ring ring-inner">
                    <i class="fa fa-wand-magic-sparkles"></i>
                </div>
                <div class="ai-shuttle-pulse"></div>
            </div>
            <div class="ai-shuttle-content">
                <div class="ai-shuttle-title">✨ 时空折跃变身中</div>
                <div class="ai-shuttle-ticker" id="aiShuttleTicker">
                    <span class="ai-ticker-step active"><i class="fa fa-crosshairs"></i> 正在定位面部 5 维几何关键点...</span>
                </div>
                <div class="ai-shuttle-progress-wrap">
                    <div class="ai-shuttle-progress-bar" id="aiShuttleProgressBar" style="width: 0%;"></div>
                </div>
                <div class="ai-shuttle-percent" id="aiShuttlePercent">0%</div>
                <div class="ai-shuttle-tips">
                    <span>💡 AI 硬件加速中 · 华服即将织就</span>
                </div>
            </div>
        </div>

        <!-- 经典大头贴美颜与模板合成过渡特效 -->
        <div id="classicLoaderOverlay" class="ai-shuttle-overlay classic-shuttle-overlay" style="display:none;" aria-live="assertive">
            <div class="ai-shuttle-backdrop"></div>
            <div class="ai-shuttle-portal">
                <div class="ai-shuttle-ring ring-outer"></div>
                <div class="ai-shuttle-ring ring-middle"></div>
                <div class="ai-shuttle-ring ring-inner" style="background:linear-gradient(135deg, #3B82F6 0%, #8B5CF6 100%);">
                    <i class="fa fa-camera-retro"></i>
                </div>
                <div class="ai-shuttle-pulse"></div>
            </div>
            <div class="ai-shuttle-content">
                <div class="ai-shuttle-title" id="classicLoaderTitle">📸 大头贴美颜精修中</div>
                <div class="ai-shuttle-ticker" id="classicLoaderTicker">
                    <span class="ai-ticker-step active"><i class="fa fa-wand-magic-sparkles"></i> 正在进行智能人像美颜与发丝精修...</span>
                </div>
                <div class="ai-shuttle-progress-wrap">
                    <div class="ai-shuttle-progress-bar" id="classicProgressBar" style="width: 0%;"></div>
                </div>
                <div class="ai-shuttle-percent" id="classicProgressPercent">0%</div>
                <div class="ai-shuttle-tips">
                    <span>💡 GPU 加速人像精修 · 即将呈现最终大片</span>
                </div>
            </div>
        </div>
    </div>
</div>
