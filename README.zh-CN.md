# dsh-lmstudio

[English](README.md) · [下载 v1.0.1](https://github.com/Tao-qu/dsh-lmstudio/releases/tag/v1.0.1) · [配置与验证](docs/guide.md)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的模型选择器里直接使用本机 **LM Studio** 模型。聊天、附件、权限和工具执行沿用 DSH。插件运行在 DSH 进程内，无需另外启动代理服务。

![DSH 的本地模型选择器](docs/picker.png)

**从 v1.0.0 升级**　如果 DSH 更新后显示插件未运行，请用下方的离线命令安装 v1.0.1。保留原有配置，无需重新下载模型或启用版本豁免。

## 1.1 本地日常使用

在当前配置的 LM Studio 插件 `config` 下加入 `dailyTools: true`，重启 DSH 生效。默认关闭。开发版用 `npm ci && npm run build && npm pack` 构建，下方下载链接仍指向上一公开版本。

工具数达到 40 且同时提供 bash、read 时，保留日常文件、命令、技能和未识别的扩展。适配器根据最近三条用户消息的关键词、工具名和已有调用记录选择专业工具。需要时直接写出 Notion、ComfyUI 等名称。识别有遗漏时，在消息中加上「完整工具」。小型工具集和结构不匹配的请求保持原样。

筛选发生在 DSH 估算预算后，上下文面板和提前压缩仍可能按完整目录计算。请保留足够的上下文。工具筛选不改变权限，也不会影响其他提供商。

## 首次使用

1. 在 LM Studio 下载一个聊天模型，到 **开发者** 页面启动本地服务。开启按需加载，或先在 LM Studio 手动加载模型。
2. [下载安装包](https://github.com/Tao-qu/dsh-lmstudio/releases/download/v1.0.1/dsh-lmstudio-1.0.1.tgz)，保存在固定目录，无需解压。进入 DSH Desktop 的 **插件 → 安装第三方插件**，填写本地文件的完整路径。按提示重启。
3. 进入 **设置 → LM Studio**。默认地址是 `http://127.0.0.1:1234/v1`。如果启用了认证，在 **连接设置** 输入 API 密钥，保存并测试连接。
4. 新建会话，选择 **LM Studio → 模型名称**。第一次发送消息时可能需要等模型加载。

也可以直接粘贴[安装包链接](https://github.com/Tao-qu/dsh-lmstudio/releases/download/v1.0.1/dsh-lmstudio-1.0.1.tgz)。如果 DSH 下载超时，请使用上面的本地安装方式。使用 CLI 的用户可先退出 Desktop，将[校验文件](https://github.com/Tao-qu/dsh-lmstudio/releases/download/v1.0.1/SHA256SUMS)保存到安装包所在目录，再在该目录执行以下命令。

```sh
shasum -a 256 -c SHA256SUMS
dsh plugin --profile desktop add --offline --ignore-scripts "$PWD/dsh-lmstudio-1.0.1.tgz"
```

## 日常使用

- **更新列表**。在 LM Studio 添加模型后点「刷新模型」。按名称或 ID 搜索，隐藏重复项或自定义显示名称。浏览目录和测试连接都不会加载权重。
- **逐模型设置**。调整上下文长度、单次最大输出和默认思考等级。图片、工具调用和可选档位随模型声明变化。可以单独恢复某个模型的默认值。
- **按需调度**。默认关闭。开启后复用已加载实例，合并同一模型的并发加载。只有在 LM Studio 明确报告加载资源不足时才考虑回收空闲实例。重试只发生在加载阶段。
- **回收范围**。自动模式仅回收本插件本次运行加载的空闲实例。可以保护某个模型，也可单独允许回收该模型手动加载且没有空闲时限的实例。保护选项不改变 LM Studio 自身的空闲卸载规则。

<details>
<summary>查看设置页</summary>

![DSH 中的 LM Studio 设置](docs/settings-zh.png)

截图使用测试目录。模型名称、参数与端口取决于本机配置。
</details>

## 兼容性与隐私

v1.0.1 已在 Apple Silicon、DSH Desktop 0.4.0-rc.2 和 LM Studio 0.4.32+3 上验证。保留原先的 0.2 兼容范围，未验证 0.3 系列。插件复用 DSH 内置的 pi-ai 适配器，升级 DSH 后建议先测试连接。其他系统尚未验证。

模型服务限本机 HTTP 回环地址。凭据由 DSH 管理。插件不新增端口、不下载权重、不采集遥测、不自动转发到云端。DSH 工具、外部集成和其他提供商仍按各自权限运行。本项目由社区独立维护。

## 常见问题

| 现象 | 处理方法 |
|---|---|
| 看不到模型 | 检查服务和端口，测试连接后刷新。列表只显示聊天模型。 |
| 已连接但不能开新会话 | 确认模型可见，重新在聊天框里选择一次。 |
| 上下文偏小 | 未加载且未设置时默认 8192。按实际容量调整，当前实例较小时以它为准。 |
| 调度开关不可用 | 先安装 LM Studio 的 `lms` 命令行工具。未开启调度时仍可普通聊天。 |
| 资源不足 | 检查是否有手动加载、受保护或仍在运行的实例。调度器不会更改 LM Studio 的全局资源保护。 |
