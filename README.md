# QUANT GENESIS · AI 量化策略进化引擎

面向 A 股的 AI 量化策略「大逃杀」演示系统：先筛选活跃股票池，再在有效期内用 AI 生成多组量化策略（一次 10 个），基于真实前复权 K 线做回测，逐根回放 K 线与防守/淘汰过程，直观看看哪个策略靠谱。

> **数据声明**：行情为腾讯前复权日线 + 腾讯实时报价，股票池来自新浪指数/行业成分；回测由本地撮合引擎按真实 K 线逐根计算（次日开盘成交、T+1、整手、涨跌停、滑点、佣金、印花税、过户费），不使用随机数冒充收益。所有回测均为历史统计，不构成任何投资建议。

## 功能概览

- **活跃股池筛选**：内置沪深300 / 中证500 / 上证50 / 创业板 / 科创板 / 沪深A股 / AI / 半导体 / 新能源 / 银行金融 / 医药等股票池与本地自选股，按活跃度筛选出有效标的。
- **AI 策略进化**：顶部栏点 **API** 填入你自己的 DeepSeek Key 后，一次生成 10 个策略 JSON 并校验执行；不填或调用失败时自动回退本地规则进化（`LOCAL EVOLUTION`）。
- **真实 K 线回测**：真实 A 股撮合规则、次日成交、T+1、涨跌停与费用模型，K 线随回放逐根推进。
- **策略大逃杀**：Three.js 三维场景展示 10 个策略的实时收益、淘汰与晋级，支持全屏、暂停、速度调节与自动研究。
- **个股 AI 分析**：输入代码后用真实行情计算指标；配置 DeepSeek Key 后叠加 AI 解读，未配置或失败时回退 `LOCAL RULES`。
- **专业量化弹窗**：QQ 群二维码、自制量化软件截图、B 站教学视频入口，以及开源与合规声明。

## 技术栈

- 后端：Python 3.11+、FastAPI、uvicorn、pydantic、requests、numpy、sqlite3
- 前端：原生 HTML / CSS / ESM JavaScript（无打包器），Three.js（`frontend/survival/vendor/`）
- AI：DeepSeek（用户自备 Key，保存在浏览器 `localStorage`）

## 快速开始

```bash
pip install -r requirements.txt
python run.py          # 默认 http://127.0.0.1:8899
python run.py 8905     # 也可指定端口
```

打开浏览器访问 `http://127.0.0.1:8899/`。

首次运行会在 `data/` 下生成 SQLite 缓存数据库（行情与回测记录，可能较大），已通过 `.gitignore` 排除，不会提交到仓库。

### 接入你自己的 DeepSeek Key（推荐）

本项目**不内置任何 API Key**，开源代码中也没有硬编码密钥：

1. 在页面顶栏点击 **API**，粘贴你在 [DeepSeek 平台](https://platform.deepseek.com/api_keys) 申请的 Key，选择 `V3 · 通用` 或 `R1 · 推理` 并保存。
2. Key 仅保存在浏览器 `localStorage`（键名 `quant-genesis.deepseek.key`），随请求头 `X-DeepSeek-Key` 发给本地后端转发到 DeepSeek，不写入代码、日志或数据库。
3. 未配置、Key 无效或网络失败时，系统自动回退本地规则引擎，并在界面上明确标记 `LOCAL RULES` / `LOCAL EVOLUTION`。

也可用环境变量（仅本地部署时可选）：

```bash
DEEPSEEK_API_KEY=你的密钥
```

> `https://wubangxiong.github.io/quant-genesis/` 上的 GitHub Pages 仅为静态介绍页，完整量化终端需按上方步骤在本地运行。

## 命令与快捷键

| 操作 | 说明 |
| --- | --- |
| `python run.py [port]` | 启动本地服务（默认 8899） |
| 空格 | 暂停 / 继续回放 |
| F | 全屏 |
| Esc | 关闭弹窗 |
| 双击中央区域 | 进入全屏大逃杀 |
| 视图下拉 | 标准 / 隐藏浮层 / K线放大 / 极简 |

## 目录结构

```
run.py                 启动入口（uvicorn）
backend/
├─ app.py              FastAPI 路由与静态资源
├─ engine.py           研究轮次 / 自动研究 / 实时推送
├─ ai.py               DeepSeek 策略生成与状态检测
├─ stock_analysis.py   个股分析（真实指标 + AI 解读）
├─ datasource.py       腾讯行情、新浪股票池
├─ universes.py        指数 / 行业 / 自选股票池
├─ backtest.py         真实 A 股撮合回测引擎
├─ strategies.py       策略结构、指标与执行
├─ evolution.py        本地规则进化（无 Key 时回退）
├─ indicators.py       技术指标计算
├─ scoring.py          评分与排名
├─ db.py               SQLite 缓存
└─ ws.py               WebSocket 广播
frontend/
├─ index.html          量化终端主界面
├─ css/terminal.css    终端样式
├─ js/                 状态、K线、排行榜、AI Key 管理等
└─ survival/           Three.js 策略大逃杀场景
docs/                  GitHub Pages 静态介绍页
data/                  本地缓存数据库（不提交）
```

## 免责声明

本项目仅用于技术演示、量化研究与可视化学习，不构成任何投资建议或荐股。历史回测不代表未来收益，市场有风险，投资需谨慎。
