# TokenBrake · Claude Code 用量分析与子代理限次

[English](README.md) · [下载 Alpha 源码](https://github.com/rainli11/tokenbrake/releases/tag/v0.7.3-alpha.1) · [提交试用反馈](https://github.com/rainli11/tokenbrake/issues/new?template=feedback.md)

想知道哪次会话启动了最多子代理，或者哪些工具反复收到相同参数？TokenBrake 在本地读取 Claude Code 日志，生成离线 HTML 报告。无需账号，不上传日志。项目采用 MIT 许可证，由 OpenAI Codex 生成实现、测试和文档。

## 先看演示

安装 Node.js 24，下载并解压源码，在包含 cli.cjs 的文件夹里运行以下命令。

~~~sh
node cli.cjs scan --demo
~~~

打开终端打印的 HTML 文件。演示使用合成数据，覆盖 5 个会话和 16 次委派。按每个会话上限 2 次模拟，合计 7 次超出上限。重复操作可能是有意重试，超限次数也无法直接换算为节省的金额。

![模拟日志生成的离线报告](dashboard.png)

## 分析自己的日志

首次使用可直接扫描最近 14 天，无需安装 Hook。旧版用户请先阅读[升级说明](README.md#upgrade-from-071)，首次打开旧账本会升级数据库格式。

~~~sh
node cli.cjs scan 14
~~~

默认读取本机 Claude Code 项目日志。报告保存在用户目录下的 .tokenbrake/reports。分享前可运行以下命令生成只展示次数的报告，并自行检查是否能从次数识别项目。

~~~sh
node cli.cjs scan 14 --share-safe
~~~

## 可选的委派限制

需要限制后续 Agent 和 Task 调用时，请先看[安装与验证步骤](README.md#install-and-diagnose)。新会话会重置会话额度。单次调用仍可能很贵，已运行的任务、直接 API 调用和拥有 Shell 权限的代理都可能超出控制范围。请在服务商侧设置财务限额。

## 检查运行状态

在已安装的项目中运行 `node cli.cjs doctor --probe --json`，用临时账本测试当前 CLI 的一次放行和一次拒绝。要检查真实记录，使用 `node cli.cjs doctor --transcript "日志路径.jsonl" --json` 对比最近 24 小时的委派与账本。缺失记录和疑似工具改名需要人工确认。探测成功也无法证明客户端执行了每次拒绝。

此版本停用自动清理。清理前先运行 `node cli.cjs gc 90 --dry-run`。BRAKE_HOME 必须是绝对路径。审计会跳过超过 8 MiB 的单行并报告数量。缓存读取和写入都计入原始吞吐量，估算金额需配置模型价格。
