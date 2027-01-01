# PerioChart 单机版（Windows 服务）

前后端一体的院内单机部署：一台 Windows 电脑装上后作为服务器，
院内其他电脑用浏览器访问 `http://<服务器IP>:8080` 即可注册、登录、
录入牙周检查表。不需要 Docker、不需要单独装数据库。

项目总览见仓库根 [README.md](../../README.md)；后端说明见
[apps/api/README.md](../api/README.md)，桌面客户端见
[apps/desktop/README.md](../desktop/README.md)。

- 官网 `/`、工作台 `/app/`、管理界面 `/admin/`、API `/api` 同源同端口（FastAPI 托管）
- 数据库 SQLite（WAL），数据目录 `C:\ProgramData\PerioChart`
- Windows 服务 `PerioChartService`（WinSW），开机自启、崩溃自动重启
- 程序目录 `C:\Program Files\PerioChart`，升级只换程序不动数据

> **内网 HTTP 明文提示**：首版为内网 HTTP，账号密码与病历数据在
> 局域网内不加密传输。只在可信院内网络使用，不要把端口映射到
> 公网、不要在公用网络（Public）下放行。防火墙规则只放行
> Private/Domain 网络。

## 安装

1. 以管理员身份运行 `PerioChart-Server-Setup-<版本>.exe`（需 64 位 Windows）。
2. 安装完成会自动打开本机首次设置页（带一次性令牌）。在服务器
   本机填写管理员用户名/邮箱/密码，确认访问范围与端口、注册
   是否开放/审批/邮箱验证码（内网默认：开放注册、无审批、无
   邮箱验证码），点「完成设置」。
   - 若浏览器没自动打开：在服务器本机访问
     `http://127.0.0.1:8080/setup`，令牌在
     `C:\ProgramData\PerioChart\setup.token` 文件里。
   - 首次设置只能在服务器本机完成，院内其他电脑打开只会看到
     「尚未完成首次设置」提示，这是防抢注设计。
3. 设置完成后自动进入管理界面（托盘「PerioChart 管理」打开的
   也是同一界面，本机免登录）；工作台在
   `http://127.0.0.1:8080/app/`，院内其他电脑用服务器 IP 访问
   `http://<服务器IP>:8080/app/`，医生自行注册账号登录。建议给
   服务器设固定 IP 或 DHCP 保留。
   - **角色互斥**：管理员账号只能进管理界面、不能登录工作台；
     普通用户只能用工作台。在管理界面可看系统状态、管用户
     （新建/审批/禁用/重置密码/撤销会话）、改注册与同步设置、
     改监听端口（占用检测 + 重启重连，失败自动回退旧端口）、
     数据备份与恢复（自动备份默认开、每天 02:30、保留 14 份，
     可选备份文件夹，恢复需二次输密）。开机自启在托盘菜单开关。

## 日常运维

| 操作 | 方法 |
| --- | --- |
| 启动/停止/重启 | `services.msc` 里找 PerioChart Server，或管理员 PowerShell `Restart-Service PerioChartService` |
| 改配置 | 编辑 `C:\ProgramData\PerioChart\.env`（注释见随包 `example.env`），重启服务生效 |
| 看日志 | `C:\ProgramData\PerioChart\logs\`（服务日志 + perio-server.log） |
| 手动备份 | `& "C:\Program Files\PerioChart\PerioChartServer.exe" backup-db`，备份落到管理界面所选文件夹（默认数据目录 `backups\`，服务运行中也可执行，在线一致性备份）；日常备份/恢复/自动备份在管理界面「数据备份」页 |
| 忘记管理员密码 | 服务器本机管理员终端运行 `PerioChartServer.exe reset-admin` 按提示重置 |
| 发布桌面/安卓包 | 把 `.exe`/`.apk` 放进数据目录 `downloads\`，官网下载页自动出现最新版 |

注册开关（开放注册/需审批）、邮箱验证码、桌面同步开关、同步
变更日志保留天数（默认 90）都在管理界面改并即时生效；`.env`
里只是初始值。无 SMTP 时忘记密码由管理员在管理界面重置。

**备份提醒**：自动备份默认开启，升级前安装器也会自动备份；
备份仅含数据库与校验元数据，不含 `.env` 密钥。硬盘损坏仍需
异地保管：建议把备份文件夹选到另一块盘/院内备份位置，并另行
保管 `.env`。

## 升级

直接运行新版安装包覆盖安装：安装器会停服务 → 自动备份数据库
到 `backups\perio-backup-<时间>.db` → 替换程序文件 → 按现有
`.env` 端口刷新防火墙规则 → 启动服务。数据、配置、账号全部
保留，不会再出现首次设置页。备份失败时安装会中止，不会动
现有程序。

## 卸载

控制面板卸载或运行卸载程序：停并注销服务、删除防火墙规则、
删除程序目录。**数据目录 `C:\ProgramData\PerioChart` 保留**
（含数据库与备份），重装后继续使用原数据；彻底删除请手动
删该目录。

## 防火墙与网络

安装器创建入站规则「PerioChart Server」：TCP、配置端口、
仅 Private/Domain 配置文件。服务器网卡若被 Windows 识别为
公用网络，院内将无法访问——请把网络位置改为专用网络，
不要把规则改成放行 Public。

## 构建（开发）

前置：Node 22 + pnpm 10、Python 3.12、Inno Setup 6。

```powershell
.\apps\windows-server\build.ps1            # 前端+exe+安装包全流程
python apps\windows-server\smoke_test.py --exe dist\PerioChartServer\PerioChartServer.exe
```

CI（`.github/workflows/windows-server.yml`）在 windows-latest 上
跑 SQLite 测试、构建、冒烟并产出安装包 artifact（不自动发布）。

源码模式本地运行（非 Windows 亦可）：

```bash
cd apps/api && python -m app.standalone --data-dir /tmp/perio-data --port 8080
```

## 现行要点（2.0）

服务端随统一 bundle 正式版发布（`bundle-*`，GitHub Latest、非
预发布；未改动的包复制上一版），安装包仍为
`PerioChart-Server-Setup-*.exe`，覆盖安装升级方式不变。本版
工作台与数据行为：

- 八项指标与未检查态语义：PD（0–19 mm）、GM（-19–19 mm）、BOP、
  PI、MOB（0–3）、FURC（0–4）及可选 KTW（角化组织宽度，种植体显示
  标签为 KMW，0–15 mm）与 SUP（溢脓）；默认录入指标仍原六项，设置
  页八项勾选建表套用、单表右上角「录入指标」逐表改，有 KTW/SUP
  数据的表自动显现。空不等于 0（统一 `null`），BOP/SUP 为单侧未检查
  态、PI 为位点未检查态。
- 检查表游标、PerioDSL 2.0 与扩展目录：内置 `@kqstone/perio-chart/dsl`
  （`preset normal` 默认 `PD 2,1,2`、`GM -2,-1,-2`，禁用旧别名）。
  签名 `.pdslx` 扩展由管理员在 `/admin/` 统一管控，扩展目录自动加载
  可安装/更新列表（NAS 镜像优先，失败回退 GitHub），支持启用/停用/
  卸载并保留同意审计，同时保留离线与 URL 下载。
- 新建检查表选「新建」仅带入最近一次牙齿类型、指标空白；
  「复制」整表不变。合并检查落库（冲突默认最严重可改），
  打印与指标变化双栏趋势只算合并项。
- 二维码编码现行输出 `PC1:` v4、解码兼容 v1–v4；导出默认 `.perio` 档案包（隐私键默认口令加密、JSON 导出已下线）；导入兼容 `.perio` 与患者 JSON v1–v4、多文件与 `periochart.flat.v3`，同患者多次
  检查聚类、PD=0 按未录入、撞病历号弹窗覆盖或改号。
- 打印布局 v4：A4 一页纯白，检查表等比放大填满，PRA 蛛网
  左、六指标右居中，缺失牙与 PSR（3×2）右侧上下。PRA 为
  参考分层，不是诊断。
- 桌面客户端登录本机账号双向增量同步（随包 `example.env` 默认
  `SYNC_ENABLED=true`）；支持可选 SSO 登录（保留本地登录）；
  管理员只能进 `/admin/`、不能登录工作台，备份恢复在管理界面（见上文）。

## 已知边界

- 单进程单机：SQLite + 进程内限流状态，不要多开实例共用一个
  数据目录；院内规模（数十医生）足够。
- 未签名安装包可能触发 SmartScreen/杀软提示，需管理员确认放行。
- 桌面端同步默认开（`SYNC_ENABLED=true`，见 example.env）：桌面版
  可绑定本机账号双向增量同步，数据仍只存本机 SQLite。已装机器
  升级后数据目录 `.env` 不会自动补这一行，需手动加
  `SYNC_ENABLED=true` 并重启服务；不需要同步时设为 `false`。
