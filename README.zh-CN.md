# TokenBrake · Claude Code 用量分析与子代理限次

**[下载已发布的 0.11 Windows x64 便携版（免费 ZIP）](https://github.com/rainli11/tokenbrake/releases/download/v0.11.0-alpha.1/TokenBrake-0.11.0-alpha.1-Windows-x64.zip)**

完整解压后双击 **TokenBrake.exe**。点击「停止服务」再选「演示」即可体验样例，无需安装 Claude Code。实时限次需要 Claude Code 和项目 Hook，普通桌面聊天无法验证拦截。

**0.12.0-alpha.1 源码预览版。** 适用于用量审计和委派提醒。有 Shell 权限的代理可以修改配置或关闭 Hook。本地限额是提醒与自我约束，不是安全边界。客户端跳过、出错或超时也可能导致检查失效。金额为估算，真实账单请用服务商侧的限制。真实在线模型行为仍未验证。

发布验证入口见 [0.12 发布前检查](RELEASE-CHECKLIST.zh-CN.md)。当前版本的自动化测试使用合成数据和本地模拟模型，不能替代真实客户端核验。


[English](README.md) · [版本记录](CHANGELOG.md) · [提交试用反馈](https://github.com/rainli11/tokenbrake/issues/new?template=feedback.md)

想知道哪次会话启动了最多子代理，或者哪些工具反复收到相同参数？TokenBrake 在本地读取 Claude Code 日志，生成离线 HTML 报告。无需账号，不上传日志。项目采用 MIT 许可证，由 OpenAI Codex 生成实现、测试和文档。

## 从旧版升级

暂停旧 Hook，备份整个 ~/.tokenbrake 后再升级并重新安装 Hook。首次写入会将 v1、v2 账本升级到 v3。降级请恢复备份，避免不同版本共用账本。

新账本遇到未知模型价格时会告警，已知费用、Token 和次数仍参与限额。旧账本保留严格策略。可在 limits.json 设置 **missingPricePolicy** 为 **strict** 或 **warn**，未设置时优先沿用显式 meteringErrorPolicy。缺少模型 ID、损坏记录和计量积压仍可能阻止委派。查看 **doctor --metering**，修复后用 **bootstrap 文件路径 --rescan** 重查。

修改日界会自动重建当天次数，按记录时间调整近期用量。每类最多自动处理 5,000 条，更多记录请暂停 Hook 后运行 **doctor --repair**。若旧记录缺时间，请先恢复原时区和日界，补扫后再更改。旧调用保留原项目归属，新 ID 独立计数，全局计数保留。

审计和计量按预算日与消息 ID 合并快照，每项取最大值。同一消息出现在多个会话时归入首先读取的会话。单行上限 8 MiB，单次审计最多 5 万会话、每分片 10 万个不同标识，超出时请缩短日期范围或选择单一项目。便携包和源码分别使用真实客户端与本机模拟模型测试，不能证明在线服务行为。

## 首次打开

Windows 双击 TokenBrake.exe，源码版运行 **node cli.cjs ui --overview** 并打开终端中的本机链接。默认展示最近 30 天，优先查找 Claude Code 日志目录，目录不存在时尝试 Windows 桌面版日志。可用 **ui --overview --logs "日志路径"** 指定来源。

点击「查看会话」可展开重复委派最多的会话。没有重复时会定位到原始用量最高的会话。参数相同也可能是正常重试。橙色柱表示当天用量超过此前最多七个活跃日均值的两倍，至少需要三个历史活跃日。

概览不能安装 Hook 或保存预算，不写持久扫描缓存，重复指纹仅在本次扫描有效。要体验合成样例或管理项目，请先在启动器停止服务，再选择演示或项目。

![合成日志演示](assets/demo.gif)

## Windows x64 便携预发行版（0.11.0）

将整个 ZIP 解压到固定、可信的目录，双击 TokenBrake.exe，建议先选演示。启动器未签名，需要 .NET Framework 4.8，app 内已附 Node 24.15.0。运行前请核对来源。关闭启动器会停止管理台，已安装的 Hook 仍会运行。移动目录前请在各项目卸载 Hook。

默认 Claude Code 项目日志目录不存在时，管理台会查找 Windows Claude Desktop 日志。也可以加 --desktop 指定来源。所选项目决定 Hook 安装位置，图表可能包含多个项目。本机 7 份 Desktop 日志的原始 Token 总数与独立统计一致，样本没有委派，无法据此验证拦截效果或账单。

在 Windows 上用官方 Node 解压目录和新的输出目录构建。验证便携包时，将第二条命令的路径换成解压后的 app 目录。

    python windows/build.py C:/node-v24.15.0-win-x64 C:/build/TokenBrake
    python tests/portable.py C:/build/TokenBrake/app

## 中文管理台（0.12.0 源码版）

本节需要 0.12.0 源码包和 Node.js 24。Windows 用户可双击 Demo-Windows.cmd，然后打开终端内的私密链接。也可以运行 npm run demo。解压后在有 cli.cjs 的目录中打开终端，用临时项目试用全部按钮。

~~~sh
node cli.cjs ui --demo
~~~

复制终端打印的完整私密链接到本机浏览器。不要转发链接。刷新后需要重新打开终端的完整链接。Ctrl+C 可退出，闲置 30 分钟后服务关闭。演示的安装、修改、卸载仅写入临时项目。

### 管理实际项目

先确认源码目录不会被移动，替换下面的示例路径。

~~~sh
node cli.cjs ui --project "D:/Projects/MyApp"
~~~

项目路径限定 Hook 写入位置。默认用量图汇总全部 Claude Code 日志。要缩小范围，在命令末尾添加 `--logs "日志文件或目录的绝对路径"`。控制台仅监听本机 127.0.0.1，不向外部服务发送日志。

上限滑块可以模拟每会话 1 至 99 次委派。点击预览并确认后才会修改设置并备份，预览两分钟后失效。每日限额与模型价格可在「每日预算与价格」中编辑。用量异常提示只反映当前扫描结果。没有价格时费用显示未知。修改后重启 Claude Code 并按下文检查真实委派。

## 监控与导入（0.11.0）

- 右上角切换中英文，保留未保存的表单。部分系统诊断仍按原文显示。
- 顶部显示当天共享账本的已用额度，达到 80% 和 100% 时分别提醒。默认手动更新，可选 10、30、60 秒刷新。隐藏页面会暂停轮询。日志图表仍需重新扫描。开启轮询后保持管理台连接，请用完后按 Ctrl+C 退出。
- 「导入 JSON」合并价格草稿，同名模型替换，其他模型保留。每个文件最多 64 KiB、200 个模型。四项依次为输入、输出、缓存读取和缓存创建的每百万 Token 美元价。「导出价格」只导出草稿价格，不含项目路径、用量或预算。示例见 [prices.example.json](prices.example.json)，数据仅用于试算。

## 设置每日预算与价格

1. 在管理台打开「每日预算与价格」，按需填写全局委派次数、每项目委派次数、原始 Token 量或估算美元上限。留空表示停用该项。项目上限是所有项目共用的一条规则，每个项目独立计数。实际用量从当天 Hook 账本读取，进度达到 80% 时显示提醒。
2. 填写日志中的完整模型 ID，以及每百万 Token 的输入、输出、缓存读、缓存写价格。请用自己的合同价格。演示模型和单价仅用于测试。启用美元上限时请确保所有正在使用的模型都有对应单价。
3. 点击「预览并保存」，核对差异后确认。共享同一 BRAKE_HOME 的项目都受影响。保存预算不会自动安装 Hook。可用「恢复上一版」预览并撤回最近一次预算和价格修改，备份文件为 limits.previous.json。请暂停委派后再改价格，避免与正在进行的计量冲突。
4. 调价会重算账本中今天的用量。旧记录缺少模型标识时，请用 `node cli.cjs bootstrap "日志.jsonl" --rescan` 补账，或者等下个预算日再启用美元限额。原始日志不会写入数据库，模型标识只保存哈希。历史扫描按当前价格估算，不能作为账单。

演示项目可以试填全局 4 次、估算费用 0.11 美元，再观察样例中有几天达到阈值。此试算只比较每日合计。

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

### 1. 预览安装

把 TokenBrake 放在固定位置，在包含 cli.cjs 的目录中运行。把示例路径换成希望限制的项目目录，避免误装到 TokenBrake 自身。

~~~sh
node cli.cjs install 2 --project "D:/Projects/MyApp" --dry-run
~~~

确认配置文件、Node 路径、状态目录、每会话上限和补账事件。预览不会创建账本或改写项目设置。

### 2. 安装并测试

~~~sh
node cli.cjs install 2 --project "D:/Projects/MyApp"
node cli.cjs doctor --project "D:/Projects/MyApp" --probe
~~~

重启 Claude Code，检查 /hooks，在目标项目中完成一次真实委派，再运行以下命令。

~~~sh
node cli.cjs doctor --project "D:/Projects/MyApp" --live
node cli.cjs history 7 --json
~~~

账本不可用时，报告中的放行、拒绝和未匹配次数会标记为未知。JSON 返回 null，CSV 留空。

### 仅在需要停用时卸载

~~~sh
node cli.cjs uninstall --project "D:/Projects/MyApp"
~~~

卸载后重启 Claude Code。历史记录会保留。

## 检查运行状态

在已安装的项目中运行 `node cli.cjs doctor --probe --json`，用临时账本测试当前 CLI 的一次放行和一次拒绝。要检查真实记录，使用 `node cli.cjs doctor --transcript "日志路径.jsonl" --json` 对比最近 24 小时的委派与账本。缺失记录和疑似工具改名需要人工确认。探测成功也无法证明客户端执行了每次拒绝。

此版本停用自动清理。清理前先运行 `node cli.cjs gc 90 --dry-run`。BRAKE_HOME 必须是绝对路径。审计会跳过超过 8 MiB 的单行并报告数量。缓存读取和写入都计入原始吞吐量，估算金额需配置模型价格。

### 启用用量预算前

预算预览会对所选日志来源中最多 100 份转写核对文件大小与账本游标，估算待补账量。预览不修改账本或规则，也无法保证覆盖新文件和客户端格式变化。

如有积压，可对已知的转写执行 **node cli.cjs bootstrap "转写路径.jsonl" --json**，再重新预览。末尾还在写的半行可等客户端写完再补账。若完整记录已损坏，先用 **doctor --metering** 查看缺口，在可修复时修复对应来源，再用 **bootstrap <file.jsonl> --rescan**。补账结果按当前已保存的规则报告当日问题，不能预先验证拟议价格或其他日志。

审计会提示已识别为助手记录、但缺少会话 ID、消息 ID、有效时间或可识别用量字段的行。这个提示只覆盖能识别出助手特征的记录，不能保证识别所有未来格式。告警不改变 Hook 的限额策略。

## 规则变更与维护

- 运行 **node cli.cjs limits --from candidate.json** 先预览，再加 **--apply** 保存。文件只接受四种日限额和价格表，省略的日限额和价格会清空，其他设置保留。手写文件在 Hook 成功读取后登记。主动停用全部规则请保存空对象 {}，直接删除文件可能导致拒绝。
- 每次准入尝试最多读取 512 KiB 和 256 个不同消息 ID，游标冲突时可能重试。更新后请重装 Hook 以启用异步 Stop 采样。大日志请提前补账。严格模式遇积压仍会拒绝。显式设置 meteringErrorPolicy 为 warn 允许在积压或已知数据缺口下继续，有漏计风险。
- 管理台后台扫描启用摘要缓存。取消操作会在下个检查点生效。账本会保留保存前后的配置。注意保护状态目录、快照和含完整设置的备份。
- **gc 90 --backups --dry-run** 预览常规清理及超过 90 天的所有设置备份，包括最早的回滚点。改用 **--apply** 会实际删除。Windows 上请检查目录访问权限。
- 本地磁盘可在停止其他连接后设 BRAKE_JOURNAL=WAL，使用写连接切换，改回 DELETE 可恢复。模式会持久化，备份要保留关联文件。写入仍互斥。BRAKE_BUSY_MS 可设为 100 至 5000 毫秒，默认每次等待 1500 毫秒。
