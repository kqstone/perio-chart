# 桌面同步服务端盘点核实与契约冻结（Phase 0）

> 本文档为桌面同步 Phase 0 产出：包含对 `apps/api` 现状的只读核实结论，以及冻结后的 Phase 1–3 服务端数据模型、OAuth/PKCE、Sync API、changelog 与鉴权契约。
>
> - **盘点范围**：仅 `apps/api`（分支 `feat/desktop-sync`），未修改任何代码，未触碰 `desktop/`、`web/`。
> - **Origin 无关原则**：服务端设计严禁硬编码任何部署域名或端口；桌面端开发者选项默认服务器地址为 `https://periochart.gingiva.top:18443`（仅桌面端使用，服务端通过 `PUBLIC_BASE_URL` / 请求自身 origin 处理）。

---

## 目录

1. [已拍板产品策略汇总](#1-已拍板产品策略汇总)
2. [现状盘点与核实结论](#2-现状盘点与核实结论)
   - [2.1 数据库与双 Alembic 迁移链](#21-数据库与双-alembic-迁移链)
   - [2.2 业务表真实列结构与索引](#22-业务表真实列结构与索引)
   - [2.3 全部业务写入口枚举](#23-全部业务写入口枚举)
   - [2.4 account-kit 集成与登录态机制](#24-account-kit-集成与登录态机制)
   - [2.5 config.py 现状与环境变量风格](#25-configpy-现状与环境变量风格)
   - [2.6 测试现状](#26-测试现状)
3. [与初版计划的关键差异修正](#3-与初版计划的关键差异修正)
4. [冻结契约：数据库 DDL 设计](#4-冻结契约数据库-ddl-设计)
5. [冻结契约：OAuth 2.1 + PKCE 与设备 API](#5-冻结契约oauth-21--pkce-与设备-api)
6. [冻结契约：Sync 同步 API](#6-冻结契约sync-同步-api)
7. [冻结契约：Changelog 写入、压缩与裁剪](#7-冻结契约changelog-写入压缩与裁剪)
8. [冻结契约：鉴权依赖与令牌隔离](#8-冻结契约鉴权依赖与令牌隔离)
9. [遗留风险与 Phase 1–3 实施文件清单预估](#9-遗留风险与-phase-13-实施文件清单预估)

---

## 1. 已拍板产品策略汇总

| 策略项 | 拍板结论 |
|---|---|
| 桌面端默认服务器地址 | `https://periochart.gingiva.top:18443`（开发者选项默认值；服务端保持 origin 无关，不得硬编码） |
| Changelog 保留天数 | 默认 **90 天**，管理员可改（存入 `public.app_settings`，环境变数提供首次种子值） |
| `charts` 冲突策略 | 最新胜留在原 UUID，旧版另存副本（新 UUIDv5）并提示用户 |
| `patients` 冲突策略 | 字段级合并，同字段最新胜并提示，不自动复制患者档案 |
| `app_settings`（用户偏好）冲突策略 | 按键 LWW（最新覆盖），不另存副本 |
| 编辑 vs 删除冲突 | 临床安全优先，不静默丢数据（编辑较新则保留/恢复原行；删除较新则原行保持软删、编辑另存副本） |
| 主动解绑（不换绑） | 保留本地数据，仅暂停同步 |
| 换绑（切换服务端账号） | 强二次确认后清空本地该用户业务数据与队列，再拉取新账号快照 |
| 多设备 | 支持同一服务端账号同时绑定多台桌面设备 |
| 同步方式 | 增量推拉（列级/字段级 patch + `after_seq` 游标） |
| Outbox 退避策略 | `5s → 15s → 60s → 300s`（±20% 抖动） |

---

## 2. 现状盘点与核实结论

### 2.1 数据库与双 Alembic 迁移链

| 核实项 | 真实情况 | 关键文件 / 符号 |
|---|---|---|
| 数据库引擎 | **PostgreSQL**（异步驱动 `asyncpg>=0.30` + `sqlalchemy[asyncio]>=2.0.36`） | `apps/api/pyproject.toml`, `apps/api/app/db.py` |
| SQLAlchemy 基类与会话 | `Base(DeclarativeBase)` 使用自定义 `naming_convention`；`engine` 配置了 `json_serializer=lambda obj: json.dumps(obj, ensure_ascii=False)`（避免 asyncpg 拒绝中文 `\uXXXX`）；会话工厂 `async_session_maker`（`expire_on_commit=False`）；依赖 `get_db()` | `apps/api/app/db.py` |
| 迁移链 1（账号链） | 配置文件 `alembic-account.ini`，脚本目录 `alembic_account/`，目标 schema **`auth`**，版本表 **`auth.account_alembic_version`**，最新 revision：**`0001_account`** | `apps/api/alembic_account/env.py`, `apps/api/alembic_account/versions/0001_account_kit_schema.py` |
| 迁移链 2（业务链） | 配置文件 `alembic.ini`，脚本目录 `alembic/`，目标 schema **`public`**（`include_object` 显式排除 `auth` schema），版本表 **`public.perio_alembic_version`**，最新 revision：**`0008_patient_id_card`** | `apps/api/alembic/env.py`, `apps/api/alembic/versions/0008_patient_id_card.py` |
| 启动迁移顺序 | 容器入口先跑 `alembic -c alembic-account.ini upgrade head`，再跑 `alembic -c alembic.ini upgrade head`，再 `python -m app.cli bootstrap-admin` | `apps/api/docker-entrypoint.sh` |
| 业务链历史 revision | `0001_business` → `0002_sso` → `0003_chart_edit_locks` → `0004_audit` → `0005_patient_edit_locks` → `0006_chart_visible_items` → `0007_patient_phone` → `0008_patient_id_card` | `apps/api/alembic/versions/` |
| `owner_id` 约定 | 业务表均位于 `public` schema；`owner_id` / `user_id` 为普通 `UUID`，**无跨 schema 外键指向 `auth.users(id)`**（保持两条迁移链解耦） | `apps/api/app/models.py` 顶部注释及 `SsoIdentity` |
| 全局序列 | `public.sync_seq`（PostgreSQL Sequence），在 `0001_business` 中 `CREATE SEQUENCE IF NOT EXISTS sync_seq` | `apps/api/app/models.py:35` (`sync_seq`), `apps/api/app/routers/common.py:27` |
| `auth` schema 既有表 | `auth.users`, `auth.auth_audit_logs`, `auth.bind_tickets`, `auth.captcha_challenges`, `auth.oauth_authorization_codes`, `auth.rate_limit_counters`, `auth.refresh_tokens`, `auth.role_change_requests`, `auth.roles`, `auth.trusted_devices`, `auth.two_factor_challenges`, `auth.two_factor_recovery_codes`, `auth.user_tier_assignments`, `auth.user_tiers`, `auth.user_two_factor`, `auth.verification_codes`, `auth.wechat_identities`, `auth.wechat_login_tickets`（其中 `auth.oauth_authorization_codes` 与 `auth.refresh_tokens` 因 `sso_idp_enabled=False` 与 `refresh_token_enabled=False` 当前未使用） | `account_kit/models.py` (`AccountBase.metadata.tables`) |

### 2.2 业务表真实列结构与索引

#### (1) `public.patients`（模型：`app.models.Patient`，继承 `SyncColumns`）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid.uuid4`（应用侧） | 主键 `pk_patients` |
| `owner_id` | `UUID` | NOT NULL | - | 所属用户 `auth.users.id`（无跨 schema FK） |
| `record_no` | `VARCHAR(64)` | NOT NULL | - | 病历号 |
| `name` | `VARCHAR(128)` | NOT NULL | - | 姓名 |
| `gender` | `VARCHAR(16)` | NOT NULL | `""` | `male` / `female` / `""` |
| `birth_date` | `VARCHAR(32)` | NOT NULL | `""` | 字符串日期（非 DATE 类型） |
| `phone` | `VARCHAR(32)` | NOT NULL | `""` | `0007_patient_phone` 新增 |
| `id_card` | `VARCHAR(32)` | NOT NULL | `""` | `0008_patient_id_card` 新增 |
| `version` | `INTEGER` | NOT NULL | `1` | 乐观锁版本（仅基本信息变更递增） |
| `server_seq` | **`INTEGER`** | NOT NULL | `nextval('sync_seq')` | **注意：当前为 32 位 `INTEGER`，不是 `BIGINT`** |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 创建时间 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 更新时间 |
| `deleted_at` | `TIMESTAMPTZ` | NULL | `NULL` | 软删列名 |

**现有索引**：
- `pk_patients` (`id`)
- `ix_patients_owner_id` (`owner_id`)
- `ix_patients_owner_deleted_updated` (`owner_id`, `deleted_at`, `updated_at`)
- `ix_patients_owner_server_seq` (`owner_id`, `server_seq`)
- `uq_patients_owner_record_no` UNIQUE (`owner_id`, `record_no`) `WHERE deleted_at IS NULL`（部分唯一索引）

#### (2) `public.charts`（模型：`app.models.Chart`，继承 `SyncColumns`）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid.uuid4`（应用侧） | 主键 `pk_charts` |
| `owner_id` | `UUID` | NOT NULL | - | 所属用户 `auth.users.id` |
| `patient_id` | `UUID` | NOT NULL | - | 外键 `fk_charts_patient_id_patients` → `patients.id` |
| `chart_date` | `DATE` | NOT NULL | - | 检查日期 |
| `data` | `JSONB` | NOT NULL | `{}`（应用侧） | 全口牙位数据 |
| `bone_loss_percent` | `FLOAT` (`double precision`) | NULL | `NULL` | 最大骨吸收百分比（0–100） |
| `smoking` | `VARCHAR(16)` | NOT NULL | `""` | `""` / `none` / `light` / `heavy` |
| `systemic` | `VARCHAR(16)` | NOT NULL | `""` | `""` / `none` / `present` |
| `visible_items` | `JSONB` | NULL | `NULL` | `0006_chart_visible_items` 新增；`NULL` 表示显示全部 |
| `version` | `INTEGER` | NOT NULL | `1` | 乐观锁版本 |
| `server_seq` | **`INTEGER`** | NOT NULL | `nextval('sync_seq')` | **注意：当前为 32 位 `INTEGER`，不是 `BIGINT`** |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 创建时间 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 更新时间 |
| `deleted_at` | `TIMESTAMPTZ` | NULL | `NULL` | 软删列名 |

> **关键发现**：`charts` 表**没有标题、名称或备注列**（无 `title` / `name` / `note` / `remark`）。冲突副本的展示文案（`[冲突副本 YYYY-MM-DD HH:mm]`）不能写入 `chart_date`（`DATE` 类型）或塞入 `data`（会污染牙位 diff 与导出），应在契约中明确处理方式（见第 4.2、6.5 节）。

**现有索引**：
- `pk_charts` (`id`)
- `ix_charts_owner_id` (`owner_id`)
- `ix_charts_owner_deleted_updated` (`owner_id`, `deleted_at`, `updated_at`)
- `ix_charts_owner_server_seq` (`owner_id`, `server_seq`)
- `ix_charts_patient` (`patient_id`)

#### (3) `public.app_settings`（模型：`app.models.AppSetting`）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `key` | `TEXT` | NOT NULL | - | 主键 `pk_app_settings` |
| `value` | `JSONB` | NOT NULL | - | 配置值 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 更新时间 |

> **关键发现**：`public.app_settings` **不是**按 `owner` 隔离的同步业务表！它**没有** `id` (UUID)、`owner_id`、`version`、`server_seq`、`deleted_at`。它目前是**站点级全局配置表**，仅存储管理员注册开关：
> - `allow_register`（boolean，种子 `settings.PERIO_ALLOW_REGISTER`，默认 `true`）
> - `require_approval`（boolean，种子 `settings.PERIO_REQUIRE_APPROVAL`，默认 `false`）
>
> **现有索引**：仅 `pk_app_settings` (`key`)。

#### (4) 其他辅助表（供上下文参考）

- `public.patient_edit_locks` (`PatientEditLock`)：`patient_id` PK+FK(`patients.id` CASCADE), `owner_id`, `holder_id VARCHAR(64)`, `acquired_at`, `heartbeat_at`, `expires_at`（TTL 90s，`app/edit_lock.py:LOCK_TTL_SECONDS`）。
- `public.sso_identities` (`SsoIdentity`)：`id` PK, `user_id` UUID, `issuer`, `subject`, `email_at_bind`, `created_at`, `last_login_at`。
- `public.sso_states` (`SsoState`)：`state_hash` PK, `code_verifier`, `nonce`, `redirect_uri`, `mode`, `bind_user_id`, `expires_at`, `used_at`, `created_at`。
- `public.audit_events` (`AuditEvent`)：append-only 触发器 `trg_audit_events_append_only` 禁止 UPDATE/DELETE；**无独立 `channel` 列**，来源信息放在 `metadata` JSONB（如 `{"source": ...}`）。
- `public.chart_snapshots` (`ChartSnapshot`)：append-only 触发器 `trg_chart_snapshots_append_only`；关键节点（`create` / `pre_delete` / `pre_overwrite`）整表快照。
- `public.edit_audit_buffer` (`EditAuditBuffer`)：按 `(chart_id, actor_user_id)` 唯一的自动保存合并缓冲表（空闲 5m / 最大 30m 刷盘成单条净 diff `audit_events`）。

### 2.3 全部业务写入口枚举

下表列出 `apps/api/app/` 中**所有**涉及 `patients` / `charts` / `app_settings` / `patient_edit_locks` / `auth.users` 的写入口：

| # | HTTP 路由 / 服务函数 | 文件与符号 | 写入目标表 | 事务边界（`commit` 点） | 乐观 `version` 校验 | 编辑锁 `assert_lock_holder` | 审计写入方式 | `touch()` / `server_seq` 现状 |
|---|---|---|---|---|---|---|---|---|
| 1 | `POST /api/patients` | `app/routers/patients.py`: `create_patient` | `patients` (INSERT) | 函数末尾 1 次 `db.commit()` | 无（新建） | 无 | `safe_audit` → `record_event(action="patient.create")` | **未调用 `touch()`**，依赖 DB default `nextval('sync_seq')` |
| 2 | `PUT /api/patients/{patient_id}` | `app/routers/patients.py`: `update_patient` | `patients` (UPDATE) | 函数末尾 1 次 `db.commit()` | **有**（可选 `expected_version`，不匹配返 `409 VERSION_CONFLICT`） | **有**（`lock_holder_id`；仅当他人持有未过期锁时返 `409 PATIENT_LOCKED`） | 仅当 `diff_patient` 非空：`safe_audit` → `record_event("patient.update")` | 调用 `touch(db, patient)`（即使 `changes` 为空也会 bump `version`/`server_seq`） |
| 3 | `DELETE /api/patients/{patient_id}` | `app/routers/patients.py`: `delete_patient` | `patients` (软删) + 名下未删 `charts` (软删) + `patient_edit_locks` (DELETE) | 函数末尾 1 次 `db.commit()` | 无 | **有**（`DeletePayload.lock_holder_id`） | `safe_audit` → `flush_patient_buffers` + `save_snapshot("pre_delete")` + `record_event("patient.delete")` | 调 `touch(db, patient)` 与逐张 `touch(db, chart)`（均 bump `version` 和 `server_seq`） |
| 4 | `POST /api/patients/batch-import` | `app/routers/patients.py`: `batch_import_patients` | `patients` (INSERT/UPDATE) + `charts` (新建/overwrite 时软删旧表) | **整批**末尾 1 次 `db.commit()` | 无 | **仅 `overwrite` 分支有**（`payload.lock_holder_id`） | overwrite 时 `flush_patient_buffers` + `save_snapshot("pre_overwrite")`；每患者 `record_event("patient.import")` | 新建 `Chart` **未调 `touch()`**（靠 DB default）；overwrite 软删旧表调 `touch(db, old_chart)`；患者调 `touch(db, patient)` |
| 5 | `POST /api/patients/batch-delete` | `app/routers/patients.py`: `batch_delete_patients` | `patients` (软删) + `charts` (软删) + `patient_edit_locks` (DELETE) | **整批**末尾 1 次 `db.commit()` | 无 | **有**（逐患者校验 `payload.lock_holder_id`） | `flush_patient_buffers` + `save_snapshot("pre_delete")` + `record_event("patient.delete")` | 调 `touch(db, patient)` 与逐张 `touch(db, chart)` |
| 6 | `POST /api/patients/batch-export` | `app/routers/patients.py`: `batch_export_patients` | 仅写 `audit_events`（业务只读） | 函数末尾 1 次 `db.commit()` | N/A | 无 | 逐患者 `record_event("patient.export")` | 不改业务行（**不需** changelog） |
| 7 | `POST /api/patients/{patient_id}/charts` | `app/routers/charts.py`: `create_chart` | `charts` (INSERT) + `patients` (更新 `updated_at`/`server_seq`) | 函数末尾 1 次 `db.commit()` | 无（新建） | **有**（`payload.lock_holder_id`） | `safe_audit` → `save_snapshot("create")` + `record_event("chart.create", metadata={"source": ...})` | 新 `Chart` **未调 `touch()`**（靠 DB default）；`touch(db, patient, bump_version=False)` |
| 8 | `PUT /api/charts/{chart_id}`（含 Web 自动保存与强制覆盖） | `app/routers/charts.py`: `update_chart` | `charts` (UPDATE) + `patients` (更新 `updated_at`/`server_seq`) + `edit_audit_buffer` | 函数末尾 1 次 `db.commit()` | **有**（可选 `expected_version`，不匹配返 `409 VERSION_CONFLICT`） | **有**（`payload.lock_holder_id`） | `force_overwrite=True`：`flush_chart_buffers` + `save_snapshot("pre_overwrite")` + `record_event("chart.force_overwrite")`；否则：`buffer_chart_edit`（缓冲净 diff） | `touch(db, chart)` + `touch(db, patient, bump_version=False)` |
| 9 | `DELETE /api/charts/{chart_id}` | `app/routers/charts.py`: `delete_chart` | `charts` (软删) + `patients` (更新 `updated_at`/`server_seq`) | 函数末尾 1 次 `db.commit()` | 无 | **有**（`DeletePayload.lock_holder_id`） | `flush_chart_buffers` + `save_snapshot("pre_delete")` + `record_event("chart.delete")` | `touch(db, chart)` + `touch(db, patient, bump_version=False)` |
| 10 | `POST /api/patients/{patient_id}/lock` | `app/routers/patients.py`: `acquire_patient_lock` → `app/edit_lock.py`: `acquire_lock` | `patient_edit_locks` | `acquire_lock` 内 `db.commit()` | N/A | 自身即锁获取 | takeover 时 `flush_patient_buffers` + `record_event("lock.takeover")` | 不改业务行（**不需** changelog） |
| 11 | `POST /api/patients/{patient_id}/lock/heartbeat` | `app/routers/patients.py`: `heartbeat_patient_lock` → `app/edit_lock.py`: `heartbeat_lock` | `patient_edit_locks` | `heartbeat_lock` 内 `db.commit()` | N/A | 校验 `holder_id` | 无 | 不改业务行（**不需** changelog） |
| 12 | `POST /api/patients/{patient_id}/lock/release` | `app/routers/patients.py`: `release_patient_lock` → `app/edit_lock.py`: `release_lock` | `patient_edit_locks` | `release_lock` 内 `db.commit()` | N/A | 校验 `holder_id` | `flush_patient_buffers` | 不改业务行（**不需** changelog） |
| 13 | `PUT /api/admin/settings` | `app/routers/config.py`: `put_admin_settings` → `app/settings_store.py`: `update_registration_settings` | `public.app_settings` (全局) | `update_registration_settings` 内 `db.commit()` | 无 | 无 | 无 | 全局配置（**不需** sync changelog） |
| 14 | `POST /api/admin/users/{user_id}/reset-password` | `app/routers/config.py`: `admin_reset_password` | `auth.users` | 函数内 `db.commit()` | N/A | 无 | 无 | 直接改 `hashed_password`，**不触发** `account-kit` 的 `on_password_changed` 钩子！ |

补充核实点：
- **编辑锁机制**：`app/edit_lock.py:assert_lock_holder()` 仅在存在**他人持有且未过期（TTL 90s）**的租约时抛 `409 PATIENT_LOCKED`；**无活锁时直接放行**（由乐观锁 `version` 兜底）。
- **审计模块入口**：`app/audit.py` 的 `record_event`、`save_snapshot`、`buffer_chart_edit`、`flush_chart_buffers`、`flush_patient_buffers`，全部包在 `safe_audit(db)` SAVEPOINT 内，审计失败不阻塞业务提交。
- **审计 `channel` 字段**：`AuditEvent` **无独立 `channel` 列**；复用 `event_metadata`（数据库列名 `metadata`，JSONB），现有代码只使用 `source`、`truncated`、`chart_count`、`batch_size`、`previous_holder` 等键。
- **路由前缀差异**：业务路由（`patients`/`charts`/`audit`/`config`/`downloads`）前缀为 `/api/...`（无 `/v1`）；账号与 SSO 路由前缀为 `/api/v1/auth/...` 与 `/api/v1/admin/account/...`。

### 2.4 account-kit 集成与登录态机制

| 核实项 | 真实情况 | 关键文件 / 符号 |
|---|---|---|
| 依赖版本与挂载 | `account-kit[captcha]==0.8.2`；通过 `app/account_kit_host.py:mount_perio_account(app)` 挂载，使用 `session_mode="stateless"`、`state_backend="db"`、`refresh_token_enabled=False`、`sso_idp_enabled=False`、`sso_email_auto_link=False`、`api_prefix="/api/v1/auth"`、`admin_prefix="/api/v1/admin/account"` | `apps/api/app/account_kit_host.py` |
| 登录态校验方式 | **纯无状态 Bearer JWT**（`OAuth2PasswordBearer` 读取 `Authorization: Bearer <token>`）；**无 Cookie 会话** | `account_kit/deps.py`: `oauth2_scheme`, `user_from_access_token` |
| JWT 签名与载荷 | `HS256`，密钥 `settings.JWT_SECRET`；默认有效期 `1440` 分钟（24h）；载荷：`sub` (user_id UUID)、`username`、`role`、`is_admin`、`exp`（`single_device` 模式下才带 `sid`，当前未启用） | `account_kit/security.py`: `create_access_token` |
| 当前用户依赖与管理员判定 | `account_kit.deps.get_current_user`（调用 `user_from_access_token`，内部执行 `assert_login_allowed(user)` 实时校验 `auth.users.is_active` 和 `approval_status`）；管理员依赖 `account_kit.deps.require_admin`（校验 `current_user.is_admin`） | `account_kit/deps.py` |
| `python-jose` | **已在用**：`apps/api/pyproject.toml` 直接声明 `python-jose[cryptography]>=3.3`，`account_kit` 与 `app/sso_service.py` 均使用 `jose.jwt` | `apps/api/pyproject.toml`, `apps/api/app/sso_service.py` |
| SSO 实现复用方式 | `app/routers/sso.py` + `app/sso_service.py` 为外部 IdP（Gingiva）的 Relying Party；`_optional_user` 通过 `OAuth2PasswordBearer(auto_error=False)` + `user_from_access_token` 获取可选登录态；登录/绑定成功后调用 `account_kit.service.complete_login_tokens(db, config, user, force=True, device_name="SSO")` 签发与密码登录完全一致的 Bearer JWT | `apps/api/app/routers/sso.py`, `apps/api/app/sso_service.py` |
| CSRF 现状 | **无 CSRF 中间件或 CSRF Token**（因为现有 API 全是 `Authorization: Bearer` 头，无 Cookie 会话）；`CORSMiddleware` 仅在 `settings.CORS_ORIGINS` 非空时启用 | `apps/api/app/main.py` |
| 改密 / 禁用 / 退出全部设备钩子 | `AccountKitConfig` 提供以下真实钩子：<br>1. `on_password_changed(db, user)`：在 `account_kit.service.reset_password`、`change_password`、`update_profile` 改密时调用；**但不覆盖宿主 `POST /api/admin/users/{user_id}/reset-password`**。<br>2. `on_deleted(db, user)`：在 `account_kit.service.delete_user_account` 调用。<br>3. `on_logout(db, user)`：在 `account_kit/router.py:logout` 每次退出时调用，**但参数不含 `all_devices` 标志**，不能直接用于“仅退出全部设备时吊销桌面”。<br>4. **无独立 `on_user_disabled` 钩子**：`admin_router.py` 禁用用户时调用 `revoke_user_tokens` + `audit(ADMIN_USER_UPDATED, meta={"changes": ...})`。<br>5. **`on_audit(db, event, user_id, meta)`**：在每次写入 `auth.auth_audit_logs` 后调用；可精准区分 `LOGOUT`（`meta.get("all_devices") is True`）与 `ADMIN_USER_UPDATED`（`is_active` 从 `True → False` 或 `approval_status` 离开 `approved`）！ | `account_kit/config.py`, `account_kit/service.py`, `account_kit/router.py`, `account_kit/admin_router.py`, `account_kit/audit.py` |

### 2.5 config.py 现状与环境变量风格

- 文件：`apps/api/app/config.py`（`Settings(BaseSettings)`，`model_config = SettingsConfigDict(env_file=".env", extra="ignore")`）。
- 命名风格：全大写蛇形（如 `DATABASE_URL`, `POSTGRES_*`, `JWT_SECRET`, `SECRET_KEY`, `PERIO_ALLOW_REGISTER`, `PERIO_REQUIRE_APPROVAL`, `PERIO_REQUIRE_EMAIL_CODE`, `SSO_ENABLED`, `SSO_ISSUER`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_REDIRECT_URI`, `PUBLIC_BASE_URL`, `CORS_ORIGINS`, `DOWNLOAD_PATH`）。
- 开关模式：模块级布尔开关（参考 `SSO_ENABLED: bool = False`）；环境变量提供默认值、运行时可变配置存入 `public.app_settings`（参考 `PERIO_ALLOW_REGISTER` / `PERIO_REQUIRE_APPROVAL`）。
- 新开关放置位置：全部新增到 `app/config.py` 的 `Settings` 类（见第 4.4 节）。

### 2.6 测试现状

- 运行框架：`pytest>=8.3` + `pytest-asyncio>=0.24`；`pyproject.toml` 配置 `asyncio_mode = "auto"`、`asyncio_default_fixture_loop_scope = "session"`、`asyncio_default_test_loop_scope = "session"`、`testpaths = ["tests"]`。
- `apps/api/tests/conftest.py` 机制：
  - `TEST_URL` 读取环境变量 `TEST_DATABASE_URL`（默认 `postgresql+asyncpg://perio@127.0.0.1:55432/perio_test`），并在 import 时覆盖 `os.environ["DATABASE_URL"]`。
  - 默认测试环境变量：`JWT_SECRET="test-secret"`、`BOOTSTRAP_ADMIN_USERNAME="admin"`、`BOOTSTRAP_ADMIN_EMAIL="admin@example.com"`、`BOOTSTRAP_ADMIN_PASSWORD="AdminPass1!"`。
  - `migrated_db`（session autouse fixture）：用 `asyncpg` 连 `postgres` 库 drop+recreate 测试库，连续执行 **两次** `alembic -c alembic-account.ini upgrade head` 与 `alembic -c alembic.ini upgrade head`（同时验证迁移幂等性）。
  - `client`（session async fixture）：调用 `app.cli.bootstrap_admin()`，用 `httpx.ASGITransport(app=app)` 构建 `AsyncClient(base_url="http://test")`。
  - `mail_codes`（session fixture）：替换 `get_config().mailer` 拦截验证码。
  - 登录辅助函数：`async def login(client, username, password) -> str`（POST `/api/v1/auth/login` 表单，返回 `access_token`）与 `def auth(token) -> dict`（返回 `{"Authorization": f"Bearer {token}"}`）。
- 现有测试文件清单（共 7 个测试模块 + `__init__.py` + `conftest.py`）：
  1. `tests/test_api.py`（健康/配置、管理员登录、注册登录与患者检查表流程、owner 隔离、注册开关与审批、管理员重置密码与禁用、改密、**`test_sync_fields_advance`**——注意该用例直接断言全局 `sync_seq.last_value >= row.server_seq`）
  2. `tests/test_audit.py`（diff 标签、会话合并净 diff、患者增删改与快照、接管/强覆盖/导出、owner 隔离与 append-only、管理员审计筛选分页与 purge）
  3. `tests/test_downloads.py`（安装包列表、文件下载、扩展 zip、路径穿越拦截）
  4. `tests/test_email_code.py`（邮箱验证码开关与拦截）
  5. `tests/test_patient_batch.py`（批量导出/导入冲突策略/批量删除）
  6. `tests/test_patient_lock.py`（编辑锁获取/冲突/心跳/释放、过期接管审计、同持有者续命、患者与检查表乐观锁冲突）
  7. `tests/test_sso.py`（SSO 禁用/未配置、首次登录 bind_required→建号、绑定已有账号、管理员禁止绑定、state 重放拦截、审批模式下 pending 建号）

---

## 3. 与初版计划的关键差异修正

| # | 初版计划假设 | 盘点真实情况 | 契约修正 |
|---|---|---|---|
| 1 | `app_settings` 按 `owner` 隔离且有 UUID PK/`version`/`server_seq`/软删 | `public.app_settings` 是**站点级全局配置表**（仅 `key`, `value`, `updated_at`） | 保留 `public.app_settings` 仅存站点全局配置（新增 `sync_changelog_retention_days`）；**新建 `public.user_settings` 表**承载按 `owner` 隔离并同步的用户偏好（协议层仍沿用 `entity_type="app_setting"`） |
| 2 | `patients`/`charts` 的 `server_seq` 已满足长期同步序列 | 真实列类型为 32 位 **`INTEGER`** | 迁移中将 `patients.server_seq`、`charts.server_seq` 拓宽为 **`BIGINT`**，与 `sync_owner_counters.current_seq BIGINT` 一致 |
| 3 | `charts` 存在标题/备注列可拼 `[冲突副本 YYYY-MM-DD HH:mm]` | `charts` **无任何标题/备注列** | `charts` 仅新增 `conflict_of_id UUID NULL`（及索引）；冲突副本标题由前端/桌面端依据 `conflict_of_id IS NOT NULL` + `created_at` 渲染（或另存 `conflict_label` 于 `sync_changelog` / `sync_conflicts`） |
| 4 | 复用浏览器 Cookie SSO 登录态 | 现有 API 为**纯 Bearer JWT，无 Cookie 会话、无 CSRF** | `/api/v1/oauth/authorize` 页须内置/跳转 Web 登录并建立**短期 HttpOnly SameSite=Lax OAuth 确认 Cookie + CSRF 表单令牌**（详见 5.2 节） |
| 5 | `account-kit` 有退出/改密/禁用钩子可直挂 | `on_logout` 不带 `all_devices`；无 `on_user_disabled`；宿主 `admin_reset_password` 绕过 kit | `on_password_changed` + `on_deleted` + **`on_audit`**（精准识别 `all_devices=True` 和禁用/拒绝）+ 宿主 `admin_reset_password` 显式调用吊销函数 |
| 6 | Changelog 保留期默认 30 天 | 用户已拍板默认 **90 天**且管理员可改 | 默认 `90`，存入 `public.app_settings` 键 `sync_changelog_retention_days` |
| 7 | `test_sync_fields_advance` 仅验证字段递增 | 该测试直接查全局 `sync_seq.last_value` | Phase 1 同步更新该测试以校验 `sync_owner_counters.current_seq` |

---

## 4. 冻结契约：数据库 DDL 设计

全部新增表与字段均位于 **`public` schema**，通过业务链 Alembic（`alembic.ini`）新增纯增量迁移脚本落地；`user_id` / `owner_id` 遵循既有约定，**不建跨 schema FK 指向 `auth.users`**。

> **为何不复用 `auth.oauth_authorization_codes` 与 `auth.refresh_tokens`**：这两张表属于 `account-kit` 内部迁移链（`alembic_account`），缺少桌面 `device_id`、`refresh_request_id` 宽限窗缓存、`token_family_id` 绑定设备等字段，直接修改会与上游 kit 升级冲突。遵循 `sso_identities` / `sso_states` 的先例，将桌面 OAuth 与同步表放在 `public` schema。

### 4.1 新增表 DDL

#### (1) `public.oauth_auth_codes`（一次性授权码）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `code_hash` | `VARCHAR(64)` | NOT NULL | - | **PK** `pk_oauth_auth_codes`；`SHA-256("oauth-code:" + raw_code)` hex |
| `user_id` | `UUID` | NOT NULL | - | `auth.users.id` |
| `client_id` | `VARCHAR(64)` | NOT NULL | - | 如 `perio-chart-desktop` |
| `redirect_uri` | `VARCHAR(512)` | NOT NULL | - | 精确回环 URI |
| `scope` | `VARCHAR(255)` | NOT NULL | - | 空格分隔，如 `sync:read sync:write` |
| `code_challenge` | `VARCHAR(128)` | NOT NULL | - | PKCE S256 challenge（base64url） |
| `code_challenge_method` | `VARCHAR(16)` | NOT NULL | `'S256'` | 仅允许 `'S256'` |
| `expires_at` | `TIMESTAMPTZ` | NOT NULL | - | 签发后 +60s |
| `used_at` | `TIMESTAMPTZ` | NULL | `NULL` | 原子消费时间戳 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 创建时间 |

- 索引：`ix_oauth_auth_codes_expires_at` (`expires_at`)，`ix_oauth_auth_codes_user_id` (`user_id`)。

#### (2) `public.sync_devices`（已绑定桌面设备）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | - | **PK** `pk_sync_devices`；桌面新建绑定时生成的 `device_id`（客户端提供） |
| `owner_id` | `UUID` | NOT NULL | - | 所属 `auth.users.id` |
| `client_id` | `VARCHAR(64)` | NOT NULL | - | 桌面公共客户端 ID |
| `device_name` | `VARCHAR(128)` | NOT NULL | `''` | 设备可读名（如主机名/备注） |
| `platform` | `VARCHAR(32)` | NOT NULL | `''` | `win32` / `darwin` / `linux` 等 |
| `app_version` | `VARCHAR(32)` | NOT NULL | `''` | 桌面端版本号 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 首次绑定时间 |
| `last_seen_at` | `TIMESTAMPTZ` | NULL | `NULL` | 最近成功同步/刷新时间 |
| `last_ip` | `VARCHAR(64)` | NULL | `NULL` | 最近请求 IP（脱敏/排查用） |
| `revoked_at` | `TIMESTAMPTZ` | NULL | `NULL` | 非空即视为已吊销 |
| `revoked_reason` | `VARCHAR(64)` | NULL | `NULL` | `user_logout` / `device_removed` / `password_changed` / `account_disabled` / `logout_all` / `reuse_detected` / `account_deleted` |

- 约束/索引：`ix_sync_devices_owner_active` (`owner_id`, `revoked_at`)。
- **归属防抢注**：若 `POST /api/v1/oauth/token` 传入的 `device_id` 已存在且 `owner_id != current_user.id`，**必须拒绝**（`400 invalid_request` / `DEVICE_ID_CONFLICT`），严禁跨账号覆盖。若同 `owner_id` 已存在且未吊销，更新元数据与 `last_seen_at`（支持 token 过期后沿用原 `device_id` 重登）。若同 `owner_id` 的该 `device_id` 已被吊销，返回 `400 invalid_grant` 要求桌面换新 `device_id` 重绑。

#### (3) `public.sync_refresh_tokens`（可轮换 Refresh Token + 宽限窗）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid.uuid4` | **PK** `pk_sync_refresh_tokens` |
| `token_hash` | `VARCHAR(64)` | NOT NULL | - | **UNIQUE** `uq_sync_refresh_tokens_token_hash`；`SHA-256("sync-rt:" + raw)` |
| `family_id` | `UUID` | NOT NULL | - | 同一登录会话链共享，重用检测时按此整族吊销 |
| `owner_id` | `UUID` | NOT NULL | - | `auth.users.id` |
| `device_id` | `UUID` | NOT NULL | - | **FK** `fk_sync_refresh_tokens_device_id_sync_devices` → `sync_devices.id` (ON DELETE CASCADE) |
| `scope` | `VARCHAR(255)` | NOT NULL | - | 授权 scope |
| `replaced_by_id` | `UUID` | NULL | `NULL` | 轮换后的后继 token 行 ID |
| `rotated_request_id` | `VARCHAR(64)` | NULL | `NULL` | 触发轮换时客户端携带的 `refresh_request_id` |
| `grace_response_enc` | `TEXT` | NULL | `NULL` | 宽限窗内缓存的加密响应 JSON（Fernet，密钥由 `SECRET_KEY`/`JWT_SECRET` 派生，**严禁明文**）；过期或清理时置 `NULL` |
| `grace_expires_at` | `TIMESTAMPTZ` | NULL | `NULL` | 轮换时刻 + `SYNC_REFRESH_GRACE_SECONDS`（默认 20s） |
| `expires_at` | `TIMESTAMPTZ` | NOT NULL | - | 滑动过期（默认 now + 30d，且不超过 `family_expires_at`） |
| `family_expires_at` | `TIMESTAMPTZ` | NOT NULL | - | 整族绝对上限（首次签发 + 90d） |
| `revoked_at` | `TIMESTAMPTZ` | NULL | `NULL` | 吊销时间（非空即无效） |
| `revoked_reason` | `VARCHAR(64)` | NULL | `NULL` | `rotated` / `reuse_detected` / `revoke` / `device_removed` / `password_changed` / `logout_all` / `account_disabled` / `account_deleted` |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 签发时间 |

- 索引：
  - `uq_sync_refresh_tokens_token_hash` UNIQUE (`token_hash`)
  - `ix_sync_refresh_tokens_family_id` (`family_id`)
  - `ix_sync_refresh_tokens_owner_device` (`owner_id`, `device_id`)
  - `ix_sync_refresh_tokens_expires_at` (`expires_at`)

#### (4) `public.sync_owner_counters`（按 owner 无空洞 seq 计数器）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `owner_id` | `UUID` | NOT NULL | - | **PK** `pk_sync_owner_counters` |
| `current_seq` | `BIGINT` | NOT NULL | `0` | 当前已提交的最大 `seq` |
| `min_available_seq` | `BIGINT` | NOT NULL | `0` | 最早仍保证连续无空洞的游标基线；客户端 `after_seq < min_available_seq` 返回 `410 CURSOR_EXPIRED` |
| `last_compacted_at` | `TIMESTAMPTZ` | NULL | `NULL` | 最近压缩执行时间 |
| `last_pruned_at` | `TIMESTAMPTZ` | NULL | `NULL` | 最近过期裁剪时间 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 最近递增时间 |

> 约束 `CHECK (min_available_seq <= current_seq)`。

#### (5) `public.sync_changelog`（同步增量日志）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `owner_id` | `UUID` | NOT NULL | - | 复合主键第 1 列 |
| `seq` | `BIGINT` | NOT NULL | - | 复合主键第 2 列（按 `owner_id` 严格单调递增无空洞） |
| `entity_type` | `VARCHAR(32)` | NOT NULL | - | `'patient'` \| `'chart'` \| `'app_setting'`（`CHECK` 约束） |
| `entity_id` | `UUID` | NOT NULL | - | 对应业务行主键（`app_setting` 为 `user_settings.id`，由 `UUIDv5(SETTINGS_NS, f"{owner_id}:{key}")` 确定性生成） |
| `op` | `VARCHAR(16)` | NOT NULL | - | `'upsert'` \| `'delete'`（`CHECK` 约束） |
| `entity_version` | `INTEGER` | NOT NULL | - | 变更后的业务表 `version` |
| `changed_fields` | `JSONB` | NULL | `NULL` | `upsert` 时为列级补丁键值对（新建时含全部非系统初始列，如 `chart` 的 `patient_id`、`app_setting` 的 `key`/`value`）；`delete` 时为 `NULL` |
| `source_device_id` | `UUID` | NULL | `NULL` | 桌面 push 来源设备 ID；Web / 服务端来源为 `NULL` |
| `actor_user_id` | `UUID` | NULL | `NULL` | 实际操作人 `auth.users.id` |
| `client_mutation_id` | `VARCHAR(64)` | NULL | `NULL` | 追踪排查用 |
| `is_conflict_copy` | `BOOLEAN` | NOT NULL | `false` | 是否为冲突副本写入（用于自产回执减重判定：冲突副本必须下发完整载荷） |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 服务端写入时间 |

- 主键：`pk_sync_changelog` (`owner_id`, `seq`)
- 辅助索引：
  - `ix_sync_changelog_owner_entity_seq` (`owner_id`, `entity_type`, `entity_id`, `seq DESC`)（向前压缩合并）
  - `ix_sync_changelog_owner_created_at` (`owner_id`, `created_at`)（过期裁剪）
  - `ix_sync_changelog_created_at` (`created_at`)（全局维护扫描）

#### (6) `public.sync_idempotency_keys`（Push 幂等记录）

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `owner_id` | `UUID` | NOT NULL | - | 复合主键第 1 列 |
| `device_id` | `UUID` | NOT NULL | - | 复合主键第 2 列 |
| `mutation_id` | `VARCHAR(64)` | NOT NULL | - | 复合主键第 3 列（客户端 UUID，重试不变） |
| `result_json` | `JSONB` | NOT NULL | - | 首次处理返回的完整逐条结果对象 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 创建时间 |
| `expires_at` | `TIMESTAMPTZ` | NOT NULL | - | `created_at + SYNC_IDEMPOTENCY_RETENTION_DAYS`（默认 30 天） |

- 主键：`pk_sync_idempotency_keys` (`owner_id`, `device_id`, `mutation_id`)
- 辅助索引：`ix_sync_idempotency_keys_expires_at` (`expires_at`)。

#### (7) `public.user_settings`（按 owner 隔离的可同步用户偏好，对应 `entity_type="app_setting"`）

> 因 `public.app_settings` 为站点全局配置表（无 `owner_id`），必须新建此表承载每用户的同步偏好；协议层仍使用 `entity_type="app_setting"`，与桌面端和计划术语一致。

| 列名 | 类型 | 非空 | 默认值 | 说明 |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | - | **PK** `pk_user_settings`；`UUIDv5(USER_SETTING_NS, f"{owner_id}:{key}")` 确定性派生（多端离线同 key 创建无冲突） |
| `owner_id` | `UUID` | NOT NULL | - | 所属 `auth.users.id` |
| `key` | `VARCHAR(128)` | NOT NULL | - | 设置键（如偏好配置项；禁止写入全局管理键名） |
| `value` | `JSONB` | NOT NULL | - | 设置值 |
| `version` | `INTEGER` | NOT NULL | `1` | 乐观锁版本 |
| `server_seq` | `BIGINT` | NOT NULL | `0` | 由 `sync_owner_counters` 分配 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 创建时间 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | `now()` | 更新时间 |
| `deleted_at` | `TIMESTAMPTZ` | NULL | `NULL` | 软删列名 |

- 约束/索引：
  - `uq_user_settings_owner_key` UNIQUE (`owner_id`, `key`)
  - `ix_user_settings_owner_deleted_updated` (`owner_id`, `deleted_at`, `updated_at`)
  - `ix_user_settings_owner_server_seq` (`owner_id`, `server_seq`)

### 4.2 既有表变更 DDL

1. **`public.charts`**：
   - 新增列：`conflict_of_id UUID NULL`（语义：冲突副本指向的原检查表 UUID；普通检查表为 `NULL`）。
   - 新增索引：`ix_charts_conflict_of_id` (`conflict_of_id`) `WHERE conflict_of_id IS NOT NULL`（部分索引）。
   - 不加自引用硬外键（避免未来归档/清理顺序耦合）。
   - **冲突显示文案说明**：因 `charts` 无标题/备注列，服务端不擅自新增备注列污染现有表结构；响应、changelog 及前端/桌面 UI 依据 `conflict_of_id IS NOT NULL` + `created_at` 格式化显示 `[冲突副本 YYYY-MM-DD HH:mm]`（若后续产品需用户可编辑备注，再独立迁移加 `note` 列）。
2. **`public.patients` 与 `public.charts`**：
   - `ALTER COLUMN server_seq TYPE BIGINT`（纯扩宽，向后兼容）。
   - 保留 `public.sync_seq` 序列对象（暂不 DROP，避免回滚失败），但新写入路径不再调用 `nextval('sync_seq')`，统一由 `sync_owner_counters` 分配。
   - **存量回填**：迁移内为 `patients`/`charts` 中已出现的每个 `owner_id` 执行：
     ```sql
     INSERT INTO sync_owner_counters (owner_id, current_seq, min_available_seq)
     SELECT DISTINCT owner_id, 0, 0 FROM (
       SELECT owner_id FROM patients
       UNION
       SELECT owner_id FROM charts
     ) owners
     ON CONFLICT (owner_id) DO NOTHING;
     ```
     存量业务行**不回填**历史 `sync_changelog`；桌面端首次绑定时通过 `GET /api/v1/sync/snapshot` 全量拉取。

### 4.3 Changelog 保留天数配置与管理员接口

- **配置键名（`public.app_settings`）**：`sync_changelog_retention_days`（JSONB 整数）
- **默认值**：`90`（由 `settings.SYNC_CHANGELOG_RETENTION_DAYS: int = 90` 提供首次种子值）
- **合法范围**：`7 <= days <= 3650`
- **管理员读写接口**（复用既有 `/api/admin/settings` 风格，鉴权 `require_admin`）：
  - `GET /api/admin/settings` 响应新增字段：`syncChangelogRetentionDays: int`（默认 `90`）
  - `PUT /api/admin/settings` 请求体 `AdminSettingsPayload` 新增可选字段：`syncChangelogRetentionDays: Optional[int] = Field(default=None, ge=7, le=3650)`
  - 读/写服务函数：`app/settings_store.py` 扩展（新增 `KEY_SYNC_CHANGELOG_RETENTION_DAYS = "sync_changelog_retention_days"` 与 `get_sync_settings` / `update_sync_settings`，或合并进既有函数并返回兼容结构）。
- **维护触发接口**（鉴权 `require_admin`）：
  - `POST /api/v1/admin/sync/maintenance`（见第 7.3 节）。

### 4.4 `app/config.py` 新增配置项

全部新增于 `apps/api/app/config.py` 的 `Settings` 类（origin 无关，不硬编码任何域名）：

```python
# Desktop sync master switch & OAuth/PKCE parameters
SYNC_ENABLED: bool = False  # Phase 1-3 开发完成灰度时置 True
SYNC_OAUTH_CLIENT_ID: str = "perio-chart-desktop"
SYNC_AUTH_CODE_TTL_SECONDS: int = 60
SYNC_ACCESS_TOKEN_TTL_SECONDS: int = 900       # 15 min
SYNC_REFRESH_TOKEN_SLIDING_DAYS: int = 30
SYNC_REFRESH_TOKEN_MAX_DAYS: int = 90
SYNC_REFRESH_GRACE_SECONDS: int = 20           # 15-30s weak-network retry window
SYNC_OAUTH_SESSION_TTL_SECONDS: int = 600      # authorize -> confirm browser cookie TTL

# Changelog & maintenance (retention default seeded into app_settings)
SYNC_CHANGELOG_RETENTION_DAYS: int = 90
SYNC_CHANGELOG_COMPACT_AFTER_HOURS: int = 24
SYNC_CHANGELOG_MAX_ROWS_PER_OWNER: int = 50000
SYNC_CHANGELOG_COMPACT_TRIGGER_ROWS: int = 10000
SYNC_IDEMPOTENCY_RETENTION_DAYS: int = 30

# Sync API limits
SYNC_PUSH_MAX_MUTATIONS: int = 50
SYNC_PUSH_MAX_BYTES: int = 524288              # 512 KiB
SYNC_PULL_DEFAULT_LIMIT: int = 200
SYNC_PULL_MAX_LIMIT: int = 500
SYNC_SNAPSHOT_DEFAULT_LIMIT: int = 200
SYNC_SNAPSHOT_MAX_LIMIT: int = 500
```

---

## 5. 冻结契约：OAuth 2.1 + PKCE 与设备 API

路由前缀：`/api/v1/oauth`（与现有 `/api/v1/auth`、`/api/v1/auth/sso` 对齐）。当 `SYNC_ENABLED=False` 时，所有 `/api/v1/oauth/*` 与 `/api/v1/sync/*` 端点统一返回 `503 {"detail": {"code": "SYNC_DISABLED", "message": "桌面同步未启用"}}`。

### 5.1 公共参数与约束

- **`client_id` 固定值建议**：`perio-chart-desktop`（公共客户端，无 `client_secret`，强制 PKCE）。从 `settings.SYNC_OAUTH_CLIENT_ID` 校验。
- **`redirect_uri` 校验规则（严格精确匹配）**：
  - 正则：`^http://127\.0\.0\.1:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])/callback$`
  - 严禁 `localhost`、`[::1]`、`0.0.0.0`、HTTPS、自定义 scheme、多余 query/fragment/子路径/userinfo。
- **PKCE 规则**：
  - 强制 `code_challenge_method=S256`（拒绝 `plain` 或缺失）。
  - `code_challenge`：长度 43–128，仅 `[A-Za-z0-9_-]`。
  - `code_verifier`：长度 43–128，仅 `[A-Za-z0-9._~-]`；校验 `b64url_nopad(sha256(code_verifier.encode("ascii"))) == code_challenge`（`hmac.compare_digest` 常量时间比对）。
- **`scope`**：允许值集合 `{"sync:read", "sync:write"}`（默认/要求包含 `sync:read sync:write`）。
- **`state`**：非空，长度 16–256 字符。
- **日志脱敏**：严禁打印 `code`、`state`、`code_verifier`、`access_token`、`refresh_token`、`Authorization` 头、CSRF token。

### 5.2 浏览器登录态衔接与 CSRF 设计（因现有 API 无 Cookie）

现有 `account-kit` 仅提供无状态 Bearer JWT，浏览器直接 `GET /api/v1/oauth/authorize` 不会自动携带 `Authorization` 头。冻结方案如下（完全 origin 无关）：

1. 新增轻量 HttpOnly Cookie **`perio_oauth_sid`**（`HttpOnly`, `SameSite=Lax`, `Path=/api/v1/oauth`, `Max-Age=600`, 请求为 HTTPS 或 `X-Forwarded-Proto: https` 时 `Secure=True`）：
   - 值格式：使用 `JWT_SECRET` 派生的独立 HMAC 密钥（标签 `perio-oauth-session-v1`）签名 JWT（`typ: "oauth_browser_session"`, `sub: user_id`, `csrf: random_32B_b64url`, `exp: now + 600s`）。
2. **`POST /api/v1/oauth/session`**（Phase 2 实际实现补充）：
   - 鉴权：现有 Web `account-kit` Bearer JWT（`get_current_user`；`sync_access` token 因密钥隔离无法调用）。
   - 行为：校验通过后种下 `perio_oauth_sid` Cookie（返回 `200 {"ok": true}`，`Cache-Control: no-store`）。
3. **`GET /api/v1/oauth/authorize` 流程**（Phase 2 修订：复用现有 `/api/v1/auth/login`，不自建服务端表单验密以防绕过验证码/锁定/频控）：
   - 先严格校验全部 OAuth 参数；若参数非法（如非法 `redirect_uri` 或未知 `client_id`），**绝不重定向到该 `redirect_uri`**，直接返回 `400` HTML 错误页（严格 CSP `default-src 'none'; form-action 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`）。
   - 若请求无有效 `perio_oauth_sid` Cookie：渲染极简 HTML 登录页（CSP `default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`）：
     - 页内 JS 使用 `fetch` 以 `application/x-www-form-urlencoded` 方式 `POST /api/v1/auth/login`（`username`/`password`）获取 Web `access_token`；
     - 随后 `POST /api/v1/oauth/session`（`Authorization: Bearer <access_token>`）由服务端种下 `perio_oauth_sid` Cookie，成功后 `location.reload()` 回到确认页；
     - 若 `/api/v1/auth/login` 返回 `428`（触发图形验证码），页面提示用户先在网页端登录处理或稍后重试（本期不支持授权页内验证码）；
     - 本期不提供 Gingiva SSO 登录按钮（SSO-only 无密码账号暂无法在桌面端登录）。
   - 若已有有效 `perio_oauth_sid` Cookie：校验 `auth.users` 存在且 `assert_login_allowed(user)` 通过，渲染“确认授权桌面端”HTML 页（静态严格 CSP，不含内联脚本），展示当前服务端账号 `username`/`email`、申请的 `scope`、隐藏 CSRF 与全部 OAuth 参数，以及“确认授权”（`approve`）、“拒绝”（`deny`）、“切换其他账号”（`switch`，清 Cookie 后 303 重回登录页）按钮。

> 已知限制（Phase 2）：(1) 触发图形验证码（HTTP `428`）时须先在网页端登录处理或稍后重试，授权页暂不内置验证码交互；(2) SSO-only 无密码账号本期无法通过授权页完成桌面登录。

### 5.3 端点明细

#### (1) `GET /api/v1/oauth/authorize`
- **Query 参数**：`response_type=code`、`client_id`、`redirect_uri`、`code_challenge`、`code_challenge_method=S256`、`state`、`scope`（可选，默认 `sync:read sync:write`）。
- **响应**：`200 text/html`（登录页或授权确认页，含严格 CSP + `Cache-Control: no-store` + `X-Frame-Options: DENY`）；参数错误返 `400 text/html`；`SYNC_ENABLED=False` 返 `503`。
- **错误码**：`invalid_request`、`unsupported_response_type`、`invalid_client`、`invalid_scope`、`SYNC_DISABLED`。

#### (2) `POST /api/v1/oauth/authorize/confirm`
- **Content-Type**：`application/x-www-form-urlencoded`
- **表单参数**：`csrf_token`、`client_id`、`redirect_uri`、`code_challenge`、`code_challenge_method`、`state`、`scope`、`decision`（`approve` \| `deny`）。
- **校验**：
  - 必须存在有效 `perio_oauth_sid` Cookie，且 `hmac.compare_digest(form.csrf_token, cookie.csrf)`。
  - 重新校验 `client_id`、`redirect_uri`、`code_challenge`、`code_challenge_method=S256`、`state`、`scope`。
  - 重新查询 `auth.users` 并执行 `assert_login_allowed(user)`。
- **行为**：
  - `decision=deny`：`302` 重定向至 `{redirect_uri}?error=access_denied&state={state}`。
  - `decision=approve`：生成 `raw_code = secrets.token_urlsafe(32)`，写入 `oauth_auth_codes`（存 `code_hash`，TTL `60s`），消费/清除 `perio_oauth_sid` Cookie，`302` 重定向至 `{redirect_uri}?code={raw_code}&state={state}`。
- **错误码**：CSRF/Cookie 无效返 `403`；用户已禁用返 `403`；参数非法返 `400`。

#### (3) `POST /api/v1/oauth/token`
- **Content-Type**：`application/x-www-form-urlencoded`（兼容 `application/json`）
- **模式 A：`grant_type=authorization_code`**
  - 参数：`grant_type`、`code`、`redirect_uri`、`client_id`、`code_verifier`、`device_id`（UUID）、`device_name`（≤128）、`platform`（≤32）、`app_version`（≤32）。
  - 校验与原子消费：
    1. `SELECT ... FROM oauth_auth_codes WHERE code_hash = $1 FOR UPDATE`。
    2. 校验存在、`used_at IS NULL`、`expires_at > now()`、`client_id` 一致、`redirect_uri` 完全一致。
    3. 立即设置 `used_at = now()` 并先于后续逻辑保证并发重放仅 1 次成功（或在同一事务内更新，失败 rollback——推荐即使 `code_verifier` 校验失败也先提交 `used_at = now()` 防爆破，同 `sso_service._consume_state` 策略！）。
    4. 校验 `S256(code_verifier) == code_challenge`。
    5. 校验 `auth.users` 仍可登录（`assert_login_allowed`）。
    6. 注册/更新 `sync_devices`（同 `owner_id` 且未吊销允许更新元数据；跨 `owner_id` 拒 `400`；已吊销拒 `400 invalid_grant`）。
    7. 签发 `access_token`（15m JWT，见第 8 节）与 `refresh_token`（不透明 `secrets.token_urlsafe(48)`，写 `sync_refresh_tokens`，`expires_at = now + 30d`，`family_expires_at = now + 90d`）。
- **模式 B：`grant_type=refresh_token`**
  - 参数：`grant_type`、`refresh_token`、`client_id`、`device_id`（可选核对）、`refresh_request_id`（可选但**桌面端必传** UUID，≤64 字符）。
  - **轮换 + 重用检测 + 20s 宽限窗细节**：
    1. `SELECT ... FROM sync_refresh_tokens WHERE token_hash = $1 FOR UPDATE`。
    2. 未找到 → `400 {"error": "invalid_grant", "error_description": "refresh token invalid"}`。
    3. 若 `client_id` 或传入的 `device_id` 不匹配 → `400 invalid_grant`。
    4. 查 `sync_devices`（须未吊销）与 `auth.users`（须 `assert_login_allowed`）；不满足 → 返 `400 invalid_grant`（或 `401` 语义，客户端均置 `auth_expired`）。
    5. **若 `revoked_at IS NOT NULL`**：
       - 若 `revoked_reason == 'rotated'` **且** `grace_expires_at > now()` **且** `refresh_request_id` 非空 **且** `rotated_request_id == refresh_request_id` **且** `grace_response_enc IS NOT NULL`：
         - **命中宽限窗**：解密 `grace_response_enc` 直接返回完全一致的新 token 对（不再次轮换、不吊销家族）。
       - **否则**：视为令牌重用攻击！立即吊销整个 `family_id`（`UPDATE sync_refresh_tokens SET revoked_at=now(), revoked_reason='reuse_detected', grace_response_enc=NULL WHERE family_id=$1 AND revoked_at IS NULL`）并吊销该设备（`sync_devices.revoked_at=now(), revoked_reason='reuse_detected'`），commit 后返 `400 {"error": "invalid_grant", "error_description": "refresh token reused"}`。
    6. 若 `expires_at <= now()` 或 `family_expires_at <= now()` → 返 `400 invalid_grant`。
    7. **正常轮换**：
       - 生成新 `access_token`（15m）与新 `refresh_token`（`expires_at = min(now + 30d, old.family_expires_at)`，继承 `family_id` 与 `family_expires_at`）。
       - 插入新行，标记旧行 `revoked_at=now()`, `revoked_reason='rotated'`, `replaced_by_id=new.id`, `rotated_request_id=req.refresh_request_id`, `grace_expires_at=now+20s`, `grace_response_enc=encrypt(response_json)`（仅在 `refresh_request_id` 非空时缓存）。
       - 更新 `sync_devices.last_seen_at = now()`, `last_ip = client_ip`。
- **成功响应（`200 application/json`，含 `Cache-Control: no-store`）**：
  ```json
  {
    "token_type": "Bearer",
    "access_token": "<jwt>",
    "expires_in": 900,
    "refresh_token": "<opaque>",
    "refresh_expires_in": 2592000,
    "scope": "sync:read sync:write",
    "device_id": "<uuid>",
    "user": {
      "id": "<uuid>",
      "username": "alice",
      "email": "alice@example.com"
    }
  }
  ```
- **错误响应格式**：标准 OAuth JSON `{"error": "<code_str>", "error_description": "<msg>"}`；错误码：`invalid_request`、`invalid_client`、`invalid_grant`、`unsupported_grant_type`、`SYNC_DISABLED`。

#### (4) `POST /api/v1/oauth/revoke`
- **鉴权方式（满足其一）**：
  1. 请求体带 `token`（`refresh_token`）：仅能吊销该 token 对应的 `family_id` 与 `device_id`（可无 `Authorization` 头）。
  2. 请求头带有效 `sync_access` Bearer token 或 Web `account-kit` Bearer JWT：吊销指定 `device_id` / `token`（**必须**校验归属当前 `user_id`）。
- **参数**：`token`（可选）、`token_type_hint`（`refresh_token`）、`device_id`（可选，需鉴权头）。
- **行为**：标记 `sync_refresh_tokens.revoked_at = now()`（清 `grace_response_enc`）与 `sync_devices.revoked_at = now()`、`revoked_reason = 'revoke'`；遵循 RFC 7009，未知/已吊销 token 亦返回 **`200 {"revoked": true}`**（不泄露存在性）。

#### (5) 设备管理端点（供 Web 设置页/桌面退出全部设备使用，复用 Web `get_current_user`）
- `GET /api/v1/sync/devices`：列出当前用户全部未吊销（及可选 `?include_revoked=true`）设备列表。
- `DELETE /api/v1/sync/devices/{device_id}`：移除指定设备（标记 `sync_devices.revoked_at=now()`, `revoked_reason='device_removed'`，并吊销其全部 `sync_refresh_tokens`）。
- `POST /api/v1/sync/devices/revoke-all`：一键吊销当前用户全部桌面设备（`revoked_reason='logout_all'`）。

---

## 6. 冻结契约：Sync 同步 API

路由前缀：`/api/v1/sync`。所有端点均强制使用 `get_sync_context` 鉴权（见第 8 节），返回体仅涉及 `ctx.owner_id` 作用域数据。HTTP `gzip` 压缩本期不在应用层实现，由反向代理统一处理。

### 6.1 字段白名单（基于真实列名，严禁 Mass-Assignment）

客户端 `patch` 中出现任何不在下表内的键（特别是 `owner_id`、`id`、`version`、`server_seq`、`created_at`、`updated_at`、`deleted_at`、`conflict_of_id`），服务端直接返回该条 `rejected`（`code: "FIELD_NOT_ALLOWED"`）。

| `entity_type` | 对应服务端表 | 可写白名单字段 | 新建（远端无此 ID）必填字段 | 约束 / 校验 |
|---|---|---|---|---|
| `patient` | `public.patients` | `record_no`, `name`, `gender`, `birth_date`, `phone`, `id_card` | `name`（`record_no` 缺失可拒或自动生成，推荐客户端必填非空） | 长度与枚举同 `PatientPayload`；`id_card` 去首尾空白并转大写；`record_no` 需满足同 `owner_id` 未删唯一 |
| `chart` | `public.charts` | `patient_id`（仅新建可写，更新禁止改归属患者）, `chart_date`, `data`, `bone_loss_percent`, `smoking`, `systemic`, `visible_items` | `patient_id`, `chart_date` | `patient_id` 必须属于 `ctx.owner_id`（若不存在返回 `rejected`/`PARENT_PATIENT_MISSING`）；`bone_loss_percent` 0–100；`smoking`/`systemic`/`visible_items` 枚举同 `ChartCreatePayload` |
| `app_setting` | `public.user_settings` | `key`, `value` | `key`, `value` | `key` 长度 1–128，禁止以 `system.` / `allow_register` / `require_approval` / `sync_changelog_` 等保留前缀覆盖站点全局配置；更新时禁止修改 `key` |

> **患者删除级联约束**：当 push 收到 `entity_type="patient", op="delete"` 时，在同一事务/SAVEPOINT 内软删该患者**及其所有未删 `charts`**，并为患者与每张被级联软删的 `chart` 各自递增 `version` 并写入一条 `op="delete"` 的 `sync_changelog`。

### 6.2 `GET /api/v1/sync/preflight`

首次绑定预检用，只返回计数与轻量元数据索引，**不下发 `charts.data` 正文**。

- **Query 参数**：`entity_type`（可选；不传返回汇总计数 + 分批摘要），`cursor`（可选），`limit`（默认 500，最大 2000）。
- **响应 `200`**：
  ```json
  {
    "server_now": "2026-12-22T22:50:00+00:00",
    "current_seq": 128,
    "counts": {
      "patients": 42,
      "charts": 135,
      "app_settings": 3
    },
    "items": [
      {
        "entity_type": "patient",
        "entity_id": "<uuid>",
        "version": 3,
        "updated_at": "2026-12-20T10:00:00+00:00",
        "record_no": "P20261220-001"
      },
      {
        "entity_type": "chart",
        "entity_id": "<uuid>",
        "patient_id": "<uuid>",
        "chart_date": "2026-12-20",
        "version": 5,
        "updated_at": "2026-12-20T11:30:00+00:00",
        "conflict_of_id": null
      },
      {
        "entity_type": "app_setting",
        "entity_id": "<uuid>",
        "key": "ui.tooth_numbering",
        "version": 1,
        "updated_at": "2026-12-19T08:00:00+00:00"
      }
    ],
    "next_cursor": null,
    "has_more": false
  }
  ```
  - 分页规则：按 `(entity_type, entity_id)` keyset 游标（Base64 JSON `{"t": "...", "id": "..."}`），**禁止 `OFFSET`**。

### 6.3 `GET /api/v1/sync/snapshot`

全量快照拉取，仅返回未软删行（`deleted_at IS NULL`）。

- **Query 参数**：
  - `snapshot_seq`（可选 `int`）：首次不传时服务端读取并锁定返回 `current_seq`；后续分页必须回传该值。
  - `entity_type`（可选：`patient` \| `chart` \| `app_setting`；不传按 `patient → chart → app_setting` 顺序推进）。
  - `cursor`（可选，keyset 游标 `id > last_id`，Base64 JSON，禁止 `OFFSET`）。
  - `limit`（默认 `200`，范围 `1..500`）。
- **响应 `200`**：
  ```json
  {
    "snapshot_seq": 128,
    "server_now": "2026-12-22T22:50:00+00:00",
    "entity_type": "patient",
    "items": [
      {
        "entity_type": "patient",
        "entity_id": "<uuid>",
        "version": 3,
        "server_seq": 45,
        "updated_at": "2026-12-20T10:00:00+00:00",
        "row": {
          "id": "<uuid>",
          "record_no": "P20261220-001",
          "name": "张三",
          "gender": "male",
          "birth_date": "1990-01-01",
          "phone": "",
          "id_card": "",
          "version": 3,
          "created_at": "...",
          "updated_at": "..."
        }
      }
    ],
    "next_cursor": "<opaque-b64-or-null>",
    "next_entity_type": "chart",
    "has_more": true
  }
  ```
- **一致性说明**：快照拉完后桌面置 `last_seq = snapshot_seq`，并**立刻**发起一次 `GET /api/v1/sync/pull?after_seq={snapshot_seq}` 补齐快照期间并发写入（含删除）。若 `snapshot_seq < min_available_seq` 或 `snapshot_seq > current_seq`，返回 `410 CURSOR_EXPIRED`。

### 6.4 `GET /api/v1/sync/pull`

- **Query 参数**：
  - `after_seq`（必填 `int >= 0`）
  - `limit`（可选，默认 `200`，范围 `1..500`）
- **游标过期校验**：
  - 读取 `sync_owner_counters`（无行则视为 `current_seq = 0, min_available_seq = 0`）。
  - 若 `after_seq < min_available_seq` 或 `after_seq > current_seq`：返回 **HTTP `410 Gone`**：
    ```json
    {
      "detail": {
        "code": "CURSOR_EXPIRED",
        "message": "同步游标已过期或超出服务端当前序列，请执行全量快照重同步",
        "min_available_seq": 100,
        "current_seq": 250
      }
    }
    ```
- **查询与响应优化**：
  1. 取 `WHERE owner_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`（最多 `limit + 1` 条判定 `has_more`）。
  2. `next_seq` = 本批读取到的原始最大 `seq`（空批时等于 `after_seq`）。
  3. **自产回执减重**：若某条日志 `source_device_id == ctx.device_id` **且** `is_conflict_copy == false`，仅返回轻量回执头（省略 `changed_fields`）：
     ```json
     {"seq": 130, "entity_type": "chart", "entity_id": "<uuid>", "op": "upsert", "entity_version": 4, "self": true}
     ```
  4. **批内聚合**：对非自产且同批出现多次的 `(entity_type, entity_id)`：
     - 若最新条为 `delete`：折叠为一条 `delete`（`seq` 取该实体本批最大 `seq`）。
     - 若均为 `upsert`：按 `seq` 升序合并 `changed_fields` 写入一条 `upsert`（保留 `entity_version` 和 `seq` 为最新值，若其中含 `is_conflict_copy=true` 则保留 `conflict_of_id` 标识）。
  5. **补齐新建外键**：`upsert` 载荷中服务端保证包含实体关联标识（`chart` 新建必含 `patient_id`、`conflict_of_id`；`app_setting` 必含 `key`）。
- **响应 `200`**：
  ```json
  {
    "events": [
      {
        "seq": 129,
        "entity_type": "chart",
        "entity_id": "<uuid>",
        "op": "upsert",
        "entity_version": 4,
        "changed_fields": {"smoking": "light", "updated_at": "..."},
        "is_conflict_copy": false,
        "conflict_of_id": null,
        "self": false,
        "created_at": "2026-12-22T22:49:10+00:00"
      }
    ],
    "next_seq": 130,
    "current_seq": 130,
    "has_more": false,
    "server_now": "2026-12-22T22:50:00+00:00"
  }
  ```

### 6.5 `POST /api/v1/sync/push`

- **请求体上限**：`mutations` 数量 ≤ `50`，原始请求体 ≤ `512 KiB`（超出返 `413 Payload Too Large`）。
- **请求体 JSON**：
  ```json
  {
    "client_sent_at": "2026-12-22T22:49:58+00:00",
    "mutations": [
      {
        "mutation_id": "5f6e...-uuid",
        "entity_type": "chart",
        "entity_id": "c1a2...-uuid",
        "op": "upsert",
        "base_version": 3,
        "patch": {
          "smoking": "heavy"
        },
        "client_updated_at": "2026-12-22T22:48:10+00:00"
      }
    ]
  }
  ```
- **事务与幂等处理模型**：
  - 按 `mutation` 顺序**逐条在独立 `SAVEPOINT`（或独立小事务）**内执行，允许部分成功、部分失败不拖垮整批。
  - 每条先查 `sync_idempotency_keys` `(ctx.owner_id, ctx.device_id, mutation_id)`：
    - 命中 → 直接返回 `status: "duplicate"`（附原 `result_json`，**不重放写入、不分配新 `seq`、不生成重复副本**）。
  - 执行成功/确定性拒绝（`applied` / `conflict_resolved` / `rejected`）后，在同一事务写入 `sync_idempotency_keys`（`retryable_error` **不写**幂等表，以便客户端退避重试）。
  - **禁止**客户端因为 push 返回了 `assigned_seq` 而跳过 pull 直接推进本地 `last_seq`（响应注明 `assigned_seq` 仅用于追踪与回执核对）。
- **响应 `200`**：
  ```json
  {
    "server_now": "2026-12-22T22:50:00+00:00",
    "results": [
      {
        "mutation_id": "5f6e...-uuid",
        "status": "applied",
        "entity_type": "chart",
        "entity_id": "c1a2...-uuid",
        "new_version": 4,
        "assigned_seq": 131
      },
      {
        "mutation_id": "9a8b...-uuid",
        "status": "duplicate",
        "entity_type": "chart",
        "entity_id": "c1a2...-uuid",
        "original_result": { ... }
      },
      {
        "mutation_id": "7c7d...-uuid",
        "status": "conflict_resolved",
        "entity_type": "chart",
        "entity_id": "c1a2...-uuid",
        "winner": "client",
        "resolution": "copy_saved",
        "new_version": 5,
        "assigned_seq": 133,
        "copy_entity_id": "d4e5...-uuidv5",
        "copy_assigned_seq": 132,
        "server_row": { ... }
      },
      {
        "mutation_id": "1111...-uuid",
        "status": "rejected",
        "error_code": "FIELD_NOT_ALLOWED",
        "message": "不允许写入字段: owner_id"
      },
      {
        "mutation_id": "2222...-uuid",
        "status": "retryable_error",
        "error_code": "LOCK_TIMEOUT",
        "message": "服务端繁忙，请稍后重试"
      }
    ]
  }
  ```
- **逐条 `status` 枚举（冻结）**：`applied` \| `duplicate` \| `conflict_resolved` \| `rejected` \| `retryable_error`。
- **常用 `rejected` 错误码**：`FIELD_NOT_ALLOWED`、`VALIDATION_ERROR`、`PARENT_PATIENT_MISSING`、`OWNER_MISMATCH`、`RECORD_NO_TAKEN`、`IMMUTABLE_FIELD`、`RESERVED_SETTING_KEY`。

### 6.6 冲突仲裁规则（冻结）

#### (1) 时钟漂移修正与“最新”裁决公式

```python
skew = server_now - client_sent_at
effective_client_ts = min(client_updated_at + skew, server_now)
diff_seconds = (effective_client_ts - server_row.updated_at).total_seconds()
# 差值 > 1.0s 时较晚者胜；|diff_seconds| <= 1.0s 时确定性由服务端胜出
client_wins = diff_seconds > 1.0
```

#### (2) 无实质冲突短路
若 `base_version < server.version`（或首次合并 `base_version is None` 且服务端已存在同 UUID），但规范化后待应用 patch 的每一列值与服务端当前行完全相等（`op='upsert'`），或两端均已软删（`op='delete'`），则按无实质变化返回 `applied`（不递增 `version`、不增 `seq`、不生成副本）。

#### (3) `charts`（检查表）—— 最新胜 + 旧版另存 UUIDv5 副本

- **UUIDv5 确定性派生**：
  ```python
  SYNC_CONFLICT_NAMESPACE = uuid.UUID("a3b5c7d9-1e2f-4a6b-8c9d-0e1f2a3b4c5d")  # 冻结常量
  copy_entity_id = uuid.uuid5(
      SYNC_CONFLICT_NAMESPACE,
      f"{owner_id}:{device_id}:{mutation_id}",
  )
  ```
  相同 `(owner_id, device_id, mutation_id)` 永远得到同一个副本 UUID，天然防重。
- **副本字段**：复制旧版本的 `owner_id`、`patient_id`、`chart_date`、`data`、`bone_loss_percent`、`smoking`、`systemic`、`visible_items`，置 `conflict_of_id = original_chart.id`，`version = 1`，`deleted_at = NULL`。
- **Update vs Update 冲突**：
  - **服务端较新（`client_wins=False`）**：保留原行不动；将 `patch` 叠合至原行当前基线（或若客户端为新建 `base_version=None` 且同 UUID 已存在则直接用 `patch` 完整数据）后插入为副本 `copy_entity_id`；写 1 条副本 `upsert` changelog（`is_conflict_copy=True`, `source_device_id=None` 或保留追踪并在 pull 中**强制下发完整载荷**不走自产回执减重）；返回 `{winner: "server", resolution: "copy_saved", server_row, copy_entity_id, copy_assigned_seq}`。
  - **客户端较新（`client_wins=True`）**：先将服务端旧行快照插入为副本 `copy_entity_id`（写副本 `upsert` changelog，`is_conflict_copy=True`）；再用客户端 `patch` 更新原行（`version+1`、写原行 `upsert` changelog）；返回 `{winner: "client", resolution: "copy_saved", new_version, assigned_seq, copy_entity_id, copy_assigned_seq}`。
- **Edit vs Delete 冲突（临床数据绝不静默丢失）**：
  - **编辑较新（客户端 `upsert` 遇服务端已软删且 `client_wins=True`，或客户端 `delete` 遇服务端较新更新且 `not client_wins`）**：恢复/保留编辑后的原行（`deleted_at = NULL`），返回 `{winner: "edit", resolution: "restored_from_delete", ...}`。
  - **删除较新（客户端 `upsert` 遇服务端已软删且 `not client_wins`，或客户端 `delete` 遇服务端较旧更新且 `client_wins=True`）**：原 UUID 保持 `deleted_at` 软删状态；同时将旧/未同步的编辑状态另存为 `copy_entity_id` 冲突副本（`deleted_at = NULL`, `conflict_of_id = original.id`），写副本 changelog（`is_conflict_copy=True`），返回 `{winner: "delete", resolution: "copy_saved", copy_entity_id, copy_assigned_seq, ...}`。

#### (4) `patients`（患者档案）—— 字段级合并，同字段最新胜

- 不自动生成重复患者副本。
- 计算 `server_changed`：若可比对，逐字段检查客户端 `patch` 中的每个键：
  - 若服务端自上次以来未改动该字段（或值相同）：直接采用客户端值。
  - 若服务端该字段与客户端值不同且 `base_version != server.version`：按 `client_wins`（同一时钟修正公式 + 1s 裁决）决定该字段胜出值。
- 合并后校验 `uq_patients_owner_record_no`（同 `owner_id` 未删唯一）；若新 `record_no` 撞到**另一位**患者，返回 `rejected`（`code: "RECORD_NO_TAKEN"`）。
- 编辑 vs 删除冲突：
  - 编辑较新 → 恢复原患者（`deleted_at = NULL`）并合并最新字段，返回 `conflict_resolved`（`resolution: "restored_from_delete"`）。
  - 删除较新 → 保持软删状态，返回 `conflict_resolved`（`winner: "delete"`, `server_row`）。
- 仅写 1 条原患者 `upsert`/`delete` changelog，返回 `conflict_fields` 列表供客户端提示用户。

#### (5) `app_setting`（`user_settings`）—— 按键 LWW

- 根据 `key` 计算确定性 `entity_id = uuid.uuid5(USER_SETTING_NS, f"{owner_id}:{key}")`（冻结常量 `USER_SETTING_NS = uuid.UUID("b4c6d8e0-2f3a-4b5c-9d0e-1f2a3b4c5d6e")`）。
- 当 `base_version < server.version`（或新建冲突）：按 `client_wins`（时钟修正 + 1s 裁决）决定是否覆盖 `value` / `deleted_at`。
- 服务端胜出时返回 `conflict_resolved` (`winner: "server"`, `server_row`)，不改行、不分配新 `seq`。

---

## 7. 冻结契约：Changelog 写入、压缩与裁剪

### 7.1 统一写入服务 `app/sync_changelog.py`

签名草案：

```python
async def append_changelog(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    entity_type: Literal["patient", "chart", "app_setting"],
    entity_id: uuid.UUID,
    op: Literal["upsert", "delete"],
    entity_version: int,
    changed_fields: Optional[dict[str, Any]],
    actor_user_id: Optional[uuid.UUID] = None,
    source_device_id: Optional[uuid.UUID] = None,
    client_mutation_id: Optional[str] = None,
    is_conflict_copy: bool = False,
) -> int:
    """在当前业务事务内按 owner_id 行锁分配连续无空洞 seq，并写入 sync_changelog。

    调用方必须负责更新业务行 server_seq = returned_seq（以及 updated_at / version），
    且在同一 db.commit() 内提交，严禁单独 commit。
    """
```

行锁与防空洞步骤（事务内顺序执行，避免死锁）：
1. `INSERT INTO sync_owner_counters (owner_id, current_seq, min_available_seq) VALUES (:owner_id, 0, 0) ON CONFLICT (owner_id) DO NOTHING`。
2. `SELECT current_seq FROM sync_owner_counters WHERE owner_id = :owner_id FOR UPDATE`（同一 `owner_id` 写入串行化，跨 `owner` 零竞争）。
3. `next_seq = current_seq + 1`。
4. `UPDATE sync_owner_counters SET current_seq = :next_seq, updated_at = now() WHERE owner_id = :owner_id`。
5. `INSERT INTO sync_changelog (...) VALUES (...)`。
6. 返回 `next_seq` 赋给业务行的 `server_seq`。

> **死锁预防**：若单事务内同时涉及多个实体（如 `delete_patient` 级联软删多张 `chart`），所有行属于同一 `owner_id`，首次调用 `append_changelog` 即取得该 `owner_id` 的 counter 行锁，后续同事务调用无额外阻塞。

### 7.2 既有写入口逐一接线映射表

对应第 2.3 节枚举的全部 14 个入口：

| # | 既有写入口 | 接线方式 | `entity_type` / `op` | `changed_fields` 内容 | 备注 |
|---|---|---|---|---|---|
| 1 | `POST /api/patients` (`create_patient`) | `db.flush()` 后调 `append_changelog`，赋 `patient.server_seq` | `patient` / `upsert` | 全部初始业务列（`record_no`, `name`, `gender`, `birth_date`, `phone`, `id_card`, `updated_at`） | `source_device_id=None` |
| 2 | `PUT /api/patients/{patient_id}` (`update_patient`) | 仅当字段实际变化时调 `append_changelog` 并 bump `version` / `server_seq` | `patient` / `upsert` | **仅本次变更列** + `updated_at` | 修正“无变化也 bump”的行为 |
| 3 | `DELETE /api/patients/{patient_id}` (`delete_patient`) | 患者与逐张未删 `chart` 各调 `append_changelog` | `patient` / `delete`；每张 `chart` / `delete` | `None` | 同事务原子提交 |
| 4 | `POST /api/patients/batch-import` (`batch_import_patients`) | 新建/更新患者调 `append_changelog`；overwrite 软删旧 `chart` 逐张调 `delete`；新建每张 `chart` 调 `upsert` | 相应实体 / `upsert` 或 `delete` | 新建/覆盖含全部业务列；`delete` 为 `None` | 整批同事务 |
| 5 | `POST /api/patients/batch-delete` (`batch_delete_patients`) | 同 #3，逐患者与逐 `chart` 调用 | `patient` / `delete`；每张 `chart` / `delete` | `None` | 整批同事务 |
| 6 | `POST /api/patients/batch-export` | **不接入** | - | - | 只读业务 |
| 7 | `POST /api/patients/{patient_id}/charts` (`create_chart`) | 新 `chart` `db.flush()` 后调 `append_changelog`；父 `patient` 仅更新 `updated_at`（用于列表排序），**不再调用 `touch(patient)` 推 `patient.server_seq`** | `chart` / `upsert` | 全部初始列（含 `patient_id`, `chart_date`, `data`, `bone_loss_percent`, `smoking`, `systemic`, `visible_items`, `conflict_of_id`, `updated_at`） | 避免无意义患者同步噪音 |
| 8 | `PUT /api/charts/{chart_id}` (`update_chart`，含 Web 自动保存与强覆盖) | 按 `payload.model_fields_set` 提取实际变更列，有变化时调 `append_changelog` 赋 `chart.server_seq`；父 `patient` 仅更新 `updated_at` | `chart` / `upsert` | **仅实际变更列** + `updated_at`（Web 自动保存已是列级增量） | 保留现有编辑锁与 `expected_version` 校验 |
| 9 | `DELETE /api/charts/{chart_id}` (`delete_chart`) | 调 `append_changelog` 赋 `chart.server_seq`；父 `patient` 仅更新 `updated_at` | `chart` / `delete` | `None` | 软删 |
| 10–12 | `patient_edit_locks` (`acquire`/`heartbeat`/`release`) | **不接入** | - | - | 临时 Web 租约 |
| 13 | `PUT /api/admin/settings` | **不接入** | - | - | 站点全局配置 |
| 14 | `POST /api/admin/users/{user_id}/reset-password` | **不写 changelog**；但**必须**显式调用 `revoke_all_user_sync_devices(db, user_id, reason="password_changed")` | - | - | 补齐绕过 `account-kit` 钩子的吊销缺口 |

> **审计解耦规则**：`sync_changelog` 面向同步、允许压缩与 90 天裁剪；`audit_events` 面向合规留痕、不受同步维护影响。桌面 push 写入 `audit_events` 时，在 `metadata` JSONB 写入：
> `{"channel": "desktop_sync", "device_id": str(device_id), "mutation_id": mutation_id, "client_updated_at": ..., "conflict": ...}`。

### 7.3 压缩合并、过期裁剪算法与触发方式

#### 算法（按 `owner_id` 独立事务加锁执行）
1. **并发互斥**：使用 `pg_try_advisory_xact_lock(hashtext('sync_maint:' || owner_id::text))` 防止并发重复维护。
2. **向前合并压缩（Coalescing）**：
   - 窗口：`created_at < now() - interval '{compact_after_hours} hours'`（默认 `24h`）。
   - 按 `(entity_type, entity_id)` 分组（仅处理该实体在窗口内有 ≥2 条日志的组）：
     - 若最大 `seq` 那条为 `delete`：删除窗口内该实体所有 `seq < max_seq` 的日志行，保留最新 `delete`。
     - 若最大 `seq` 那条为 `upsert`：按 `seq` 升序合并所有 `changed_fields`（若其中含 `is_conflict_copy=true` 保留 `true`），更新到 `max_seq` 那一行，删除其余 `seq < max_seq` 行。
   - **安全不变量**：永远向前并入 `max_seq`，因此任何 `after_seq >= min_available_seq` 的客户端绝不漏掉字段变更或删除。
3. **过期裁剪（Retention）**：
   - 从 `public.app_settings` 读取 `sync_changelog_retention_days`（默认 `90`）。
   - 删除 `created_at < now() - make_interval(days => retention_days)` 的日志行，记录 `max_pruned_seq`。
   - 若该 `owner_id` 剩余总行数仍 > `SYNC_CHANGELOG_MAX_ROWS_PER_OWNER`（默认 `50000`），按 `seq ASC` 额外裁剪至上限，并更新 `max_pruned_seq`。
   - 同步更新 `sync_owner_counters.min_available_seq = GREATEST(min_available_seq, COALESCE(max_pruned_seq, 0))`，`last_compacted_at = now()`，`last_pruned_at = now()`。
4. **全局附带清理**：
   - `DELETE FROM sync_idempotency_keys WHERE expires_at <= now()`。
   - `DELETE FROM oauth_auth_codes WHERE expires_at <= now()`。
   - `UPDATE sync_refresh_tokens SET grace_response_enc = NULL WHERE grace_expires_at <= now() AND grace_response_enc IS NOT NULL`。
   - `DELETE FROM sync_refresh_tokens WHERE expires_at <= now() - interval '7 days'`（保留 7 天用于排障与审计）。

#### 触发方式（当前仓库无定时任务框架，取舍如下）
- 仓库现状：无 Celery / APScheduler / cron 容器依赖。
- **冻结方案（管理员接口手动 / cron 触发为主，零新增基础设施）**：
  1. **管理员手动触发接口**：`POST /api/v1/admin/sync/maintenance`（`require_admin` + 动态 `SYNC_ENABLED` 门控，可选参数 `owner_id`、`dry_run`、`force_compact`），返回各 owner 压缩/裁剪条数、全局清理统计与耗时（供运维 cron 定时调用或管理台手动触发）。
  2. **本期不做应用启动机会性清理与 pull/push 后机会性触发**：仓库当前无 lifespan 基础设施，避免拖慢启动或引入隐式后台任务；`app/sync_maintenance.py` 维护函数本身保持完整可测。
- **取舍**：避免为单一清理任务引入 Redis/Celery 运维复杂度；运维可通过宿主机 `crontab` / k8s CronJob 定时 `curl -X POST /api/v1/admin/sync/maintenance`。CLI 子命令（如 `python -m app.cli sync-maintain`）本期可选不做。

---

## 8. 冻结契约：鉴权依赖与令牌隔离

### 8.1 密码学级令牌隔离（不改动 `account-kit`）

- 现有 `account_kit.deps.user_from_access_token` **不校验 `typ`/`aud`**，仅使用 `settings.JWT_SECRET` 验签 HS256。
- 若直接用 `settings.JWT_SECRET` 签发桌面 `sync_access` token，它就能直接调用所有 Web 与 `/api/admin/*` 路由！
- **冻结方案**：桌面同步 access token 使用**独立派生 HMAC 密钥**签发与验签：
  ```python
  def _sync_jwt_secret() -> str:
      return hmac.new(
          settings.JWT_SECRET.encode("utf-8"),
          b"perio-sync-access-v1",
          hashlib.sha256,
      ).hexdigest()
  ```
  - 结果：
    - `sync_access` token **无法**通过 `account_kit.deps.get_current_user` / `require_admin`（签名不匹配）。
    - Web 登录 JWT **无法**通过 `get_sync_context`（签名不匹配）。
    - **零改动 `account-kit` 上游包**，部署无需额外配置第二个 secret（仍随 `JWT_SECRET` 轮换）。

### 8.2 `sync_access` JWT Claims（HS256，TTL 15 分钟）

```json
{
  "typ": "sync_access",
  "aud": "perio-sync",
  "sub": "<owner_user_id_uuid>",
  "device_id": "<device_id_uuid>",
  "scope": "sync:read sync:write",
  "jti": "<uuid4>",
  "iat": 1766443800,
  "exp": 1766444700
}
```

### 8.3 `get_sync_context` 依赖校验链

```python
@dataclass(frozen=True)
class SyncContext:
    user: User
    owner_id: uuid.UUID
    device_id: uuid.UUID
    scopes: frozenset[str]
    jti: str
```

校验顺序（`app/sync_auth.py:get_sync_context`）：
1. 检查 `settings.SYNC_ENABLED`，若为 `False` → `503 SYNC_DISABLED`。
2. 从 `Authorization: Bearer <token>` 解析 JWT（使用 `_sync_jwt_secret()`，固定 `algorithms=["HS256"]`，校验 `aud="perio-sync"`）。
3. 校验 `payload["typ"] == "sync_access"`、解析 `sub` (`owner_id`) 与 `device_id` 为有效 `UUID`。
4. 查 `auth.users`（`get_user_by_id(db, owner_id)`），调用 `account_kit.approval.assert_login_allowed(user)`（账号被禁用/待审/拒绝**立即**失效）。
5. 查 `public.sync_devices`：`WHERE id = :device_id AND owner_id = :owner_id`，要求存在且 **`revoked_at IS NULL`**（设备被吊销**立即**返回 `401 DEVICE_REVOKED`）。
6. 校验端点所需 scope（如 `require_sync_write` 检查 `"sync:write" in ctx.scopes`）。
7. **绝不**从请求 query/body 读取 `owner_id` 或 `device_id` 作为授权依据。

### 8.4 与 `account-kit` 吊销事件接线

在 `app/account_kit_host.py` 的 `AccountKitConfig` 中接入：
- `on_password_changed=_on_password_changed` → 调 `revoke_all_user_sync_devices(db, user.id, reason="password_changed")`
- `on_deleted=_on_deleted` → 调 `revoke_all_user_sync_devices(db, user.id, reason="account_deleted")`
- `on_audit=_on_audit`：
  - 若 `event == "logout"` 且 `meta.get("all_devices") is True` → `revoke_all_user_sync_devices(db, user_id, reason="logout_all")`（**普通 Web 退出不触发**！）
  - 若 `event == "admin_user_updated"` 且 `meta.get("changes", {}).get("is_active") == [True, False]` 或 `approval_status` 从 `"approved"` 变为其他 → `revoke_all_user_sync_devices(db, user_id, reason="account_disabled")`
- 宿主路由 `app/routers/config.py:admin_reset_password` 中显式调用 `revoke_all_user_sync_devices(db, user_id, reason="password_changed")`。

---

## 9. 遗留风险与 Phase 1–3 实施文件清单预估

### 9.1 遗留风险与缓解措施

| 风险 | 影响 | 缓解 / 验收点 |
|---|---|---|
| `patients`/`charts` `server_seq` 原为 `INTEGER` | 长期高频同步潜在溢出 | Phase 1 迁移扩宽为 `BIGINT` |
| `public.app_settings` 全局与用户偏好混概念 | 误把站点注册开关同步到桌面 | 契约冻结新建 `public.user_settings`，黑名单拦截全局保留键名 |
| `charts` 无标题/备注列 | 冲突副本难以一眼区分 | 使用 `conflict_of_id` + `created_at` 渲染 `[冲突副本 YYYY-MM-DD HH:mm]` |
| `test_sync_fields_advance` 断言全局 `sync_seq` | Phase 1 切换后既有测试失败 | Phase 1 同步更新该测试断言为 `sync_owner_counters.current_seq` |
| `admin_reset_password` 绕过 `account-kit` 钩子 | 管理员重置密码后桌面设备未吊销 | 在该端点显式调 `revoke_all_user_sync_devices` 并补测试 |
| `on_logout` 不带 `all_devices` 参数 | 误将普通 Web 退出也踢掉桌面 | 使用 `on_audit` 读取 `meta["all_devices"]` 精确区分 |
| 浏览器授权页无现成 Cookie 会话 | `/api/v1/oauth/authorize` 无法直接读 Bearer JWT | 极简 HTML 登录页 JS 调 `/api/v1/auth/login` 再换 `POST /api/v1/oauth/session` 种 `perio_oauth_sid`（HttpOnly + SameSite=Lax + CSRF） |
| 授权页暂不支持图形验证码与 SSO | (1) 登录连续失败触发 `428` 验证码时用户无法在授权页内直接完成；(2) SSO-only 无密码账号无法完成桌面登录 | 页面对 `428` 给出清晰提示引导回网页端处理；后续阶段按需补授权页验证码 UI 与 SSO 登录跳转衔接 |
| 宽限窗明文存储 refresh token 风险 | DB 泄露导致宽限窗内令牌暴露 | `grace_response_enc` 强制加密存储，20s 过期即清空 |
| 患者编辑锁与桌面同步 push 冲突 | Web 持锁时桌面数据卡死在 outbox | 桌面 push **不调用 `assert_lock_holder`**，直接走 `version` 乐观锁 + 冲突仲裁；Web 下次自动保存时因 `expected_version` 不匹配弹出冲突处理 |
| 首次合并双端同 `record_no` 不同 UUID | 触发 `uq_patients_owner_record_no` 唯一冲突 | push 返回 `rejected` (`RECORD_NO_TAKEN`)，不自动强行合并两个不同患者 UUID |
| `charts.data` JSONB 整列体积偏大 | 单次编辑推拉字节数高 | Phase 3/8 实测字节数；若超标再评估 RFC 7396 子键级 Merge Patch |
| 桌面端现状尚未盘点 | `desktop/` SQLite 主键/`dirty`/密码入口/Linux keyring 未知 | Phase 4 开工前须另行完成桌面端只读盘点 |

### 9.2 Phase 1–3 实施文件清单预估（仅 `apps/api`）

#### Phase 1：服务端迁移与 Changelog 基础设施
- 新增：`apps/api/alembic/versions/0009_desktop_sync_schema.py`（建 7 张新表、`charts.conflict_of_id`、`server_seq` 转 `BIGINT`、回填 `sync_owner_counters`）
- 新增：`apps/api/app/sync_changelog.py`（`append_changelog`、`sync_owner_counters` 行锁分配、字段提取工具）
- 新增：`apps/api/tests/test_sync_changelog.py`（并发无空洞、Web 自动保存/删除/批量导入删除触发、审计解耦）
- 修改：`apps/api/app/config.py`（增加 `SYNC_*` 配置项）
- 修改：`apps/api/app/models.py`（新增 7 个 ORM 模型、`Chart.conflict_of_id`、`SyncColumns.server_seq` 改 `BigInteger`）
- 修改：`apps/api/app/settings_store.py` & `apps/api/app/schemas.py` & `apps/api/app/routers/config.py`（`sync_changelog_retention_days` 读写）
- 修改：`apps/api/app/routers/common.py`、`apps/api/app/routers/patients.py`、`apps/api/app/routers/charts.py`（全部业务写入口接入 `append_changelog`，修正 `update_patient` 无变化 bump 与 `touch(patient, bump_version=False)` 噪音）
- 修改：`apps/api/tests/test_api.py`（更新 `test_sync_fields_advance` 断言）

#### Phase 2：服务端 OAuth/PKCE、Token 与设备 API
- 新增：`apps/api/app/sync_auth.py`（派生 HMAC 密钥、`sync_access` JWT 签发/验签、`get_sync_context`、`require_sync_write`、`revoke_all_user_sync_devices`、`perio_oauth_sid` Cookie + CSRF、Fernet 宽限窗加解密）
- 新增：`apps/api/app/oauth_service.py`（`redirect_uri` 正则校验、PKCE S256、一次性授权码签发与原子消费、refresh 轮换+重用检测+20s 宽限窗、设备注册与吊销）
- 新增：`apps/api/app/routers/oauth.py`（`POST /api/v1/oauth/session`、`GET /api/v1/oauth/authorize`、`POST /api/v1/oauth/authorize/confirm`、`POST /api/v1/oauth/token`、`POST /api/v1/oauth/revoke`、极简 CSP HTML 登录/确认模板）
- 新增：`apps/api/app/routers/sync_devices.py`（`GET /api/v1/sync/devices`、`DELETE /api/v1/sync/devices/{device_id}`、`POST /api/v1/sync/devices/revoke-all`）
- 新增：`apps/api/tests/test_sync_oauth.py`（PKCE 正负向、重放、非回环 URI 拒绝、宽限窗重试不误踢、重用整族吊销、设备移除 401、改密/禁用/退出全部设备吊销、普通退出不影响、令牌双向隔离）
- 修改：`apps/api/app/account_kit_host.py`（挂接 `on_password_changed`、`on_deleted`、`on_audit`）
- 修改：`apps/api/app/routers/config.py`（`admin_reset_password` 显式调用吊销）
- 修改：`apps/api/app/main.py`（挂载新路由）

#### Phase 3：服务端预检、快照、增量推拉、冲突与压缩维护
- 新增：`apps/api/app/sync_service.py`（预检、keyset 快照、增量拉取/批内聚合/自产回执减重、push 幂等与逐条 savepoint、时钟漂移修正与冲突仲裁、`charts` UUIDv5 副本、`patients` 字段合并、`user_settings` LWW、审计 `channel='desktop_sync'`）
- 新增：`apps/api/app/sync_maintenance.py`（向前合并压缩、按配置天数裁剪、`min_available_seq` 推进、幂等键与过期授权码/refresh 清理、advisory lock）
- 新增：`apps/api/app/routers/sync.py`（`GET /api/v1/sync/preflight`、`GET /api/v1/sync/snapshot`、`GET /api/v1/sync/pull`、`POST /api/v1/sync/push`、`POST /api/v1/admin/sync/maintenance`）
- 新增：`apps/api/tests/test_sync_protocol.py` & `apps/api/tests/test_sync_maintenance.py`（幂等、批量部分失败、410、双向冲突、编辑 vs 删除、时钟 ±2h 漂移、越权/Mass-Assignment、压缩与保留期不变量）
- 修改：`apps/api/app/main.py`（挂载 `sync.router`；本期不新增 lifespan 机会性清理）
- （可选未做）`apps/api/app/cli.py`（`sync-maintain` 子命令本期不做）

---

## 10. 桌面端实施状态（Phase 4–7）

> 本节记录桌面端（`apps/desktop` + `apps/web`）已落地的同步实现口径，均以仓库实际代码为准。

### 10.1 本地数据库结构（SQLite migration v8）

- 业务表扩展（`patients`、`charts`）：新增 `dirty_fields`（TEXT）、`local_rev`（INTEGER，默认 0）、`base_version`（INTEGER）；`charts` 额外新增 `conflict_of_id`（TEXT），并在 `sqlite.mjs:chartSummary` 中对外暴露（`null` 或原检查表 UUID）。
- 新增表：
  - `sync_bindings`：按 `local_user_id` 单独绑定，含 `server_origin`、`server_user_id`、`server_account_label`、`device_id`、`last_seq`、`state`（`unbound` / `preflight_pending` / `initializing` / `active` / `auth_expired` / `wiping`）、`binding_epoch`、`last_sync_at`、`last_error`；`UNIQUE(server_origin, server_user_id) WHERE server_user_id IS NOT NULL` 防止同一服务器账号绑定本机多个本地用户。
  - `sync_secrets`：仅存储经 OS `safeStorage` 加密后的令牌密文 `BLOB`（不可用时拒绝绑定/写入，绝不降级为明文）。
  - `sync_outbox`：变更发件队列，含 `mutation_id`（UNIQUE）、`binding_epoch`、`entity_type`、`entity_id`、`op`、`base_version`、`patch_json`、`local_rev`、`status`（`pending` / `in_flight` / `failed_retryable` / `blocked_auth` / `failed_permanent`）、`attempt_count`、`next_retry_at`、错误码与说明。
  - `sync_conflicts`：冲突提示记录，含 `entity_type`、`entity_id`、`copy_entity_id`、`patient_id`、`winner`、`resolution`、`message`、`created_at`、`read_at`；对 `(owner_id, copy_entity_id)` 建部分唯一索引防止重复写入。
  - `local_user_settings`：按 `(owner_id, key)` 隔离的用户偏好同步表（含 `value_json`、`version`、`base_version`、`server_seq`、`dirty`、`dirty_fields`、`local_rev`、`deleted_at`）。目前 IPC 仅放行白名单键 `display_preferences`。

### 10.2 OAuth 2.1 + PKCE 系统浏览器回环

- 实现文件：`apps/desktop/sync/auth.mjs`。
- 公共客户端 ID：`perio-chart-desktop`；scope：`sync:read sync:write`；仅支持 `S256` PKCE 与 `http://127.0.0.1:<port>/callback` 随机端口回环监听。
- 本地密码前置门槛：主进程在 `startLogin` 时校验本地用户是否已设置密码，未设置直接抛 `LOCAL_PASSWORD_REQUIRED`；渲染层同时做前置拦截与错误码映射，统一弹窗引导去设置密码。
- 登录超时默认 5 分钟；支持主动取消（`perio:syncCancelLogin`）；回环响应强制 `Cache-Control: no-store`、`CSP`、`X-Frame-Options: DENY` 等安全响应头。
- `refresh_token` 刷新采用 single-flight 串行化并携带 `refresh_request_id`，兼容服务端宽限窗重试；授权失效时进入 `auth_expired` 并保留本地数据与 outbox 队列。
- `startLogin({ intent: 'rebind' })` 返回不同服务器账号时不直接覆盖原绑定，而是暂存 `pendingRebind` 并返回 `needs_rebind`，交由换绑强确认流程处理。

### 10.3 同步引擎口径（`apps/desktop/sync/engine.mjs`）

- 写入防抖与节流：本地写防抖 `DEBOUNCE_MS = 2000ms`、最长等待 `MAX_WAIT_MS = 10000ms`；手动同步节流 `500ms`；窗口聚焦拉取节流 `3000ms`。
- 定时拉取：周期 `PULL_INTERVAL_MS = 30000ms`，并结合窗口 `focus` 与系统 `powerMonitor.resume` 触发补偿拉取（Electron 主进程不依赖跨平台 `online` 事件）。
- 退避策略：`BACKOFF_STEPS_MS = [5000, 15000, 60000, 300000]`（±20% 抖动），若服务端返回更大的 `Retry-After` 则取最大值。
- 批量大小：push 单批最多 50 条 / 512 KB；pull 与 snapshot 单页 200 条；preflight 500 条。
- 首次绑定预检（`preflight_pending`）：双端均有数据时暂停自动推送并计算本地/服务端计数、仅本地/仅服务端/同 ID 与同病历号疑似重复患者摘要；支持三选一：
  - `merge`（推荐）：合并双端数据后冻结脏集合并推拉；
  - `serverOnly`：先经 `preparePreflightReset` 签发短期确认令牌并做强二次确认（勾选知晓 + 输入确认词 `清空并换绑`），再清空本地业务与同步表并拉取服务器快照；
  - `cancel`：解除绑定并保留本地数据不动。
- 换绑（`prepareRebind` / `confirmRebind`）：同样签发短期确认令牌，展示原/新账号与本地盘点（患者/检查表/未同步变更/未读冲突），须勾选知晓并输入 `清空并换绑` 才可执行清空与新 epoch 绑定；取消时调用 `syncDiscardRebind` 保留原绑定。
- `status()` 返回运行态、计数、`preflight`、`pendingRebind`、`hasLocalPassword`、`loginInProgress` 以及 `failedPermanentItems`（供 UI 展示异常列表与逐条重试/丢弃）。

### 10.4 桌面 UI、IPC 与开发者选项（Phase 7）

- IPC 白名单与安全校验：全部 `perio:sync*` 通道均要求已登录且校验来源帧为本地 `file:` 页面；新增 `perio:syncGetSetting` / `perio:syncSetSetting`（仅允许 `display_preferences` 白名单键，写入后调用 `notifyLocalWrite()`）。
- 开发者选项默认服务器地址：`https://periochart.gingiva.top:18443`（仅桌面端设置页「开发者选项」展示；已绑定服务器且地址不一致时由主进程返回 `SYNC_SERVER_URL_LOCKED` 提示先解绑；公网须 HTTPS，内网/回环/ `.local` 允许 HTTP）。
- 非阻塞交互：
  - 桌面端在 `AuthGate` 层挂载 `DesktopAuthShell`（持续订阅 `onSyncStatus` / `onSyncDataChanged`，切换首页与患者页不丢失状态或弹窗）。
  - 顶栏用户菜单旁展示 `SyncStatusBar`（仅本地/已同步相对时间/同步中/待推/离线/需重新登录/待确认合并/异常角标/未读冲突角标）；点击打开同步抽屉（绑定信息、立即同步、换绑、退出保留本地、冲突列表与跳转、异常重试/丢弃）。
  - 远端数据更新时刷新患者列表；若当前正在编辑检查表且存在未保存改动，不覆盖本地编辑状态，仅更新侧栏检查表列表并给出非阻塞提示横幅；冲突副本在检查表列表与工具栏展示「冲突副本」标签及 `[冲突副本 YYYY-MM-DD HH:mm]` 文案。
  - 显示偏好（`display_preferences`）在登录后与远端拉取后单向应用（不回写，避免闪烁与循环写入），用户手动切换开关时写入 `localStorage` 与主进程同步设置。
  - Web 端（`isDesktopApp === false`）零渲染、零调用任何桌面同步入口与通道。

### 10.5 已知限制与未验项

- **授权页验证码与 SSO-only 账号**：当前服务端极简 HTML 授权页暂不支持图形验证码 UI（连续登录失败触发 `428` 时需回网页端处理）及无本地密码的 SSO-only 账号直接登录。
- **真机环境未验证**：当前验证仅覆盖 Linux 无头环境下的 node 单测、vitest、typecheck、lint 与 web build；Windows 真机安装运行、系统浏览器 OAuth 完整往返回环、系统 `safeStorage` 真实加解密行为仍需在目标真机上实测确认。
