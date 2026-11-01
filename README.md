# 小红书口播提取器

在小红书网页版视频详情页点击「复制口播」，将视频语音转为带时间戳的 Markdown 逐字稿。适合个人整理知识类、AI 创作类和影视类视频口播，便于后续阅读与引用。

扩展使用原生 Manifest V3，调用用户自己的 DashScope Paraformer 服务，不生成总结或改写。

## 核心功能

- 一键提取当前视频口播，复制 Markdown。
- 使用易理解的错误提示，区分配置、媒体、网络及服务错误。
- 防重复扣费保护：连续点击复用任务，已有任务 ID 继续查询；提交结果不明时暂停，避免盲目重复提交。
- 本地保留最近 20 条成功逐字稿，支持再次复制与导出 Markdown。
- 后台处理并持久保存任务，支持页面刷新后的查询与结果恢复。

清理缓存后再次转写同一视频可能产生费用；本地防重保护不能替代服务端账单核对。

## 安装

1. 在[Releases](https://github.com/kanshao2077/xhs-transcript/releases) 页面下载 `xhs-transcript-extension-0.2.3.zip`。
2. 解压 ZIP，确认解压后的目录中直接包含 `manifest.json`。
3. Chrome 打开 `chrome://extensions/`，开启「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择上述包含 `manifest.json` 的目录。

从源码安装时，请选择仓库内的 `extension/` 目录。

## 配置与使用

1. 打开扩展设置页，填写你自己的 DashScope API Key，默认服务地址为北京地域的通用 DashScope 地址；如账号需要专用业务空间地址，请在本地自行修改。
2. 保存配置。设置页仅做本地格式检查，不代表已验证云端 Key 权限，也不会提交示例转写。
3. 登录小红书，打开视频详情页，点击「复制口播」。
4. 完成后尝试自动复制；如果浏览器阻止写入剪贴板，再点击一次复制。

可在工具栏弹层查看最近逐字稿、复制或导出 Markdown。遇到「提交结果不明」时先核对已有任务，避免重复提交。

## 隐私与费用

API Key 仅保存在用户本地浏览器的扩展存储中，调用服务时发送给用户配置的 DashScope 地址，不注入小红书网页。项目没有用于接收 Key 或逐字稿的自建服务器。

识别时会将当前视频媒体地址提交给 DashScope，由云服务读取媒体并转写。成功逐字稿保存在本地浏览器，不保存原始音视频。请自行确认你有权处理相关内容。

转写会产生 DashScope 费用，由用户自己的阿里云账户承担。免费额度及价格以[阿里云官方说明](https://help.aliyun.com/zh/model-studio/model-pricing)和账户账单为准。扩展展示的费用是本地估算，不是实际账单。

## 验证与限制

v0.2.3 的 **30 项离线测试通过**，覆盖媒体匹配、任务防重、恢复、缓存、SPA 页面切换、复制回退及历史稿件导出。测试使用 Mock，不调用真实 ASR。

```bash
node --test tests/core.test.cjs tests/extension.test.cjs tests/content-integration.test.cjs tests/popup.test.cjs
```

交接记录报告已在 Tabbit Browser 完成真实视频识别、复制与刷新恢复；本次发布检查没有重新调用真实 ASR。Google Chrome 的真实端到端验收、强制终止后台后的活动任务恢复仍需进一步实测。小红书页面改动、媒体访问限制、云服务权限和网络状态可能影响使用。

## 免责声明

仅供个人学习、研究与合法合规使用。请遵守小红书平台规则、云服务条款及适用法律，尊重作者版权和隐私，不用于侵权或违反平台规则的行为。语音识别可能存在错字和遗漏，引用前请核对原视频。

## 许可证与致谢

采用 [MIT 许可证](LICENSE)。参考并复用 [Yinmu/video-transcript-clipper](https://github.com/Yinmu/video-transcript-clipper) 的相关实现，保留[上游 MIT 许可证](vendor/upstream/LICENSE)及必要声明。感谢原作者 Yinmu。
