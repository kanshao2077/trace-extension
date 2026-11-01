# 小红书口播提取器：Milestone 1 技术验证

状态：真实媒体获取与免费预检已通过；真实 ASR 闭环未完成，不是可安装扩展，不进入 UI 开发。

## 已完成（2026-11-01）

- 检查 Yinmu/video-transcript-clipper，固定版本 `4bd1693103f05d7b22e93cb7ba98bf43b4fe7e4a`，保留原 MIT 许可证。
- 3 项离线缺陷复现断言通过：旧视频资源可压过当前视频、图文页可误取旧视频、Markdown 包含临时 CDN 地址。
- 用户已在 Tabbit 完成小红书登录；只读确认登录框消失。一个 `type: normal` 的 AI 图文笔记被正确排除。
- 真实样本 `6ad4363d000000002603115c`：当前 URL 与 `noteDetailMap` 键一致，`type: video`，19 秒中文口播，MP4/AAC，结构化大小 3,081,193 字节。
- 对当前样本的 HTTPS 直链执行不带凭据的 HEAD 预检：HTTP 200、`video/mp4`、`content-length: 3081193`，未下载视频。
- 新增当前笔记 `mediaV2` 解析、提交前检查、DashScope 请求拆分、持久化任务状态、20 条成功缓存和 Markdown 时间戳核心模块。
- 17 项核心测试通过，覆盖真实结构 fixture、连续点击、Worker 重启、提交结果未知、已有任务恢复、跨笔记隔离、缓存和免费 Key 检查。
- 未提交 ASR 请求，未上传音视频，累计 ASR 消耗为 0；真实转写耗时与质量未知。

## 核心防护现状

`src/xhs.js` 按当前 URL 的笔记 ID 只读取对应 `noteDetailMap[noteId]`，从该笔记的 `mediaV2`/`media.stream` 提取媒体，不扫描其他笔记。活动视频无法绑定、候选多义或图文页时安全失败。真实结构已取样并转为 fixture；浏览器内加载本地模块的两次尝试均因执行器 60 秒超时而终止，未宣称模块已在页面内执行成功。

`src/tasks.js` 在收费 POST 前持久化 `preparing` 和 `submission_unknown`，提交结果不明时不自动重试；已有 task_id 只查询。查询失败保留任务 ID，成功后保存句子和 Markdown，不保存原始音视频。Chrome Storage 适配已提供，但尚未接入真实扩展 Service Worker。

`src/dashscope.js` 将提交、查询和结果下载拆成独立动作，不含自动重试或 Popup 轮询。Key 检查仅确认本地已配置，`remotelyVerified` 固定为 false，不提交示例音频。

`src/transcript.js` 从 `transcripts[].sentences[]` 读取真实 `begin_time`，无语音时明确失败；Markdown 不输出临时 CDN 地址，未知时长不虚构。

## 本地 Key 配置

将北京地域 DashScope API Key 填入 `local/dashscope.json` 的 `apiKey` 字段。该文件被 Git 忽略，不要发送到聊天或提交仓库。运行 `node scripts/check-local-config.cjs` 只做本地存在性检查，不联网、不验证远端有效性。

## 上传备用路线

若 DashScope 服务端无法拉取直链，再核验官方临时文件上传流程与模型支持，不自动上传或切换供应商。上游 `/api/v1/files` 摘录未验证适用于当前 Paraformer；当前不引入自建后端。

## 下一步所需条件

1. 用户完成本地 DashScope Key 配置。
2. 用户明确授权首次真实收费测试。当前拟只用上述 19 秒样本，按 0.00008 元/秒估算约 0.0015 元，不预设免费额度。

授权后运行一次提交、任务 ID 保存、查询、结果下载与逐字稿保存闭环。浏览器 HEAD 成功不证明 DashScope 服务端可访问。真实闭环完成前继续暂停 UI。

## 费用与来源

2026-11-01 官方价格页列出北京地域 paraformer-v2 录音识别 0.00008 元/秒，六分钟估算 0.0288 元。最终按账户账单计。

- 上游：https://github.com/Yinmu/video-transcript-clipper
- 价格：https://help.aliyun.com/zh/model-studio/model-pricing
- 限制与流程：https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide
- Paraformer HTTP 协议与结果结构：https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api

## 测试与文件

运行 `node --test tests/core.test.cjs && node tests/upstream-audit.cjs`。17 项核心测试与 3 项上游缺陷复现已通过。Mock 测试不联网、不收费；真实媒体 HEAD 预检是单独执行的免费网络检查。

`vendor/upstream/` 是审计参考，txt 为函数摘录，不是可执行适配器。原项目作者 Yinmu，许可证见 `LICENSE`。未创建远端、未推送、未发布。
