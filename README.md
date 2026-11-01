# 小红书口播提取器

状态：M1 单段真实 ASR 闭环已通过；M2 可加载扩展已完成，并已在 Tabbit Browser 验证加载与页面入口。真实 Chrome、新版统计弹层和完整识别恢复仍待验收，当前不宣称可日用。

## 安装扩展

1. 在 Chrome 打开 `chrome://extensions`，开启“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择本项目中的 `extension/` 目录。
3. 打开扩展的“选项”页，填写 DashScope API Key。Key 只写入当前浏览器的扩展存储，不会提交到 Git。
4. 服务地址已预填当前北京业务空间的 `/api/v1` 地址。保存与检查只做本地校验，不联网、不提交示例音频。
5. 打开已登录的小红书视频详情页，点击操作区的“复制口播”。识别完成后会尝试自动复制，也可再次点击手动复制。

注意：扩展的 Chrome Storage 与 PoC 的本地 JSON 缓存不共享。已验证样本在扩展中首次点击仍会重新提交并产生费用；本轮 M2 测试没有调用真实 ASR。

## M2 已实现

- 原生 Service Worker 接管提交、查询、持久化和恢复，不依赖 Popup 存活。
- 所有消息与轮询复用同一个任务队列；并发点击同一笔记最多提交一次收费 POST。
- 未配置 Key 时在任务记录和网络请求前停止，并允许安全重试；真正提交结果不明时保持锁定。
- 收费提交前写入 `preparing` 与 `submission_unknown`；提交结果不明时不自动重试，已有任务 ID 只查询。
- 活动任务每 3 秒进行有限轮询，并通过每分钟 alarm 在 Worker 重启后恢复。
- 页面入口绑定当前 URL 的笔记 ID，只读取对应 `noteDetailMap[noteId]`；SPA 切换与迟到响应均隔离。
- 页面桥接只接触笔记状态和 DOM 视频，不读取 API Key。
- 单栏极简设置页与统计弹层；近白底、细分隔线、无卡片嵌套和渐变。
- 弹层显示完成条数、成功识别时长和本地估算费用，可跳转设置及阿里云账单；估算最多覆盖保留的 20 条记录，不是实时完整账单。
- 优先使用 Clipboard API，失败后回退到 `execCommand`；只有真实成功才显示“已复制”。
- 保留最近 20 条成功逐字稿，不保存原始音视频；清理缓存前明确提示再次使用会收费。

## 待真实浏览器验收

- 验证新版弹层、统计数字、设置跳转和账单入口。
- 验证实际 SPA 路由、Worker 恢复和浏览器剪贴板权限。
- 已在 Tabbit Browser 观察到页面按钮挂载，但完整真实识别恢复尚未验收；真实 Chrome 也未验证。新增真实 ASR 样本需另行明确授权。

## M1 真实验证结果

样本笔记 `6ad4363d000000002603115c`，18.934 秒中文口播，MP4/AAC，3,081,193 字节。不带凭据的 HTTPS HEAD 返回 200、`video/mp4`；DashScope 成功直拉媒体。

经用户明确授权，仅提交 1 次真实 ASR、查询 1 次，3,592 ms 完成，得到 3 句、82 字。结果保存在 Git 忽略的 `local/real-poc-result.md`，任务 ID 与逐字稿已持久化，完成后的媒体地址已移除。

识别整体可读，但“PDF”被识别为“p df”。实际扣费与免费额度抵扣未查询，按 0.00008 元/秒估算约 0.0015 元，最终以账单为准。M2 未追加真实调用。

## 本地检查

```bash
node --test tests/core.test.cjs tests/extension.test.cjs tests/content-integration.test.cjs
node tests/upstream-audit.cjs
for file in extension/*.js extension/src/*.js scripts/*.cjs tests/*.cjs; do node --check "$file" || exit 1; done
git diff --check
```

当前结果：27 项测试通过，3 项上游缺陷复现通过，语法和 diff 检查通过。测试全部使用 Mock，不联网、不收费。

`node scripts/check-local-config.cjs` 只检查本地 Key 是否存在。`scripts/run-real-poc.cjs` 属于 M1 授权验证脚本，本轮没有运行；不要删除 PoC 任务记录后盲目重跑。

## 文件边界

- `extension/`：可加载扩展的全部资源，manifest 不引用目录外文件。
- `extension/src/`：媒体提取、任务、防重复计费、DashScope 与 Markdown 核心。
- `tests/`：核心、扩展后台和页面层离线测试。
- `local/`：Key、真实任务和结果，Git 忽略；不要提交或外发。
- `vendor/upstream/`：上游审计参考，保留 Yinmu 原 MIT 许可证。

## 费用与来源

2026-11-01 官方价格页列出北京地域 paraformer-v2 录音识别 0.00008 元/秒，六分钟估算 0.0288 元，最终按账户账单计。

- 上游：https://github.com/Yinmu/video-transcript-clipper
- 价格：https://help.aliyun.com/zh/model-studio/model-pricing
- 限制与流程：https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide
- Paraformer HTTP 协议：https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api

未创建远端、未推送、未发布。
