# HydroOJ 学情复盘 1.1.0

教师可以在 Hydro 域内按学生、日期、题号或单场活动回看提交。页面把仍有错误的题排在前面，列出逐次评测结果、相邻源码变化、题目标签和练习建议。可导出本页 TXT 摘要。

这是 Hydro Web 服务加载的原生插件。使用 Hydro 自带的模型、权限、导航和 Nunjucks 模板。无额外运行依赖、客户端脚本、外部分析服务或新增数据库集合。插件不执行学生代码，也不修改评测和成绩。

## 使用

默认入口为 [学情复盘](https://oj.yuanyicode.com/d/yuanyi__contestForPrimary/study-review)。其他域使用 `/d/<域 ID>/study-review`。只有配置的域会显示导航并允许访问。

| 查询项 | 用法 |
| --- | --- |
| 学生 | 输入用户名或 UID。纯数字按 UID 处理。 |
| 比赛 / 作业 ID | 留空只查普通练习。指定活动时填本域活动 URL 中的 24 位 ID。 |
| 题号 | 可填 `P1001` 等题库编号或数字文档 ID。展开题目后点“只看这道题的提交”，可跨原页面查该题的更多尝试。 |
| 日期 | 按北京时间 UTC+8 筛选和显示。起止日均包含，可单独填写一端。 |
| 每页提交 | 可选 25、50 或 100。翻页保留筛选，结果只统计当前页。 |

同题记录按从旧到新排列。点击评测结果可按 Hydro 原有权限查看原提交。普通练习排除自测、数据生成、Hack 和活动记录。活动仅支持已结束、未封榜的个人比赛或作业。

### 如何读报告

- **最新有效通过、待复盘、暂无有效结果**是互斥的三类题目。评测中、系统错误等状态记为 `?`，保留在时间线上，不覆盖上一个有效结果。例如 `WA → ?` 仍待复盘，`AC → WA` 会标为“通过后再出错”。
- **曾通过、先错后通过**描述本页历史，允许和待复盘重叠。题库标签和代码线索按题去重。代码线索的通过数只计满足该线索的 AC 版本。AC 无法证明独立掌握。
- 代码线索识别部分 C/C++ 语法。仅对相邻、同语言且源码可用的提交比较变化。比较符或整数类型变化、编译提示等只提供排查方向。附件源码和超过 32,768 个 JS 字符单元的源码不参与分析。
- 先按游标取一页，再过滤无权访问的题目，因此页面条数可能不足或为空。可继续翻页。若同一题分布在多页，每页独立统计。
- TXT 链接限定本页首尾可见记录的 ID 范围，较新的提交不会挤走本页记录。导出时重新检查权限并读取当前结果，重判、删除和可见性变化仍会影响内容。

## 权限与数据

导航、页面和导出都要求域内同时具备 `PERM_VIEW_PROBLEM`、`PERM_VIEW_RECORD`、`PERM_READ_RECORD_CODE`。通过后查看代码的权限不足以访问。仅给确有教学需要的教师授权。

活动另查对应的比赛或作业查看权限、分组范围、榜单与他人记录可见性。分组例外分别使用 `PERM_VIEW_HIDDEN_CONTEST`、`PERM_VIEW_HIDDEN_HOMEWORK`。隐藏题仍由 Hydro 的题目权限决定。

插件先查询记录 ID 与题目编号，再对可见题目批量读取有限长度的代码和编译提示。MongoDB 仅返回测试点通过数和总数。页面与导出均不返回源码、编译原文、测试点内容。TXT 不含学生姓名、UID 和评测链接。查询地址含筛选参数，分享截图、链接或日志时需注意隐私。

## 安装与更新

适配 HydroOJ 5.1.4、@hydrooj/ui-default 4.59.1、Node.js 22+ 和支持 find 表达式投影的 MongoDB 4.4+。其他版本或自定义主题建议先在测试实例验证。插件通过宿主解析 `hydrooj`，无需在插件目录运行 `npm install`。

**从 Git 仓库安装**时，在 Hydro Web 服务所在机器上以运行该服务的账号执行。若目录已存在，先按下方更新说明处理。

```sh
addon="$HOME/.hydro/addons/hydrooj-study-review"
git clone https://github.com/shrimp-211/hydrooj-study-review.git "$addon"
hydrooj addon add "$addon"
hydrooj addon list
```

**离线安装**时，在所需版本的源码根目录执行 `npm pack`，把生成的 `hydrooj-study-review-1.1.0.tgz` 上传到 Web 服务所在机器。首次安装可在压缩包所在目录执行以下命令。

```sh
set -e
addon="$HOME/.hydro/addons/hydrooj-study-review"
mkdir -p "$HOME/.hydro/addons"
mkdir "$addon"
tar -xzf hydrooj-study-review-1.1.0.tgz --strip-components=1 -C "$addon"
hydrooj addon add "$addon"
hydrooj addon list
```

**域配置**默认为 `yuanyi__contestForPrimary`。如需更换，在 Hydro Web 进程环境中设置 `HYDRO_STUDY_REVIEW_DOMAIN` 为单个域 ID。显式设为空值会关闭入口。若旧版手改过 `DOMAIN`，请在更新前把原值转移到环境变量。

**更新**前备份旧目录并记录当前版本。Git 安装可在确认本地修改已保留后执行 `git -C "$addon" pull --ff-only`。离线安装可将新包解压至空目录，核对内容后替换原路径，保留旧目录备份。原路径已注册时无需再次添加。

安装、更新或切换域后重启 Hydro Web 服务并检查日志。若使用 PM2 且进程名确为 `hydrooj`，可执行 `pm2 restart hydrooj --update-env`。多实例部署需同步所有 Web 实例的目录和环境变量。容器部署需持久化插件与 Hydro 配置，在 Web 容器内注册。评测机无需重启。

## 验证与卸载

源码根目录执行 `npm test` 可运行 Node 内置测试，无需安装 Hydro 或连接数据库。测试覆盖权限、日期、翻页、导出和复盘统计。执行 `npm pack --dry-run` 可核对安装包内容，测试文件不随包分发。

上线前用测试域核对以下场景。

1. 教师能打开页面，普通学生无法访问页面或导出。核对分组作业、封榜比赛和隐藏题。
2. 用已知的 `CE → WA → AC`、`WA → ?`、`AC → WA` 记录核对状态、日期、测试点和改动行号。
3. 选择同一天作为起止日期，前后翻页，点进单题并返回。新增一次提交后，从原页面导出 TXT，对照原样本。

卸载时以原账号执行 `hydrooj addon remove "$HOME/.hydro/addons/hydrooj-study-review"`，再重启 Web 服务。无需回滚数据库。
