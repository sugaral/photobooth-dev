# Windows 本地部署记录（2026-11-23）

项目目录：`D:\photobooth`。

## 当前版本与启动

- 来源：`https://github.com/sugaral/photobooth-dev.git` 的 `phb261119` 分支。
- 提交：`70aa9af6e8d87f541b4c74503f92dc5142d94dc5`，作者 `wang-shuo0702`，提交时间 2026-11-19 18:26:22（北京时间）。
- 本地分支：`codex/local-deploy-2026-11-23`，跟踪 `origin/phb261119`。
- 远程 `main` 最新提交只保留 Markdown 文档，不作为应用部署来源。
- 双击 `start.bat` 启动，`stop.bat` 停止，`restart.bat` 重启。
- 首页：<http://127.0.0.1:8000/>；后台：<http://127.0.0.1:8000/admin/>。
- AI 就绪接口：<http://127.0.0.1:8001/ready>。

## 本机适配

保留原 `config/my.config.inc.php`，包括 CUDA、屏保、美颜和二维码设置。三个批处理启动器使用 PowerShell 绝对路径，并为子进程补齐 Windows 系统 PATH，解决本机 `powershell.exe` 找不到的问题。适配未提交、未推送远程。

沿用 `.runtime/php`、`.runtime/python`、`.venv-ai`、`node_modules`、`vendor` 和原 AI 模型。PHP、前端及原 AI 依赖清单与之前一致，使用发布分支已编译的前端资源。

已补齐默认 DPR 补光模型：

- 原始权重：<https://raw.githubusercontent.com/zhhoper/DPR/master/trained_model/trained_model_03.t7>，保存到 `models/relighting/dpr/trained_model_03.t7`。
- 使用 `torch==2.5.1+cpu` 安全加载权重并转换为 `models/relighting/dpr/dpr_512.onnx`，实际推理使用 ONNX Runtime。
- 新增 Python 依赖安装命令：`uv pip install --python .venv-ai/Scripts/python.exe --index-url https://download.pytorch.org/whl/cpu torch==2.5.1+cpu`。
- LBM 与 IC-Light 的大型可选模型未安装；当前使用默认 `dpr_lightweight`。这两项不作为已验证功能。

## 备份与恢复

- 更新前代码恢复分支：`codex/local-before-deploy-2026-11-23`，指向 `e7f60cc`。
- 数据和配置备份：`D:\photobooth-local-backup-2026-11-23`，包含 `config`、`data`、`private`、`picture`、`output`、`tmp` 和旧服务状态记录。
- 原有本机忽略规则追加保存在 `.git/info/exclude`，防止新版缩减 `.gitignore` 后将旧虚拟环境等误加入提交。
- 恢复旧版本前先停止服务、保存本地适配，再切换恢复分支；勿使用强制重置或清理未跟踪文件。

## 已验证范围

首页、后台、三个拍摄入口、16 张新增场景模板与屏保接口正常，浏览器检查未发现脚本错误或本地资源 HTTP 错误。AI 服务就绪；BiRefNet 抠图和带默认 DPR 补光的合成接口成功。美颜接口返回成功，但所用样图未识别人脸，不代表人脸美颜效果已验证。

启动与重启脚本已实测。原照片、缩略图、屏保和 `picture` 素材与备份的 SHA-256 一致。浏览器入口检查使用模拟摄像头；实体相机、打印机和手机热点扫码未验证。

部署验证脚本、截图与样图输出：`D:\photobooth-deploy-2026-11-23`。服务日志：`var/log/`。
