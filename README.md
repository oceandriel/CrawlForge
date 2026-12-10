# CrawlForge

[![build-and-push](https://github.com/oceandriel/CrawlForge/actions/workflows/docker.yml/badge.svg)](https://github.com/oceandriel/CrawlForge/actions/workflows/docker.yml)

> 用一句话描述你想采集什么，AI 自动生成并执行 Python 爬虫，返回整理好的结构化数据。

CrawlForge 是一个轻量、可配置的 AI 自动化爬虫平台。前端为杂志风格的单页应用（TypeScript，零第三方库），后端为纯 Python 标准库 HTTP 服务 + SQLite，单个容器即可部署。

- 仓库：<https://github.com/oceandriel/CrawlForge>
- 镜像：`ghcr.io/oceandriel/crawlforge`

## 功能

- **自然语言需求**：在 Web UI 中描述目标客户、市场、关键词与字段，无需写代码。
- **AI 生成脚本**：调用你配置的大语言模型，先分析采集路径，再生成完整 Python 脚本。
- **自动执行**：生成后自动运行子进程，实时回传日志，逐条写入结构化结果。
- **模型自由配置**：支持任意兼容 OpenAI Chat Completions 协议的服务，可配置多个并设默认。
- **工作流管理**：任务索引、执行流水线、暂停/继续、运行档案、实时日志、结果表格与 CSV 导出。
- **脚本安全校验**：仅允许 Python 标准库，禁止 `subprocess`、`ctypes`、`os.system`、`eval` 等；必须输出 `CRAWL_RESULT` 格式的结果行。
- **容器化交付**：多阶段 Docker 构建，GitHub Actions 自动推送镜像到 GHCR，Compose 一键启动。

## 快速开始

### 获取代码

```bash
git clone https://github.com/oceandriel/CrawlForge.git
cd CrawlForge
```

### 方式一：从 GHCR 拉取（推荐）

`docker-compose.yml` 默认镜像为 `ghcr.io/oceandriel/crawlforge:latest`，直接启动即可：

```bash
docker compose pull
docker compose up -d
```

如需使用其他账号或标签，通过环境变量覆盖：

```bash
CRAWLFORGE_IMAGE=ghcr.io/<owner>/crawlforge:<tag> docker compose up -d
```

如果镜像是私有包，先登录：

```bash
echo $GITHUB_TOKEN | docker login ghcr.io -u oceandriel --password-stdin
```

### 方式二：本地构建

```bash
docker compose up -d --build
```

### 方式三：本地开发

```bash
# 编译前端（需要 Node.js）
npm install
npm run build

# 启动后端（仅需 Python 3.10+，无第三方依赖）
python app.py
```

默认访问 <http://localhost:8080>。可用环境变量 `CRAWLFORGE_PORT` 修改端口，例如 PowerShell：

```powershell
$env:CRAWLFORGE_PORT=8098; python app.py
```

## 使用流程

1. 打开 **模型 API** 页面，填写配置名称、API 地址（填到 `/v1`，如 `https://api.deepseek.com/v1`）、API Key、模型名称，保存并「测试连通」。
2. 回到 **工作台**，在输入框描述采集需求，补充目标市场、关键词、需要字段与条数上限。
3. 点击「生成脚本并执行」，系统会依次完成需求解析、脚本生成、采集执行与结果整理。
4. 在任务详情查看采集思路、生成的脚本、实时日志与结果表格，可暂停任务或导出 CSV。

也可以先「生成脚本」查看/修改脚本，再手动「开始执行」。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CRAWLFORGE_HOST` | `0.0.0.0` | 监听地址 |
| `CRAWLFORGE_PORT` | `8080` | 监听端口 |
| `CRAWLFORGE_DATA` | `./data` | SQLite、脚本、日志与结果所在目录 |
| `CRAWLFORGE_RUN_TIMEOUT` | `600` | 单次执行最长秒数，超时强制结束 |
| `CRAWLFORGE_MAX_ITEMS` | `50` | 未指定时的默认采集上限 |

## 目录结构

```text
.
├── app.py               # HTTP 服务、路由与静态资源
├── core/
│   ├── store.py         # SQLite 持久化（配置、任务、运行）
│   ├── ai.py            # 模型调用、提示词、脚本校验
│   └── runner.py        # 任务队列、子进程执行、日志与结果收集
├── web/
│   ├── index.html
│   ├── styles.css       # 杂志风格样式
│   ├── src/             # TypeScript 源码
│   └── assets/          # tsc 编译产物（构建生成）
├── Dockerfile
├── docker-compose.yml
└── .github/workflows/docker.yml
```

## API 概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 引擎状态与版本 |
| `GET/POST` | `/api/configs` | 模型配置列表 / 新增 |
| `PUT/DELETE` | `/api/configs/{id}` | 修改 / 删除配置 |
| `POST` | `/api/configs/{id}/test` | 测试模型连通性 |
| `GET/POST` | `/api/tasks` | 任务列表 / 新建任务 |
| `PATCH/DELETE` | `/api/tasks/{id}` | 修改（含脚本）/ 删除任务 |
| `POST` | `/api/tasks/{id}/generate` | 生成脚本 |
| `POST` | `/api/tasks/{id}/run` | 启动执行 |
| `GET` | `/api/runs/{id}` | 运行详情 |
| `POST` | `/api/runs/{id}/pause` | 暂停运行 |
| `GET` | `/api/runs/{id}/logs` | 增量日志（`offset`） |
| `GET` | `/api/runs/{id}/results` | 分页结果 |
| `GET` | `/api/runs/{id}/export` | 导出 CSV |

## CI / CD

`.github/workflows/docker.yml` 在以下场景自动构建并推送镜像到 GHCR：

- 推送到 `main` 分支 → `latest` 与分支标签
- 推送 `v*` 标签 → 语义化版本标签
- 手动触发 `workflow_dispatch`

镜像地址为 `ghcr.io/oceandriel/crawlforge`，构建缓存使用 GitHub Actions Cache。首次推送后，需要在仓库的 **Packages** 设置中把镜像可见性改为 public，才能被匿名拉取。

## 数据与安全

- API Key、任务、日志与采集结果全部保存在本地 SQLite 与 `data/` 目录，不会上传。
- `data/` 已加入 `.gitignore`，避免密钥随代码提交。
- AI 生成的脚本会经过 AST 校验，仅允许标准库，并禁止危险模块与调用。
- 执行器为单并发队列，支持超时终止；采集条数超过任务上限的记录会被忽略。
- **暂停**的语义是终止当前子进程并保留已采集结果，点「继续执行」会用同一脚本重新开始一次采集。
- 本工具适合在可信的本地或内网环境运行；对外暴露时请自行添加鉴权与 TLS 反向代理。
