# 小红书口播提取器：Milestone 1 技术验证

状态：未完成真实媒体 → ASR 闭环；不是可安装扩展，不进入 UI 开发。

## 已完成（2026-11-01）

- 检查 Yinmu/video-transcript-clipper，固定版本 `4bd1693103f05d7b22e93cb7ba98bf43b4fe7e4a`。
- 保存相关媒体提取、Markdown 源码与 Paraformer/上传函数摘录，保留原 MIT 许可证。
- 3 项离线缺陷复现断言通过：旧视频资源可压过当前视频、图文页可误取旧视频、Markdown 包含临时 CDN 地址。这不是产品通过验收。
- Tabbit 实际打开小红书发现页，出现二维码登录遮罩；点击视频被遮罩拦截。随后只读确认登录弹窗存在、video 元素数量为 0。未绕过登录。
- 新增当前笔记媒体选择、提交前检查、DashScope 请求拆分、持久化任务状态、20 条成功缓存和 Markdown 时间戳核心模块。
- 16 项核心 Mock 测试通过，覆盖连续点击、Worker 重启、提交结果未知、已有任务恢复、跨笔记隔离、缓存和免费 Key 检查。
- 未提交 ASR 请求，未上传音视频，累计 ASR 消耗为 0；真实转写耗时与质量未知。

## 核心防护现状

`src/xhs.js` 只从显式绑定当前笔记 ID 的候选中选择媒体；活动视频无法绑定、候选多义或图文页无当前媒体时安全失败。真实小红书的 DOM/结构化数据适配仍未验证，不能将此模块描述为真实页面提取成功。

`src/tasks.js` 在收费 POST 前持久化 `preparing` 和 `submission_unknown`，提交结果不明时不自动重试；已有 task_id 只查询。查询失败保留任务 ID，成功后保存句子和 Markdown，不保存原始音视频。Chrome Storage 适配已提供，但尚未接入真实扩展 Service Worker。

`src/dashscope.js` 将提交、查询和结果下载拆成独立动作，不含自动重试或 Popup 轮询。Key 检查仅确认本地已配置，`remotelyVerified` 固定为 false，不提交示例音频。

`src/transcript.js` 从 `transcripts[].sentences[]` 读取真实 `begin_time`，无语音时明确失败；Markdown 不输出临时 CDN 地址，未知时长不虚构。

## 上传备用路线

上游 `upload-reference.txt` 使用 `/api/v1/files`，multipart 的 purpose 为 file-extract，然后取 URL；这是源码现状，不代表该路径已验证适用于当前 Paraformer。若直链在服务端不可达，先核验官方临时文件上传流程与模型支持，再测试，不自动上传或切换供应商。官方指南也提供 OSS 托管路线，但当前不引入自建后端。

## 下一步所需条件

1. 在保留的小红书浏览器页面完成登录，或提供一个可公开访问的真实视频详情页。
2. 通过后续本地配置提供北京地域 DashScope Key，不在聊天或仓库保存密钥。当前尚未实现配置页，也未搜索已有私人凭据。
3. 首次付费测试明确授权；默认上限三段、合计六分钟。

先验证匹配当前笔记的数据结构和媒体的 Content-Type、文件大小、实际时长；然后确认收费测试样本，运行一次提交/查询/结果保存闭环。直链普通 HTTP 可访问并不证明 ASR 服务端可访问。完成之前暂停 UI。

## 费用与来源

2026-11-01 官方价格页列出北京地域 paraformer-v2 录音识别 0.00008 元/秒，六分钟估算 0.0288 元。账户免费额度是否适用未验证，不据此假设免费。最终按账户账单计。

- 上游：https://github.com/Yinmu/video-transcript-clipper
- 价格：https://help.aliyun.com/zh/model-studio/model-pricing
- 限制与流程：https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide
- Paraformer HTTP 协议与结果结构：https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api

## 测试与文件

运行 `node --test tests/core.test.cjs && node tests/upstream-audit.cjs`。测试仅使用固定 Mock 和本地函数，不联网、不收费；16 项核心测试与 3 项上游缺陷复现已通过。

`vendor/upstream/` 是审计参考，txt 为函数摘录，不是可执行适配器。原项目作者 Yinmu，许可证见 `LICENSE`。未创建远端、未推送、未发布。
