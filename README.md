# HydroOJ 原生插件 · 学情复盘 1.0.0

这是由 HydroOJ 在服务器上加载的 addon，不是浏览器扩展。入口 `index.js` 通过 `require('hydrooj')` 注册 Handler 和导航，使用 Hydro 的模型、域权限及默认主题 Nunjucks 模板。无自定义客户端脚本，无外部接口、爬虫、账号密码、额外数据库或后台判题任务。不执行学生源码。

## 环境和安装

按 HydroOJ 5.1.4、@hydrooj/ui-default 4.59.1 发布源码适配，Node.js 22+，MongoDB 4.4+（使用 find 表达式投影）。依赖已有的 Hydro 服务端和默认主题或兼容主题，不要在插件内另装 hydrooj。其他版本请先在测试实例核对 API。网站普通账号即使能看源码，也不能代替服务器安装权限。

将 `hydrooj-study-review-1.0.0.tar.gz` 上传到 **Hydro Web 服务** 所在机器，使用运行该服务的系统账号，在安装包所在目录执行以下命令。首次安装使用空的新目录，如已存在请先核实旧版本与备份，不要覆盖。容器部署需将插件目录与 Hydro 配置持久化，并在 Web 容器内执行注册命令。

```sh
mkdir -p "$HOME/.hydro/addons"
tar -xzf hydrooj-study-review-1.0.0.tar.gz -C "$HOME/.hydro/addons"
hydrooj addon add "$HOME/.hydro/addons/hydrooj-study-review"
hydrooj addon list
```

按本站部署方式重启 Hydro **Web 服务**并检查日志。若为 PM2 且 `pm2 list` 确认 Web 进程名为 `hydrooj`，可用 `pm2 restart hydrooj`。不需要重启评测机。多 Web 实例请确保全部实例都能读取同一路径并加载插件。

## 使用与权限

默认只对 `yuanyi__contestForPrimary` 开启（`index.js` 的 `DOMAIN`）。导航「学情复盘」；直接地址：

`https://oj.yuanyicode.com/d/yuanyi__contestForPrimary/study-review`

导航、页面和 TXT 导出均要求当前域内同时具备：查看题目 `PERM_VIEW_PROBLEM`、查看他人评测 `PERM_VIEW_RECORD`、读取所有评测代码 `PERM_READ_RECORD_CODE`。仅有通过后查看代码权限不够。请仅开放给确有上述权限的教师，不要为使用插件给学生扩大权限。隐藏题仍按 Hydro 题目可见性过滤。

- 输入数字 UID 或用户名（纯数字按 UID 处理），选每页 25、50、100 条。留空活动 ID 时只读普通练习。翻页用评测 ObjectId 游标，分析只覆盖当页样本，同一道题跨页时分别统计。
- 复盘指定活动时，输入本域单场比赛或作业 URL 中的 24 位 ID。另需对应活动查看权限、分组权限以及 Hydro 允许显示成绩榜和他人记录。进行中、封榜、团队活动、特殊自测及数据生成记录不纳入分析。
- 展开「逐题回看」查看旧到新的提交轨迹；点击评测状态由 Hydro 原有权限流程展示原提交。报告与 TXT 不携带源码、编译原文或测试点内容，页面时间采用 UTC。导出不含姓名和 UID，但仍应作为教学资料妥善保管。
- 对每条记录使用 Hydro 判题枚举，结合编译器提示、测试点通过数、可读源码和相邻版本改动给出复习方向。部分 C/C++ 语法线索及单个比较符、整数类型变化为启发式证据。超过 32768 个 JS 字符单元或仅存附件的源码不做词法分析。系统错误、待评测等记为 `?`，不判为学习失败。
- 统计题目标签、代码线索时每题至多贡献一次，同题反复试错不会当作多道题。标签只表示练习范围，AC 不等于独立掌握。没有 AI 推断、长期存储或自动给学生打分。

## 上线前验收

1. 测试域若名称不同，先在测试副本里修改 `DOMAIN`。重启后确认导航和页面可见，普通学生直接访问页面与导出均被拒绝。
2. 用已知有 CE → WA → AC 记录的学生试查。对照 Hydro 评测详情核对题号、提交顺序、测试点、代码变化行号；确认报告 HTML 正常渲染，中文 TXT 可读。
3. 验证普通练习不混入活动、已结束作业可单独查询、进行中及受限活动被拒绝。检查翻页和隐藏题过滤。仅按权限访问，不要向外部提供 Cookie 或学生代码。
4. 本地开发环境运行了 Node 模拟模型测试和模板静态检查，未在真实 Hydro、MongoDB 或 Nunjucks 环境联调。项目目录中可用 `node --test tests/hydro-addon.test.js` 重跑；测试文件不打入服务器安装包。

## 卸载

用安装时的同一系统账号和同一路径执行 `hydrooj addon remove "$HOME/.hydro/addons/hydrooj-study-review"`，重启 Web 服务。插件不写入成绩、评测记录或新增数据库集合，无需迁移或回滚数据。
