# 小红书口播提取器：Milestone 1 技术调查

状态：未完成真实媒体 → ASR 闭环；不是可安装扩展，不进入 UI 开发。

## 已完成（2026-11-01）

- 检查 Yinmu/video-transcript-clipper，固定版本 `4bd1693103f05d7b22e93cb7ba98bf43b4fe7e4a`。
- 保存相关媒体提取、Markdown 源码与 Paraformer/上传函数摘录，保留原 MIT 许可证。
- 3 项离线缺陷复现断言通过（Codex Node runtime）：旧视频资源可压过当前视频、图文页可误取旧视频、Markdown 包含临时 CDN 地址。这不是产品通过验收。
- Tabbit 实际打开小红书发现页，出现二维码登录遮罩；点击视频被遮罩拦截。随后只读确认登录弹窗存在、video 元素数量为 0。未绕过登录。
- 未提交 ASR 请求，未上传音视频，本次 ASR 消耗为 0；真实转写耗时与质量未知。

## 关键判断

上游 `lib/extractors.js` 的 `extractXhsVideoUrl` 扫描 performance、整页 HTML、所有 script，再按 URL 特征排序；没有当前笔记 ID 约束。不能直接复用作可靠的视频选择器。

上游 `popup.js:832` 起的 Paraformer 请求协议可以复用，但任务 ID 和轮询生命周期依赖 Popup 内存。需要迁到后台并持久化任务；提交前落盘 preparing，提交结果不明时暂停，绝不自动重试 POST。已有 task_id 仅查询。

上游将 transcripts 文本拼接，未保留句子时间戳；异常结果可能退化为 JSON。最终版本应从 sentences 的真实 begin_time 提取时间戳，无语音明确报错。

上游 options.js 的验证动作提交示例音频，不应作为免费 Key 验证照搬。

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
- 限制与流程：https://www.alibabacloud.com/help/en/model-studio/non-realtime-speech-recognition-user-guide

## 测试与文件

有 Node.js 时运行 `node tests/upstream-audit.cjs`。测试仅使用固定 Mock，不联网、不收费。当前 shell 未配置 node，本轮用 Codex 内置 Node runtime 执行。

`vendor/upstream/` 是审计参考，txt 为函数摘录，不是可执行适配器。原项目作者 Yinmu，许可证见 `LICENSE`。未创建远端、未推送、未发布。
