# Photobooth Linux 部署

## 运行要求

- Linux x86_64/arm64
- PHP 8.4+，并启用 `curl`、`mbstring`、`json`、`gd`
- Python 3.10+
- Git、curl
- Chromium、Chrome 或其他浏览器（仅用于显示界面）
- 默认端口：Web `8000`，AI `8001`

## 新机器一键部署

```bash
sudo bash deploy.sh
```

可选参数：

```bash
sudo bash deploy.sh --dir /opt/photobooth
sudo bash deploy.sh --skip-models       # 先部署，稍后下载模型
sudo bash deploy.sh --skip-packages     # 已自行安装系统依赖
sudo bash deploy.sh --cpu               # 强制 CPU 依赖
sudo bash deploy.sh --no-start          # 只部署，不启动
```

脚本会完成：

- 识别 Debian/Ubuntu、Fedora/RHEL、Arch、Alpine 并安装 PHP/Python/git/curl 等依赖
- 克隆或更新 `261221` 分支
- 使用 `bin/composer` 安装 PHP 依赖
- 使用 `npm ci --omit=dev` 安装前端运行库
- 创建 `.venv-ai` 并安装 AI 依赖
- 下载 BiRefNet、RMBG、人脸检测/换脸和 SOTA 模型
- 调用 `start.sh --no-browser` 启动服务

## 安装 Python 环境

```bash
python3 -m venv .venv-ai
. .venv-ai/bin/activate
pip install -r requirements-ai.txt
deactivate
```

如果项目已带 `.venv-ai/bin/python`，可跳过。

## 启动

```bash
chmod +x start.sh stop.sh restart.sh scripts/*.sh
./start.sh
```

服务在后台运行，日志位于：

```text
var/log/ai.stdout.log
var/log/ai.stderr.log
var/log/web.stdout.log
var/log/web.stderr.log
var/log/gateway.log
```

仅启动服务：

```bash
./start.sh --no-browser
```

## 停止 / 重启 / 状态

```bash
./stop.sh
./restart.sh
./scripts/local-services.sh status
```

停止时会终止 Web 网关、PHP worker 和 AI 服务，并清理 `var/run` 下的 PID。

## 自动更新

后台“检查并更新”在 Linux 下执行：

```bash
scripts/auto-update.sh 261221
```

它执行：

1. 备份 `config/my.config.inc.php`
2. `git fetch origin 261221`
3. 比较 `HEAD` 与 `FETCH_HEAD`
4. 相同则返回最新
5. 不同则 `git merge --ff-only FETCH_HEAD`
6. 有 Composer 时安装依赖
7. 写入 `var/run/update-status.json` 和 `var/log/update.log`

手动执行：

```bash
./scripts/auto-update.sh 261221
```

如果更新涉及 Python 服务代码，执行：

```bash
./restart.sh --no-browser
```

## 手机访问

确保防火墙放行 TCP 8000，例如：

```bash
sudo ufw allow 8000/tcp
```

然后手机使用本机局域网 IP 访问。

## 开机自启（可选）

可以用 systemd 管理：

```ini
[Unit]
Description=Photobooth Kiosk
After=network.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=/opt/photobooth
ExecStart=/opt/photobooth/start.sh --no-browser
ExecStop=/opt/photobooth/stop.sh
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

保存为 `/etc/systemd/system/photobooth.service` 后：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now photobooth
```
