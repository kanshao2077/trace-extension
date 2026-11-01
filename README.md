# 小红书口播提取器：Milestone 1 技术验证

状态：M1 单段真实闭环已通过；可以进入最小扩展实现。当前仍不是可安装扩展，尚未开始产品 UI。

## 已完成（2026-11-01）

- 检查 Yinmu/video-transcript-clipper，固定版本 `4bd1693103f05d7b22e93cb7ba98bf43b4fe7e4a`，保留原 MIT 许可证。
- 3 项离线缺陷复现断言通过：旧视频资源可压过当前视频、图文页可误取旧视频、Markdown 包含临时 CDN 地址。
- 用户已在 Tabbit 完成小红书登录；一个 `type: normal` 的图文笔记被正确排除。
- 真实样本 `6ad4363d000000002603115c`：当前 URL 与 `noteDetailMap` 键一致，`type: video`，18.934 秒中文口播，MP4/AAC，3,081,193 字节。
- 不带凭据的 HTTPS HEAD 预检返回 200、`video/mp4`、`content-length: 3081193`；DashScope 服务端也成功拉取该直链，无需上传备用路线。
- 经用户明确授权，仅提交 1 次真实 ASR，查询 1 次后成功；从提交到结果保存耗时 3,592 ms，得到 3 句、82 字逐字稿。
- 任务 ID、真实句子时间戳和 Markdown 已持久化；完成后任务中的媒体地址已移除。结果保存在 Git 忽略的 `local/real-poc-result.md`。
- 17 项核心测试通过，覆盖真实结构 fixture、连续点击、Worker 重启、提交结果未知、已有任务恢复、跨笔记隔离、缓存和免费 Key 检查。

## 真实识别质量与费用

样本整体可读，标题、作者、来源链接和时间戳均写入 Markdown。观察到英文缩写识别问题：“PDF”成为“p df”；本轮不追加收费样本。实际扣费与免费额度抵扣未查询，按 0.00008 元/秒估算本次约 0.0015 元，最终以账单为准。

## 核心防护现状

`src/xhs.js` 按当前 URL 的笔记 ID 只读取对应 `noteDetailMap[noteId]`，从该笔记的 `mediaV2`/`media.stream` 提取媒体，不扫描其他笔记。活动视频无法绑定、候选多义或图文页时安全失败。真实结构已取样并转为 fixture；浏览器内加载本地模块的两次尝试均因执行器 60 秒超时而终止，未宣称模块已在页面内执行成功。

`src/tasks.js` 在收费 POST 前持久化 `preparing` 和 `submission_unknown`，提交结果不明时不自动重试；已有 task_id 只查询。查询失败保留任务 ID，成功后保存句子和 Markdown，不保存原始音视频。真实 PoC 使用本地 JSON 持久化；Chrome Storage 适配已提供，但尚未接入真实扩展 Service Worker。

`src/dashscope.js` 将提交、查询和结果下载拆成独立动作，不含自动重试或 Popup 轮询。真实测试使用当前控制台提供的业务空间专属 `/api/v1` 地址。Key 检查仅确认本地已配置，不提交示例音频。

`src/transcript.js` 从 `transcripts[].sentences[]` 读取真实 `begin_time`，无语音时明确失败；Markdown 不输出临时 CDN 地址，未知时长不虚构。

## 本地配置与复现

`local/dashscope.json` 已保存专用 Key 和 baseUrl，权限为 600，且被 Git 忽略。`node scripts/check-local-config.cjs` 只做本地存在性检查，不联网。

`node scripts/run-real-poc.cjs` 使用 `local/media-sample.json` 和 `local/poc-tasks.json` 执行或恢复 PoC。已完成任务再次运行只读取缓存，不重新提交；不要删除任务记录后盲目重跑收费请求。

## 上传备用路线

本次 DashScope 直链拉取成功，无需上传。其他媒体若失败，再核验官方临时文件上传流程与模型支持，不自动上传或切换供应商；当前不引入自建后端。

## 下一步

进入 M2 最小可安装扩展：原生 Service Worker 接管任务与有限轮询，当前笔记页提供一个“复制口播”入口，配置页复用本地 Key 检查，完成剪贴板失败回退。先实现功能，不做视觉精修；新增真实 ASR 样本仍需另行授权。

## 费用与来源

2026-11-01 官方价格页列出北京地域 paraformer-v2 录音识别 0.00008 元/秒，六分钟估算 0.0288 元。最终按账户账单计。

- 上游：https://github.com/Yinmu/video-transcript-clipper
- 价格：https://help.aliyun.com/zh/model-studio/model-pricing
- 限制与流程：https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide
- Paraformer HTTP 协议与结果结构：https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api

## 测试与文件

运行 `node --test tests/core.test.cjs && node tests/upstream-audit.cjs`。17 项核心测试与 3 项上游缺陷复现已通过。Mock 测试不联网、不收费；真实媒体 HEAD 与单段 ASR 是单独授权执行的检查。

`vendor/upstream/` 是审计参考，txt 为函数摘录，不是可执行适配器。原项目作者 Yinmu，许可证见 `LICENSE`。未创建远端、未推送、未发布。
