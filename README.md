<div align="center">

# 📸 Photobooth AI 智能拍照机系统 (商业旗舰版)

<p align="center">
  <a href="README.md"><b>🇨🇳 简体中文</b></a> |
  <a href="README_EN.md"><b>🇺🇸 English</b></a> |
  <a href="README_JA.md"><b>🇯🇵 日本語</b></a> |
  <a href="README_KO.md"><b>🇰🇷 한국어</b></a>
</p>

</div>

> **商业级双模态智能拍照系统**：经典发丝级大头贴 + AI 时空折跃写真变身 + 韩国人生四格胶片连拍工作台 + 富士晶彩 300 DPI 工业冲印标准
>
> 👤 **项目作者**：sugaral  
> ⚖️ **开源许可证**：[PolyForm Noncommercial 1.0.0](LICENSE) · **商业授权模式（未经授权严禁商用）**

---

## 🐧 Linux 启动、停止与自动更新

新机器一键部署：

```bash
sudo bash deploy.sh
# 或指定目录
sudo bash deploy.sh --dir /opt/photobooth
```

部署脚本会自动安装系统依赖、克隆项目、安装 Composer/npm/Python 依赖、下载 AI 模型并启动服务。

已有项目启动：

```bash
chmod +x start.sh stop.sh restart.sh scripts/*.sh
./start.sh
```

- `./start.sh`：启动 PHP Web 网关和 AI 引擎，默认打开 Chromium 全屏界面
- `./start.sh --no-browser`：只启动服务，不打开浏览器
- `./stop.sh`：停止 Web 与 AI 服务
- `./restart.sh`：重启服务
- `./scripts/local-services.sh status`：查看服务状态
- `./scripts/auto-update.sh 261221`：命令行拉取并更新

Linux 依赖：

```bash
php8.4+  python3.10+  git  curl
.venv-ai/bin/python  # AI 依赖虚拟环境
```

后台“检查并更新”按钮在 Linux 上会自动调用：

```text
scripts/auto-update.sh
```

详细说明见 [docs/LINUX.md](docs/LINUX.md)。


## 🚀 2026-12-21 更新记录（Branch: `261221`）

### Linux 部署与运维
- 新增一键部署脚本 `deploy.sh`，支持自动识别发行版并安装系统依赖、克隆仓库、安装 Composer/npm/Python 依赖、下载 AI 模型与启动服务。
- 新增 Linux 启停与运维脚本：`start.sh`、`stop.sh`、`restart.sh`、`scripts/ensure-prerequisites.sh`、`scripts/local-services.sh`。
- 新增 Linux 部署与运维文档：[docs/LINUX.md](docs/LINUX.md)。

### 跨平台自动更新
- `api/autoUpdate.php` 自动识别操作系统，Linux 下调用 `scripts/auto-update.sh`，Windows 下调用 `scripts/auto-update.ps1`，默认跟踪分支更新至 `261221`。
- `scripts/auto-update.ps1` 与 `scripts/auto-update.sh` 为 `composer install` 增加 `--no-scripts` 参数，避免自动更新时触发非预期脚本。

### 版本管理与模型目录解耦
- 新增根目录 `VERSION`（当前 `261221`），`src/Service/ApplicationService.php` 优先读取发布版本，`package.json` / `package-lock.json` 恢复标准语义化版本 `4.99.0`。
- `bin/download_face_models.py` 与 `bin/download_sota_models.py` 支持通过 `PHOTOBOOTH_FACE_MODELS_DIR` 环境变量自定义模型目录。
- `bin/php_gateway.py` 适配 Linux/Windows 通用多 worker 本地 PHP 网关。

### 纯 GPU / 纯 CPU 推理模式与多核满载调度
- 后台设置（`AI 魔法绿幕`）新增并列的 **纯 GPU 模式（`gpu`）** 与 **纯 CPU 模式（`cpu`）**（纯 GPU 模式严格禁用静默回退 CPU）；自动探测逻辑核心数并提供 `20% / 40% / 60% / 80% / 100%` CPU 占用挡位。
- `bin/matting_core.py`、`bin/rembg_service.py`、`bin/faceswap_core.py` 与 `bin/cuda_init.py` 启用 Windows `ABOVE_NORMAL` 进程优先级、禁用 EcoQoS 节能限频、开启 ONNX Runtime `ORT_PARALLEL` 并行调度与多线程 OpenCV SIMD 缩放，并优先适配 DirectML / CUDA 运行时。

### 五层光学边缘自然融合与双模式人像抠图
- 重构人像抠图与合层管线：柔边 Alpha 线性映射、发丝/衣肩分区去溢色（`matte-v5`）、全亮度双向边缘渗色与双尺度光晕包边、接缝光学微弥散与轮廓防锐化保护；同步在前端 `assets/js/rembg.js` 增加实时环境光包边与背景景深预览。
- 支持快速/精细双模式人像抠图，新增 6 套 2K 半身实景模板（`resources/catalog/portrait-scenes.php`）、4 款开窗纸质相框（`api/paperFrame.php`）及校验脚本 `scripts/verify-showcase-matting.py`、`docs/展机使用与验证.md`。

### 全局深蓝暗色主题统一与界面优化
- 新增 `resources/css/dark-theme.css`、`resources/css/showcase.css` 与暗色管理后台样式 `private/admin-tech.css`，全面统一首页、拍摄台、结果编辑工作台、创意工坊、扫码取照页、屏幕键盘、加载与抠图/重打光 HUD 及管理员登录/后台页面色调。
- 修复首页右侧功能入口缺失，支持首页三入口卡片自适应网格排版。

### 管理后台与展机交互修复
- 将摄像头管理集成至后台设置菜单（`assets/js/admin/cameraManager.js`）；新增眼镜检测开关（`picture[glasses_check]`）与打印总开关（`print[enabled]`）。
- 修复后台关闭美颜、打印等功能后前端及接口仍可调用的权限生效问题。
- 修复邮件发送 `Image not found in database` 与后台测试收件人异常覆写问题，优化屏幕键盘输入可见性与遮罩体验；改进 `scripts/local-services.ps1` 本地服务探活逻辑。


## 🚀 2026-12-14 更新记录（Branch: `261214`）

### 管理后台
- 管理后台全面中文化：导航、设置项、邮件、SMTP、版本与更新界面统一中文。
- 修复后台保存后配置回退默认值的问题：保存操作改为提交设置表单，并统一转换数字/布尔字段类型。
- 邮箱发送成功后自动关闭弹窗，保留成功提示；发送失败保留错误信息便于重试。
- 邮箱测试按钮改为使用当前设置表单，测试收件人、SMTP 主机与授权码均按页面填写值执行。

### 拍摄与编辑
- 移除成片后的“美颜微调”入口与抽屉，拍摄阶段的实时美颜、滤镜和管理后台美颜设置保留。
- 美颜滑杆改为实时预览，关闭抽屉自动保存当前调整。
- 修复创意工坊连拍预览图显示错误：预览改用本次拍摄画布数据，不再依赖可能失效的临时图片。
- “开始拍摄”改为进入拍摄调整界面，用户确认美颜/滤镜后再由工作台启动连拍。

### 主界面
- 主界面增加雷达扫描、粒子、网络连线、扫描光效与数据波形等科技特效。
- 移除装饰性 HUD 文字、数字和中央方框，仅保留视觉特效。

### 自动更新
- 后台版本区域增加“检查并更新”按钮。
- 从 GitHub `sugaral/photobooth-dev` 的 `261214` 分支自动拉取更新。
- 更新前备份本地配置，拉取完成后自动执行 `scripts/auto-update.ps1`，并记录更新状态与日志。
- 修复更新结果提示在浅色后台中出现白底白字、内容不可见的问题；网络失败时改为显示中文原因。


## ✨ 2026-11-19 功能更新记录 (Branch: `phb261119`)

本分支（`phb261119`）围绕 **首页三合一入口重构、背景感知人像重打光与非破坏性抠图工作台、实时 60FPS 光流美颜与 CPU 深度加速** 进行了系统性迭代：

### 1. 三合一首页看板与结果页 UI 统一重构
- **数据驱动三合一入口**：将首页从双模式看板重构为对称三合一体验看板（`template/components/stage.start.php` + `template/components/start.portal_cards.php`），整合【拍摄】【AI 魔法变身照】【创意工坊】三大模式入口。
- **加载动效与权限清理**：新增半调点阵肖像扫描与蜕变加载动画引擎（`assets/js/capture-loader.js` + `template/components/stage.loader.php`），移除冗余旧版登录口令键盘及 `login/` 模块。
- **结果工作台视觉一致化**：统一所有编辑栏按钮、弹窗工具栏与背景模板卡片圆角规范（`16px`），精简抠图工具栏（移除冗余“换背景”按钮），优化移动端/大屏抽屉适配。

### 2. 智能抠图换景解耦与背景感知人像重打光（Relighting）
- **抠图与换景/重打光解耦**：进入“抠图换景”先执行纯人像发丝提取并将默认背景保持纯白，随后再从右侧抽屉秒级切换背景，内置 16 套摄影棚与实景模板（`scene_*.jpg`）。
- **可选背景重打光引擎（`bin/relight_core.py`）**：新增背景感知人像重打光模块，支持 `dpr_lightweight`、`lbm_relighting`、`ic_light` 三种架构；在“确认合层”旁新增同步的 **“是否开始重新匹配光照(cpu模式耗时较久)”** 勾选框，仅由用户按需触发，切换到滤镜或导出操作时保持非破坏性合层，不自动误入重打光流程。
- **进度 HUD 与复开稳定性修复**：动态识别并展示当前 CPU/GPU 推理模式（消除 CPU 模式下误显 GPU 标签与卡死 99%）；修复完成合层后再次点击“抠图换景”因底图异步加载 `photoRect()` 未就绪导致短暂全白及合层回调竞态问题。

### 3. 实时 60FPS 光流美颜与 6 维精修全链路加速
- **60FPS 客户端光流防拖影追踪（`assets/js/faceBeautyTracker.js` + `assets/js/core.js`）**：引入极轻量 `72×40` 灰度块匹配（`computePatchShift`）与亚像素抛物线插值补偿 `/align` 轮询间隙与请求往返位移，轮询间隔降至 `25ms` 并绕过本地代理探测，实现美白与五官随人脸移动零拖尾紧贴；同步优化主线程缓存以消除实时滑块卡顿。
- **自然透亮美白与零光晕遮罩（`assets/js/beautyGl.js` + `bin/beauty_core.py`）**：去除 WebGL 中造成眉毛/眼周伪影黑块的抠洞逻辑与亮阶断崖，采用平滑 YCrCb 肤色色度门控与脸部+窄通道颈部自然过渡（`neck_mask`）；后端 `beauty_core.py` 将面部变形（`cv2.remap`）及磨皮美白计算精确裁剪到人脸+颈部联合 ROI，配合前端请求防抖与 `abort()` 中断，使 CPU 720px 预览微调耗时降至 ~140ms 级。

### 4. 纯 CPU 推理深度优化与 AI 写真眼镜预检
- **CPU 多核推理提速与超时加固（`bin/faceswap_core.py`、`bin/matting_core.py`、`bin/rembg_service.py`）**：启用 ONNX Runtime `ORT_ENABLE_ALL` 图优化与线程绑定（`intra_op_num_threads`），CPU 模式下跳过冗余冷启动虚拟预热，并全面提升 PHP/cURL 超时预算与单模型失败 CPU 降级容错。
- **AI 写真戴眼镜智能预检（`api/glassesCheck.php` + `BeautyEngine.detect_glasses`）**：基于 BiSeNet 语义分割新增眼部镜框区域检测能力，保障 AI 写真融合质量。

---

## 🌟 2026-11-09 重大版本更新记录 (Branch: `phb_1109`)

本分支（`phb_1109`）包含了针对系统底层稳定性、启动自愈、移动热点网络调度及图像合成算法的全面升级：

### 1. 移动热点按需启动（彻底杜绝开机/测试自启）
- **按需拉起机制**：彻底移除了先前本地服务在 `start` 或 `restart` 阶段无条件启动 Windows 移动热点的逻辑。系统在日常开机、开发调试及待机测试时，无线网卡保持休眠与正常网络连接，不再强开热点。
- **全链路非阻塞触发**：
  - 新增 `src/Utility/HotspotUtility.php` 与 `api/hotspotControl.php`，采用 Windows 后台非阻塞管道异步调度 `scripts/enable-hotspot.ps1`，毫秒级响应（约 38ms），不占用 Web 线程，不卡顿页面。
  - 顾客在机台完成拍照并点击**“扫码取照片”**呼出双二维码弹窗时，系统自动在后台异步启动移动热点。
  - 手机扫码访问取照落地页（`photo.php`）、成片下载（`api/download.php`）及二维码请求（`api/qrcode.php`）均配备自动按需保障与 90 秒防抖保护。

### 2. 一键启动脚本全面重构（CMD 封装 + 6层前置环境自动检测安装）
- **双击即用 CMD 入口**：
  - 新增 `start.bat`、`restart.bat`、`stop.bat`，解决 Windows 默认双击 `.ps1` 文件会唤起记事本或受限于 PowerShell 执行策略的问题，支持任意环境双击极速启动。
- **全自动前置依赖自检与自愈安装（`scripts/ensure-prerequisites.ps1`）**：
  1. **系统运行环境**：自动检测 Windows x64 架构与 PowerShell 5.1+ 环境。
  2. **数据与缓存目录**：自动补齐 `data/images`、`data/tmp`、`var/log`、`var/run` 等核心目录并清理孤儿标志。
  3. **PHP 便携环境与必要扩展**：自动校验 `.runtime/php` 运行库及 7 大核心扩展（`curl`、`gd`、`pdo_sqlite`、`mbstring`、`fileinfo`、`zip`、`openssl`），若未激活则自动配置并修复 `php.ini`。
  4. **Python AI 虚拟环境**：自动检测 `.venv-ai`；若项目目录发生变更，自动自愈 `pyvenv.cfg` 中的 Python 根路径；若环境缺失，则自动通过本地基础 Python 进行重建。
  5. **AI 核心科学计算库**：自动检测 `onnxruntime`、`opencv-python`、`numpy`、`Pillow` 等库；若检测到缺失或损毁，全自动调用阿里云高速镜像源执行 `pip install -r requirements-ai.txt` 进行自动安装。
  6. **SOTA AI 抠图换脸模型**：自动校验 `BiRefNet-Portrait`、`RMBG-2.0`、`Buffalo_l` 模型文件，缺失时自动通过国内高速节点下载补全。
- **端口清理与服务就绪检查**：启动时自动回收 8000 与 8001 端口上的孤儿残留进程，启动就绪后自动拉起默认浏览器打开机台主页。

### 3. 图像处理与编辑器交互体验升级
- **SOTA 发丝级人像抠图融合**：
  - 深度整合 BiRefNet 与 RMBG-2.0 双模推理引擎，优先启用 DirectML / CUDA 硬件加速。
  - 在 `bin/matting_core.py` 中引入多频带去杂色融合算法（Defringe）与环境光边缘包裹渲染，消除抠图边缘白边、黑边与溢色。
- **贴纸与文字缩放几何锚点修复**：
  - 重构 `api.initPlacedStickerInteraction` 变换矩阵算法，强制锁定几何中心锚点（`centerOverlayX`, `centerOverlayY`），彻底解决用户双指缩放/鼠标滚轮缩放贴纸及文字时向 `(0, 0)` 坐标漂移的缺陷。
- **界面按钮与抽屉互斥高亮**：
  - 统一编辑栏按钮高对比度激活态，优化经典换背景按钮与抽屉互斥逻辑，关闭弹窗时自动恢复基准原图。

### 4. 工程架构规范化与垃圾文件清理
- **Session 存储隔离**：彻底修复 `lib/boot.php` 此前向项目父目录泄漏 `sessions/` 垃圾文件夹的问题，将会话持久化规范隔离至私有临时目录。
- **代码整洁化**：清理了废弃的测试脚本、临时文件、旧开发配置及非必要编译产物。

---

## 📖 项目简介 (Overview)

Photobooth AI 是针对商业互动摄影、商场自助自拍机、景区汉服写真亭、婚庆宴会及展会活动打造的**工业级双模态智能拍照机系统**。系统深度融合了 **PHP 8 现代商业业务调度核心** 与 **Python 独立 AI/CV 守护微服务**，提供：

1. **经典大头贴摄影**：实时发丝级人像抠图、6 维参数化美颜微调、艺术背景融合与贴纸签名涂鸦；
2. **AI 相机写真摄影**：基于深度人像特征提取与骨相光影迁移算法，实现高保真度古风汉服、婚纱、职场等海量模板一键变身；
3. **全画幅连拍与韩国人生四格**：提供 1x4 Strip 双联胶片与 2x2 四格相纸连拍工作台，支持单张重拍、自由排版与高精度冲印打样。

---

## 🌟 项目核心优势 (Core Advantages)

1. **🎭 双模态极速切换（Dual-Mode Switching）**
   - 告别传统拍照系统单一玩法的局限，单机无缝整合【经典大头贴】与【AI 变身相机】。
   - 首页沉浸式卡片化引导，顾客可自由选择经典发丝抠图拍照或 AI 写真换脸变身。

2. **⚡ 0 毫秒快门折跃与零闪烁体验（Zero-Flash Transition）**
   - 针对传统拍照软件在快门触发与切屏时“黑屏闪烁”或“透出 Windows 桌面/壁纸”的痛点，首创**快门即刻激活折跃遮罩**。
   - 快门释放瞬间（0ms）即刻点亮全屏高科技等待动效，后台异步执行拍摄与处理，成片就绪瞬间平滑揭开，全程零漏光、零背景闪烁。

3. **✂️ 发丝级人像抠图引擎（SOTA Portrait Matting）**
   - 深度集成 **BiRefNet-Portrait** 与 **RMBG-2.0** 双模高精抠图模型，突破复杂背景与发丝边缘羽化难题。
   - 独立抠图工作台支持人像图层自由拖拽、等比缩放、微调位移与一键居中重置。

4. **💄 六维交互式美颜精修系统（6-D Live Face Beauty）**
   - 拥有 **自然磨皮、透亮美白、红润气色、质感清晰、智能大眼、V脸瘦脸** 6 维精密调节。
   - 采用全局紧支撑 $C^2$ 连续位移场无缝形变算法，杜绝传统马赛克与边缘错位；支持单人及最多 10 人合影同步智能美化。

5. **🎞️ 韩国人生四格与胶片连拍工作台（Life4Cuts & Burst Mode）**
   - 独家定制连拍节奏引导与单张重拍机制（6 选 4 自由排版）。
   - 完美适配 2" × 6" 韩国人生四格双联相纸与 4" × 6" 经典四格相纸。

6. **🖨️ 工业级 300 DPI 富士晶彩冲印与材质打样（Commercial Print Proofing）**
   - 标准化工业冲印输出尺寸（600×1800px、1800×1200px 300 DPI）。
   - 内置独家冲印打样弹窗，支持高光相纸、绒面哑光、珠光质感模拟，出血线防裁切指引与防伪暗纹展示。

7. **🚀 智能硬件加速与 DLL 动态挂载（CUDA & cuDNN 9 Bridge）**
   - 配备 `bin/cuda_init.py` 动态探测引擎，消除 Windows 3.8+ 下 ONNX Runtime 无法加载 cuDNN 9 DLL（`[ONNXRuntimeError] : 9`）的顽疾。
   - 深度支持 NVIDIA RTX 30 / 40 / 50 系列最新显卡硬件加速，同时支持无显卡多核 CPU 自动降级运行。

8. **🛡️ Windows 中文路径零障碍兼容（Zero Path Barrier）**
   - 重构图像 I/O 链路，采用内存二进制字节流（`imdecode`/`imencode`）代替底层 ANSI C `fopen`，彻底解决含中文路径运行报错的通病。

---

## 🚀 项目功能性迭代 (Feature Changelog)

| 模块分类 | 功能特性 | 状态 / 标注 | 功能说明 |
| :--- | :--- | :---: | :--- |
| **交互门户** | **三合一入口与全链路加载动效** | 🌟 **【2026-11-19 重磅】** | 重构首页【拍摄 / AI 魔法变身照 / 创意工坊】三合一看板，新增半调点阵肖像加载引擎并统一全界面 `16px` 圆角 |
| **人像重打光** | **背景感知重打光与抠图解耦** | 🌟 **【2026-11-19 重磅】** | 新增 `relight_core.py` 三模重打光架构；抠图默认留白、秒换 16 套实景背景，支持按需勾选光照匹配并修复二次进入白屏 |
| **美颜追踪** | **60FPS 光流跟随与 ROI 提速** | 🌟 **【2026-11-19 升级】** | 新增 `72×40` 客户端光流亚像素位移补偿与滑块防抖；修复眼眉伪影与背景光晕，CPU 美白预览压至 ~140ms 级 |
| **CPU 推理** | **纯 CPU 多核加速与眼镜预检** | 🌟 **【2026-11-19 优化】** | 优化 ONNX CPU 图优化/多线程调度与超时阈值，新增 `glassesCheck.php` 镜框检测并修复 CPU 进度 HUD 显示 |
| **网络调度** | **移动热点按需激活** | 🌟 **【2026-11-09 重磅】** | 彻底移除非下载阶段的自启逻辑，在顾客取照展示双二维码、扫码落地及下载成片时秒级按需拉起并防抖拦截 |
| **运维启动** | **一键启动与全自动自愈检测** | 🌟 **【2026-11-09 重磅】** | CMD 批处理极速入口，集成 6 层前置依赖（PHP扩展、Python环境、AI计算库、SOTA模型等）全自动检测与自愈安装 |
| **图像合成** | **发丝级去杂色与环境光包裹** | 🌟 **【2026-11-09 升级】** | 多频带去杂色融合算法（Defringe）与自然环境光边缘包裹渲染，彻底解决抠图白边、黑边与生硬违和感 |
| **交互几何** | **贴纸文字缩放中心几何锚定** | 🌟 **【2026-11-09 修复】** | 锁定变换几何中心，彻底解决双指/滚轮缩放贴纸及手写签名时向 `(0,0)` 坐标漂移的顽疾 |
| **系统存储** | **会话持久化安全隔离** | 🌟 **【2026-11-09 优化】** | 修复会话向工程父目录泄漏 `sessions/` 垃圾文件夹的问题，规范化隔离至系统私有临时缓存 |
| **AI 写真变身** | **AI 时空折跃写真换脸** | 🌟 **【核心功能】** | 基于 SCRFD+ArcFace+Inswapper 深度骨相特征提取与光影融合，内置男/女古风汉服、婚纱、职场等海量写真模板 |
| **视觉交互** | **快门 0ms 零闪烁折跃遮罩** | 🌟 **【核心功能】** | 快门释放瞬间即刻锁定科技遮罩，成片就绪后 0ms 平滑渐变揭幕，杜绝背景壁纸与黑屏闪烁 |
| **智能美颜** | **六维人像美颜精修引擎** | 🌟 **【核心功能】** | 磨皮、美白、气色、清晰、大眼、瘦脸六大维度微调，支持实时预览与长按对比原图，支持全局默认参数配置 |
| **智能抠图** | **发丝级人像分离与工作台** | 🌟 **【核心功能】** | BiRefNet-Portrait 算法驱动，支持背景自由切换、人像自由拖拽缩放位移、重置与精细烘焙合成 |
| **胶片排版** | **韩国人生四格连拍工作台** | 🌟 **【核心功能】** | 6 连拍抓拍、单张即时重拍、精选 4 格排版、黑白边框定制与 300 DPI 富士双联相纸生成 |
| **成片装扮** | **艺术贴纸与手写签名板** | 🌟 **【核心功能】** | 多分类商用贴纸自由拖拽旋转与层级控制；多色艺术笔触手绘签名与撤销重做栈 |
| **冲印交付** | **商业相纸打样与材质模拟** | 🌟 **【核心功能】** | 光泽高光、哑光绒面、珠光三种相纸质感模拟，毫米级出血线展示与打印机状态直连 |
| **系统底层** | **CUDA / cuDNN 9 智能挂载** | 🌟 **【核心功能】** | 自动化巡检并安全注入 DLL，全面释放 RTX 50/40 显卡算力；支持 CPU 降级自愈 |
| **系统底层** | **Windows 中文路径零障碍** | 🌟 **【核心功能】** | 内存字节流全链路编解码，彻底攻克 Windows 下包含中文路径导致 OpenCV 报错崩溃的顽疾 |
| **基础摄影** | 单拍/倒计时拍摄 | 📦 【原有功能】 | 支持 1~10 秒自定义倒计时、语音 Cheese 提示音与快门动画 |
| **基础色彩** | 经典基础色调滤镜 | 📦 【原有功能】 | 内置黑白、复古、胶片、清爽等基础调色滤镜 |
| **交付渠道** | 二维码扫码取图 | 📦 【原有功能】 | 拍照完成后生成独立二维码，顾客手机扫码即刻高速下载高清成片 |
| **交互展陈** | 本地照片画廊与全屏亭台 | 📦 【原有功能】 | 历史作品流水瀑布流画廊、无人使用时屏保画廊播放、支持热键与外部硬件按钮交互 |
| **设备中控** | 后台系统配置中心 | 📦 【原有功能】 | 提供 Web 端的相机源切换、打印机驱动映射、倒计时参数及系统权限安全管理 |

---

## 💻 运行平台与环境要求 (Platform Requirements)

- **操作系统**：Windows 10 / Windows 11 (64位)
- **Web 运行时**：PHP 8.2 ~ 8.4（内置便携运行库 `.runtime/php`）
  - 必需扩展：`curl`, `gd`, `pdo_sqlite`, `mbstring`, `fileinfo`, `zip`, `openssl`
- **AI/CV 运行时**：Python 3.10 ~ 3.13（使用独立虚拟环境 `.venv-ai`）
- **硬件计算加速**：
  - **GPU 模式（强烈推荐）**：NVIDIA 独立显卡（GTX 1060 以上，推荐 RTX 3060 / 4060 / 5060 等），安装 NVIDIA 显卡驱动及 CUDA 11.8 或 12.x
  - **CPU 模式**：支持多核 CPU（自动多线程并发推理，无需独显即可开箱体验）
- **影像采集设备**：
  - USB 免驱高清网络摄像头（1080P/4K）
  - 单反/微单相机（Canon EOS / Sony / Nikon，搭配 HDMI 采集卡实现顶级画质）
- **交互终端**：横屏（1920×1080）或竖屏（1080×1920）触控一体机、触控屏电脑或普通 PC

---

## 🚦 如何运行项目 (How to Run)

本项目专为 Windows 环境打造了极致便捷的**双击批处理脚本（.bat）**管理机制，开箱即用，无需任何终端知识。

```
 ┌────────────────┐          ┌────────────────┐          ┌────────────────┐
 │   start.bat    │ ───────► │  restart.bat   │ ───────► │    stop.bat    │
 │ (一键启动全套系统) │          │ (一键平滑重启服务) │          │ (一键完全安全退出) │
 └────────────────┘          └────────────────┘          └────────────────┘
```

### 1. 一键启动系统：`start.bat`
双击根目录下的 **`start.bat`**：
1. **6 层环境智能自检**：自动调用 `scripts/ensure-prerequisites.ps1` 进行系统、目录、PHP扩展、Python环境、AI计算依赖及模型权重健康检查；
2. **缺失依赖自动补齐**：若缺少 PHP 扩展自动修复 `php.ini`，若缺少 Python 库自动镜像安装，若缺少模型文件自动多线程加速下载；
3. **端口死锁清理**：自动探测并释放旧的 `8000`（Web）和 `8001`（AI 微服务）端口残留；
4. **启动后台 AI 微服务**：在后台以静默最小化方式拉起 Python 核心算法引擎（监听 `127.0.0.1:8001`）；
5. **启动 Web 前端服务并自动切屏**：拉起 PHP 内置服务器（`127.0.0.1:8000`），在服务就绪后**自动调用默认浏览器窗口打开拍照系统主页**；
6. 窗口测试模式下，可随时按键盘 `F12` 打开浏览器控制台查看完整运行日志。

### 2. 一键服务重启：`restart.bat`
修改配置或调试后，双击根目录下的 **`restart.bat`** 即可快速重启 Web 及 AI 进程。

### 3. 一键完全关闭：`stop.bat`
拍摄结束或需要关机时，双击根目录下的 **`stop.bat`**：
1. **释放 Web 端口**：安全关闭 8000 端口上的 PHP 服务；
2. **释放 AI 微服务**：安全关闭 8001 端口上的 Python AI 进程；
3. **彻底清理孤儿进程**：深度扫描并杀灭残留的算法微服务与后台进程，彻底释放显存、内存与摄像头句柄。

---

## 📂 项目结构说明 (Directory Structure)

```text
photobooth-dev/
├── start.bat                   # 🚀【一键启动】Photobooth 全套系统 (CMD极速入口)
├── restart.bat                 # 🔄【一键重启】平滑重启 Web 与 AI 服务
├── stop.bat                    # 🛑【一键关闭】完全释放端口、进程与硬件句柄
├── start.ps1 / restart.ps1     # 核心 PowerShell 启动编排脚本
├── stop.ps1                    # 核心 PowerShell 停止与孤儿清理脚本
├── scripts/                    # 系统核心运维与驱动脚本
│   ├── ensure-prerequisites.ps1# 6 层前置环境自动检测与安装自愈脚本
│   ├── local-services.ps1      # Web 与 AI 后台守护进程管理器
│   ├── enable-hotspot.ps1      # WinRT 移动热点底层配置驱动
│   └── local-router.php        # 内置 PHP 本地静态资源路由
├── api/                        # PHP 商业业务后端 API 路由
│   ├── hotspotControl.php      # 移动热点按需启动控制接口
│   ├── applyEffects.php        # 经典大头贴发丝抠图、美颜与滤镜合成
│   ├── capture.php             # 硬件摄像头快门抓拍与画布存储
│   ├── faceswapProcess.php     # AI 写真变身换脸调度入口
│   ├── qrcode.php              # 取照/Wi-Fi 双二维码动态生成
│   ├── download.php            # 手机端极速出图下载端点
│   └── settings.php            # 系统前台配置热分发接口
├── assets/                     # 前端工程化静态构建资产
│   ├── js/                     # 前端核心业务逻辑脚本 (core.js, beauty.js, rembg.js, editor-ui.js 等)
│   └── sass/                   # SCSS 样式源码与组件样式
├── bin/                        # Python AI/CV 独立算法微服务
│   ├── ai_runtime.py           # 虚拟环境与跨进程热加载引导
│   ├── beauty_core.py          # 6 维人像美颜、MediaPipe 拓扑、C2 位移场形变
│   ├── cuda_init.py            # CUDA & cuDNN 9 DLL 动态自动发现与安全注入引擎
│   ├── faceswap_core.py        # SCRFD + ArcFace + Inswapper 换脸写真算法
│   ├── matting_core.py         # SOTA 抠图、多频去杂色与自然环境光融合算法
│   ├── rembg_service.py        # 常驻微服务守护进程 (端口 8001)
│   └── download_models.py      # AI 模型镜像断点续传下载器
├── config/                     # 系统核心配置与设备参数 (my.config.inc.php)
├── data/                       # 照片数据存储目录 (images/ 原片与成片, tmp/ 处理缓存)
├── lib/                        # PHP 核心处理与图像渲染库
├── private/                    # 商业定制样式覆盖层 (overrides.css, editor-upgrade.css)
├── resources/                  # 运行时前端资源库
│   ├── img/                    # 界面图标、相纸贴纸素材、AI 写真模板库
│   │   ├── stickers/           # 装扮贴纸库
│   │   └── templates_ai/       # AI 写真变身模板 (男装/女装/汉服/婚纱等)
│   ├── js/                     # 生产环境运行 JS 脚本
│   └── lang/                   # 国际化语言包 (zh.json, en.json)
├── src/                        # PHP 现代化命名空间服务架构 (Service, Utility, Model)
├── template/                   # 界面视图组件模板 (Studio 拍摄、Loader 等待、Result 结果页等)
├── README.md                   # 📄 本项目说明文档 (含 2026-11-09 最新更新记录)
└── composer.json               # PHP 依赖包配置描述
```

---

## ⚖️ 开源协议与商业授权声明 (License & Commercial Terms)

- **项目作者**：**sugaral** (GitHub: [sugaral](https://github.com/sugaral))
- **开源许可证**：本项目遵循 **[PolyForm Noncommercial License 1.0.0](LICENSE)** 非商用开源协议。
  - **允许行为**：个人学习、非营利性学术研究、个人本地测试与代码评估完全免费。
  - **严禁未经授权商用**：未经作者正式书面授权，**严禁将本项目源码、编译文件或其衍生版本用于任何商业营利目的**。包括但不限于：
    1. 部署于商用自助拍照亭、大头贴机、照相馆商用终端提供收费服务；
    2. 将本系统与商业硬件/一体机打包出租或转售；
    3. 基于本系统向付费客户提供 AI 写真换脸、相纸冲印收费服务。
- **获取商业授权**：如需商业部署、定制开发、企业采购或商业运营授权，请通过 GitHub 联系作者 **[sugaral](https://github.com/sugaral)** 获取正式商业授权证书与专属技术支持。
