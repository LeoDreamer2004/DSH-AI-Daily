# DSH AI Daily

一个面向 DeepSeek Harness 的 AI 媒体日报插件。目前支持爬取机器之心、量子位和新智元文章，由配置的 Harness 模型逐篇分析，将已处理清单持久化，并通过对话工具提供按重要性排序的日报和文章详情。

> 注意：本项目代码多数由 AI 生成，经过人工审核把控质量。
> 为节省额度，本项目的总结模型允许用户从配置模型中选择，测试使用较为廉价或免费的模型（如 Qwen3.6-Flash / GLM4.7）即可较好完成任务。

![Demo](./figs/demo.png)

## 构建与使用

使用 `pnpm` 安装依赖：

```sh
pnpm install
```

一键构建插件并在真实 Harness Web profile 中加载 (需用 `DSH_REPO` 环境变量指定 deepseek-harness 路径, 或默认为同级目录下的 `deepseek-harness`)：

```sh
pnpm web
```

启动脚本通过 Harness 插件管理入口将本项目链接到 Web profile，设置页的资料源、模型和推理强度会保存到该 profile。模型列表通过 Harness 的 `remote.models.catalog()` 接口读取，无需创建会话。可用 `--profile <name>` 指定其他 profile；使用临时 `DSH_HOME` 可隔离测试设置。

AI 日报与「插件」「自动化任务」并列在侧栏中。宽屏下，左侧显示分类日报，右侧显示待读队列和已读文章库。窗口较窄时可用标签页切换三个视图。点击文章进入阅读页，使用「返回日报」或 Esc 回到列表。切换到聊天或其他页面后，已发起的爬取和总结会继续运行。

使用本地链接安装时，更新插件后请完全退出并重启 Harness。插件声明的 Harness 最低版本为 `0.2.1-rc.2`，不设版本上限。若升级后入口消失，请查看启动日志中 `ai-daily` 的加载状态。版本检查通过后，上游接口变更仍可能影响插件启动。

自动爬取由插件通过 Cordis 的 `ctx.effect()` 注册定时器，卸载时自动清理。关闭自动爬取后不会创建定时器，仍可手动爬取和总结。

设置页可选并行总结数量（`analysisConcurrency`，1–8，默认 3），从下一轮总结或重试队列生效。同一媒体的文章并行处理，不同媒体分批进行，确保跨媒体去重引用已完成的文章；每篇文章独立显示进度并即时入库。失败文章仍需显式重试，爬取不会自动总结。

量子位默认通过官方 WordPress 文章 API 获取最新列表，避免 RSS 缓存落后于官网；`qbitFeedUrl` 也继续接受显式配置的 RSS 地址。API 单次最多读取 100 篇，并受 `maxFeedItems` 限制，日期使用 `date_gmt` 转为 UTC；文章 URL 与已有 RSS 记录一致，不会因此重复阅读。列表中只显示所选日期的文章。

总结请求失败会显示所选模型路由。若出现 `401 / 1000`，先在 Harness「模型」设置中核对该路由的 API Key 和接口地址，再使用文章上的重试按钮或「重试错误」；重新爬取不会重试这些总结失败的文章，也不需要更换资讯源 Token。

`cordis.patch.yml` 是静态的插件 bundle 加载配置，不是对 Harness 源码的修改。它注册 AI 日报，并将网页正文字符上限从 Harness 默认的 100,000 提高到 1,000,000，以容纳资讯页和 API 正文。启动脚本不使用命令行 `--patch`，避免覆盖设置页保存的配置。插件在加载时读取 `AI_DAILY_AUTOMATIC_REFRESH=false`，将自动刷新默认值设为布尔值 `false`；profile 中显式保存的布尔设置优先。旧版 Desktop 配置若将该环境变量表达式保存成字符串，需删除这一条 `automaticRefresh` 覆盖后重载插件。

机器之心已切换到[官方数据服务](https://www.jiqizhixin.com/data-service)的授权 RSS，设置页的缓存提示后也提供此链接。在设置页机器之心一行输入 Token，离开输入框时保存；“测试”会先保存再检查连接。Token 使用 Harness 的 secret 字段，设置读取不返回密钥。测试和爬取共用持久化缓存（`jiqizhixinCacheMs`，默认 60 分钟），总结直接读取本地正文，重复测试与重启不会重复请求。Pro 会员预览不进入文章队列。已有文章 ID、已读状态与总结保留；旧失败文章需先爬取补充正文，再显式重试。旧的 `jiqizhixinApiUrl`、`jiqizhixinLookupPages` 配置与 JSON 解析导出已移除。

