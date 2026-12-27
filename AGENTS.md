# AGENTS.md

## 协作表达

- **主要供 AI 使用的执行细则**只写会影响执行或判断的项目特有要求，省略 AI 已知的常识、通用最佳实践和重复说明。方案、约束及 Issue/PR 回复只写项目特有要求、结论、关键依据和待办。保留影响决策的风险、例外和未验证项，按需展开。

## 文档约束

- **技术栈与背景**：优先参考 `README.md`。
- **多维表格模块索引**：修改多维表格功能前先读 [多维表格架构速查索引](docs/table-architecture-map.zh-CN.md)（英文版见 `docs/table-architecture-map.md`），直达目标模块、i18n 唯一落点及对应测试，减少逐轮全仓盲搜。
- **双语同步**：修改中文文档时必须同步更新对应的英文文档。修改根目录 README 时必须同步 `README.md`、`README.zh-CN.md` 以及 `docs/readme/` 下的 `README.zh-TW.md`、`README.es.md`、`README.de.md`、`README.fr.md`、`README.ja.md`、`README.pl-PL.md`、`README.ru.md`、`README.vi.md`、`README.ar.md`。
  - **仅维护中文版例外**：`docs/agent-issue-patrol.zh-CN.md`、`docs/agent-pr-review.zh-CN.md`、`docs/agent-refactor-patrol.zh-CN.md`、`docs/agent-patrol-schedule.zh-CN.md`（内部巡检细则）以及 `docs/china-access-acceleration.zh-CN.md`（中国大陆专属访问加速指南，含 `README.zh-CN.md` 与 `docs/deploy-cloudflare-button.zh-CN.md` 中指向该文档的大陆专属提示）仅维护简体中文版，不创建英文副本，也不向其他语言 README 同步。

## 变更风险评估

- **面向所有用户修复**：修复必须进入产品代码，对后续版本的所有用户生效；不得只处理维护者本机状态。
- **先评估后实现**：动手前说明功能价值、影响范围、最坏后果、回滚方案和未验证项；低价值但可能扰动成熟链路的需求，默认拒绝或提供低风险替代方案。
- **核心链路从严**：安装器、自动升级、数据存储、认证及迁移的机制或配置变更按高风险处理，须验证真实的旧版到新版链路。未完成对应平台及跨版本验证时须标明风险，不得保证“不影响现有用户/自动升级”。
- **超长文件演进**：不在功能或修复变更中顺手大拆存量超长文件；向 >1000 行的业务代码文件新增独立逻辑时优先外提为独立模块（i18n、数据、样式及测试文件除外）。
- **本地验证按需分级**：日常 UI、布局或样式微调只跑 `bun run typecheck`、`bun run build:web` 及受影响的 `bun test`；仅改动涉及关键交互时定向跑对应的 1–2 条 Playwright 用例（`bun run test:e2e --project=chromium <spec> -g "<关键字>"`），禁止在常规小改动后拉起整批 E2E 套件。全套或跨模块 E2E 留给高风险变更、发版前或 CI；纯布局/样式微调在类型检查与构建通过后可直接交由本地开发页目视确认。

## 移动端约束

- **双端同步（Android + iOS）**：Android 客户端位于 `apps/mobile`（Expo / React Native），iOS 客户端位于 `apps/ios`（Swift / SwiftUI 原生）。除非明确限定单端，修改 App / 移动端功能、交互或 UI 时默认同时修改 `apps/mobile` 与 `apps/ios`；若因平台差异或环境限制未同步其中一端，须明确说明原因与未同步项。
- **Android USB 真机优先**：Android 功能调测只用 USB 真机和 `adb`，禁止使用 QEMU、AVD 等模拟器；无可用真机时标明真机验证未完成。

## GitHub 协作

- **回复语言**：Issue、PR 及 Review（含行内意见）遵循对方指定语言，否则使用正文或讨论的主要语言；混合或不明时默认英文，不受本地对话语言影响。
  - **非中文 Issue / PR 中文简要说明**：查看、评审或巡检打开的非中文 Issue 或 PR 时，若尚未发过中文简要说明，单独发一条简短通俗的中文评论概括其反馈的问题/诉求或实现的功能（对 PR 同时附 1–2 句面向维护者的功能价值判断与建议）。每个 Issue / PR 仅发一次（仅核心目标或价值结论实质变化时补充），其余回复、评审意见与合并确认仍按对方语言回复。
- **PR 评审**使用目标仓库受信任版本的规则，**不得单从技术层面（代码规范、改动风险、测试与 CI）判定是否可合并**，须同时从功能价值、产品形态与视觉交互体验评估合入必要性（见 [变更风险评估](#变更风险评估) 与 [PR 巡检细则](docs/agent-pr-review.zh-CN.md)），再评审代码与验证，每轮一次性反馈。评审和验证绑定 head SHA，发布评审前复核 head。head 或影响结论的 base 变化后重新核验。
- **PR 验证**记录命令或 Actions 链接、结果和缺口。合并默认不要求真机验证，专项验证须有对应证据。
- **PR CI 自动重跑**：官方仓库的开放 PR 中，已获准运行的 GitHub 托管 job 若因临时 Runner、依赖下载或系统工具故障失败，等工作流结束后核对 head SHA 和 Actions 记录，无需另行确认即可重跑该 job；产品断言失败或原因不明时先诊断。重跑上限按**实际触发重跑次数**计（外部 Fork PR 首次批准工作流导致的 `attempt 1 -> 2` 不计入重跑）：
  - **已进入执行后失败**：同一 PR、head SHA、工作流和 job 仅自动重跑 1 次。
  - **0 步未分配 Runner 取消**（`conclusion=cancelled` 且 `runner_name`、`steps` 均为空，如托管 Runner 队列超时）：允许跨巡检轮次自动重跑，每轮最多 1 次、同一 PR / head SHA / 工作流 / job 累计最多重跑 3 次。
  - 记录 head SHA、run 链接、attempt 及已用重跑次数，跟进到结束；达上限仍失败时报告日志、未分配缺口与待处理项。
- **PR 合并**在评审问题解决、必要验证齐备后请求确认。合并、auto-merge 和 merge queue 都须获维护者对当前 head SHA 的明确授权（含维护者为已通过评审的 PR 贴上 `awaiting-merge` 标签，见 [PR 巡检细则](docs/agent-pr-review.zh-CN.md)）。合并条件变化时重新评审，执行时校验获授权的 SHA。
- **基于 Issue 的提交**：基于 Issue 开发时，提交并推送须关联该 Issue。
- **PR 的 CI 回归**由作者修复并验证。经核实的 `main` 无关失败归维护者，不单独阻塞合并。若分支保护仍阻塞，报告对应检查。
- **合并后同步本地**：合并 PR 后，本地若在 `main` 且工作区干净，须 `git fetch` 并快进到 `origin/main`。工作区不干净或不能快进时停止并说明，禁止 reset、rebase 或覆盖改动。代码同步与数据库迁移分开处理。
  - **含迁移的本地 DEV 同步**：`git fetch` 后、快进前，用 `git diff --name-only --diff-filter=A HEAD..origin/main -- migrations/` 检查是否有新增 SQL 迁移。如果有且本仓库的本地 DEV 正在运行，先停止 Web 和 API，再快进本地 `main`。同步后使用 `bun run dev` 重启，由启动流程先应用本地 D1 迁移。确认 `/api/health` 报告预期迁移版本，并通过 Web 端口验证 `/api/v1/auth/session` 正常。启动或迁移失败时，明确报告本地 DEV 尚未恢复。

## 同步上游代码

- **工作流边界**：
  - 保留下游定制改动的 Fork 使用 `.github/workflows/rebase-edgeever-upstream.yml`，以 rebase 同步 `tianma-if/edgeever` 的 `upstream/main`；只读部署 Fork 继续使用 `sync-edgeever-upstream.yml`。
  - 两种工作流都会更新或改写 `main`，同一个 Fork 不得同时启用。所有更新 `main` 的自动化任务必须共用同一 GitHub Actions `concurrency` 组，禁止手动、定时或其他同步并发修改 `main`。

- **完整同步上游**：
  - 同步时必须完整获取上游 `main` 历史（GitHub Actions 检出代码使用 `fetch-depth: 0`），以本次最新的 `upstream/main` SHA 为基准，完整应用其包含的全部上游提交；不得按作者、邮箱、标题、时间、来源或其他条件过滤、跳过或选择性应用。
  - 保留 Git 默认的重复补丁检测，不添加过滤规则，不使用 `--reapply-cherry-picks`；本地提交因等价补丁已在上游而自动跳过，或因重放为空而按默认策略处理时，应保留并检查 Git 提示。
  - rebase 后必须验证同步基准是新的 `HEAD` 祖先。

- **冲突与人工处理**：
  - 使用 `git rebase --strategy-option=theirs`。在 rebase 中 `theirs` 是正在重放的本地提交，因此内容冲突优先保留本地实现，非冲突的上游改动正常合入；该策略只影响冲突块，不代表整个文件或功能模块都采用本地版本。
  - 自动解决冲突后必须审查业务逻辑、权限、安全、数据结构和接口行为，确保上游非冲突改动与本地实现能正确共存；人工处理后必须重新执行完整验证。
  - 存在无法安全线性重放的本地 merge commit 或其他非线性历史时必须停止并人工处理；无法自动处理的冲突不得用 `git rebase --skip`、整树覆盖、`git reset --hard` 或 `git push --force` 绕过。

- **迁移兼容性**：
  - 上游新增迁移时，须检查其与已部署本地迁移的兼容性；不得重排上游迁移，也不得重排、删除或修改已部署执行的上游或本地迁移。Cloudflare D1 按迁移名称记录执行状态，修改已执行迁移的文件名或内容可能被识别为新的待执行迁移。
  - 本地迁移预留 `9901_`–`9999_` 高编号区间，新增时从低到高顺序占用。高编号只降低碰撞风险，不改变生产库的执行顺序。
  - 上游迁入该区间、与本地迁移同号，或预留编号耗尽后仍需新增本地迁移时，必须停止自动同步并人工评估；不得自动重编号或重命名。
  - 如确需修复已部署迁移，必须单独评估并人工处理 D1 迁移记录和数据库实际状态，不得随同步自动修改。

- **验证门禁**：
  - 所有检查必须针对同一个 rebase 后的提交 SHA，在 Ubuntu 上使用项目指定的 Bun 版本和锁文件执行；全部通过后才能更新远端 `main`：
    1. `bun install --frozen-lockfile`
    2. `bun run lint`
    3. `bun run typecheck`
    4. `bun run typecheck:mobile`
    5. `bun run build:web`
    6. `bun run test`
  - 验证结束时受版本控制文件必须保持与 `HEAD` 一致；生成流程改写文件时，须先提交或人工处理并重新验证。任何失败、中断或环境异常都必须终止同步，保持远端 `main` 不变；不得删测试、降标准、跳步骤或修改无关配置。

- **推送与恢复**：
  - 同步开始记录 Fork 远端 `main` 原始 SHA 和上游 `main` SHA；rebase 与验证后再记录候选 SHA，并复核上游和 Fork 远端 `main` 未变化。若任一已前进，须停止并基于最新状态重跑，不能推送过期结果。
  - 通过全部检查并确认远端状态一致后，必须使用显式旧 SHA 的 lease 推送：
    `git push --force-with-lease=refs/heads/main:<同步前远端main SHA> origin HEAD:refs/heads/main`
    不得使用未指定预期 SHA 的 `--force-with-lease` 或 `--force`；推送失败时保持远端不变，不得覆盖新提交或无限重试。
  - 每次同步必须记录同步前 Fork `main`、上游 `main`、候选提交、推送后远端 `main`、验证结果与失败摘要，并通过 GitHub Actions 日志或工作流摘要保留。推送后必须再次读取远端 `main` 并确认等于候选 SHA。
  - 回滚必须人工确认当前远端 SHA，仅当它仍指向本次同步推送的候选 SHA 时，才可用显式 lease 恢复到同步前记录的旧 SHA；禁止无条件强推或覆盖同步后产生的新提交。

- **Token 与分支保护**：
  - Fork 的分支保护和 Rulesets 必须允许专用自动化身份强制推送；应保留其他保护规则，只授予必要绕过权限，不得全面关闭。
  - 普通推送可使用 `contents: write` 的 `GITHUB_TOKEN`；涉及 `.github/workflows/**` 时，必须使用对目标 Fork 仅具所需 `Contents: write` 和 `Workflows: write` 权限的 Fine-grained PAT（如 `UPSTREAM_REBASE_TOKEN`）或等效 GitHub App Token，遵循最小权限，不得授予无关组织或其他仓库权限。
  - 上游工作流属于可执行代码：不得让上游可修改且无法信任的工作流接触高权限长期 Token；必要时暂停自动同步、人工审核工作流变更，或在独立受信任环境中执行同步与推送。
  - 使用 PAT 或 GitHub App Token 推送时，须避免触发同步任务自身并形成循环。

## 巡检共用约定

- 每轮读取本文件和 [Issue 巡检细则](docs/agent-issue-patrol.zh-CN.md)、[PR 巡检细则](docs/agent-pr-review.zh-CN.md) 或 [每日重构细则](docs/agent-refactor-patrol.zh-CN.md)；规则文件缺失或无法读取时仅报告，不凭记忆写入。定时巡检按对应细则的默认授权边界执行（调用方声明更窄范围时从严），禁止修改主工作区、关闭 Issue/PR、发布版本、执行部署、操作生产数据或安装/启动桌面新版。巡检对话用中文简短汇报，GitHub 沟通语言按 [GitHub 协作](#github-协作) 执行。
- **巡检标签约定**：Issue 的 `awaiting-implementation` 表示维护者已批准自动实现，`awaiting-plan-confirmation` 表示因高风险改动、产品形态/视觉交互待对齐或方案阻塞等待维护者确认，`awaiting-pr` 表示社区贡献者已认领准备提交 PR（巡检暂缓自动实现），`awaiting-release` 表示整条 Issue 全部诉求已合入 `main`、等待下次正式 Release 后自动关单（四者互斥，见 [Issue 巡检细则](docs/agent-issue-patrol.zh-CN.md)）；PR 的 `awaiting-plan-confirmation` 表示功能价值、方向、产品形态/视觉体验或高风险方案待维护者拍板（不进入合并确认），`awaiting-merge-confirmation` 表示价值、产品形态/视觉体验与代码评审均通过、等待维护者合并确认，`awaiting-merge` 表示维护者已同意自动合并当前已审 head SHA（三者互斥，见 [PR 巡检细则](docs/agent-pr-review.zh-CN.md)）。
- 状态默认存于 `git rev-parse --git-common-dir` 下的 `agent-patrol/<仓库目录>/`，可由调用方指定。状态不提交，交接沿用同一目录。
- 扫描成功才推进时间，失败项保留待重试。写入超时先查结果，状态丢失从 GitHub 历史恢复。无实质变化时只简报当前状态。
- **GitHub 写入校验**：发评论、评审或创建 Issue 优先使用 GitHub MCP 工具或 `gh issue/pr ... --body-file -`（若用 `gh api` 从 stdin 读正文必须用 `-F body=@-`，禁止 `-f body=@-`）；写入后须核对远端返回的实际 `body`（非空且非 `@-` 等字面占位符）再记入状态。
- 各任务加独占锁，原子写入状态。巡检按用途隔离独立 `git worktree`（禁止建在主工作区或 `.git/` 内，可由调用方指定）：
  - **写入专用 worktree**（仅 Issue 巡检与每日重构巡检用于改代码与推送）：默认 `${XDG_CACHE_HOME:-~/.cache}/agent-patrol/<仓库目录>/worktree`（不可写时回退 `${TMPDIR:-/tmp}/agent-patrol/<仓库目录>/worktree`），共用状态目录中的 `workspace-write.lock`。严禁 PR 巡检等只读验证任务使用该 worktree 或锁；仅写入 worktree 遇归属不明改动、持锁失败或无法无冲突解决的推送冲突时转为只读。
  - **PR 本地验证 worktree**（仅 PR 巡检检出待审代码跑测试/构建）：默认 `${XDG_CACHE_HOME:-~/.cache}/agent-patrol/<仓库目录>/pr-verify-worktree`（不可写时回退 `${TMPDIR:-/tmp}/agent-patrol/<仓库目录>/pr-verify-worktree`），由 PR 巡检独占（随 `prs.lock`），验证前后（含失败或上次中断残留）须 `git reset --hard` 与 `git clean -fd` 清理构建/测试副产物并切回分离头指针，禁止留脏或写入作者代码。
  - 主工作区未提交改动或分支切换不阻塞巡检，所有巡检均禁止改动主工作区。

## GitHub Actions 与 Release 约束及流程

1. **Fork 工作流边界**：仅官方仓库需要的 Actions Job 须使用 `github.repository == 'tianma-if/edgeever'` 门禁，禁止在下游 Fork 分配 Runner 或执行。
2. **版本号与基线**：正式 Release 使用 `v2.Y.Z`（非 Draft/Prerelease），主版本固定为 `2`。须显式选择 `--bump patch` 或 `--bump minor`，禁止 `--bump major`；用户可感知的新能力或新平台须升 minor。递增根目录 `package.json`；含移动端修改时同步 `apps/mobile/app.json` 的 `expo.version` 并递增 `android.versionCode`。上一个正式 Release 为审计基线。
3. **跨平台 Release 资产**：正式 Release 必须包含 macOS arm64 DMG、macOS x64 DMG、Windows x64 Preview 安装包、Linux x64 AppImage Preview 和 Android arm64 APK。Windows Preview 未使用 Authenticode 签名时必须同时提供经仓库外 Ed25519 私钥签名的更新清单；Linux Preview 必须包含 `latest-linux.yml` 更新元数据和独立 SHA-256 清单；两者均须在发布前通过独立下载与摘要审计。对应原生运行时代码、依赖、配置和构建工具均未变时，复用上一正式 Release 已验证的原始资产，保留文件名与校验和，不随版本号重命名。官方正式 Android APK 必须使用固定的 Google Play 应用签名证书；本地上传证书签名的 APK 仅限 Draft 临时使用，须替换为 Play 签名并通过发布门禁后才能公开。
4. **验证命令**：必须通过 `bun run typecheck`、`bun run typecheck:mobile` 和 `bun run build:web`。
5. **测试职责边界**：正式 Release 须先在官方仓库及与下游一致的 Ubuntu 环境通过完整非 E2E 测试。只读部署 Fork 仅同步产品快照、不运行测试；显式保留定制改动的 Fork 须验证合并结果，失败时保持 `main` 与生产环境不变。
6. **原生资产构建与复用**：由 `scripts/plan-native-release.mjs` 决定重建或复用；桌面资产包含 `apps/web`。修改判定规则时同步更新测试。移动端重建使用 `bun run build:android:apk:local`，签名配置保存在仓库外。
7. **Draft 内准备资产**：用带 `release_tag` 的 `workflow_dispatch` 在 Draft 中准备和验证资产；Android 重建须完成 Google Play 交付、替换 Play 签名 APK 并通过独立签名门禁。`published` 只审计，不构建或上传；签名不符时恢复 Draft。
8. **桌面验证职责**：桌面 Release 工作流负责测试、包结构检查、签名与公证；代理不再重复下载 Draft 或执行本地首次启动验收，除非用户明确要求。
9. **发布后更新**：桌面端通过应用内自动更新获取新版；Linux Preview 须在 Draft 阶段通过真实 AppImage 跨版本更新门禁。正式发布后不得下载、覆盖安装或启动 `/Applications/EdgeEver.app`，仅用户明确要求时使用 `--install-desktop` 验收；功能体验由用户验证。
10. **失败处理**：阻塞工作流或资产审计失败时保持或恢复 Draft，修复后重跑。GHCR 镜像为阻塞门禁。
11. **Release 说明结构**：正文使用以下中英双语结构，禁止字面量 `\n`；只写用户可感知的变化、影响和必要升级/迁移提醒，技术验证细节留在 Actions 和关联 Issue。功能/修复关联 Issue 并标记 Label，发布后回链并关闭：

```md
## 主要更新

- 面向用户说明本次变化及影响。

关联 Issue：#<issue-number>

## Key Changes

- User-facing summary of changes in English.

Related Issue: #<issue-number>
```

12. **外部贡献者署名**：维护者本人无需署名；外部贡献逐条注明账号与 PR，或集中致谢。正文名单不重复列名，保留 GitHub 原生 Contributors 头像区。参数用法见 `docs/release.zh-CN.md` / `docs/release.md`。

## 环境、部署与组件约束

- **AI 模型 API 优先客户端直连**：模型请求优先客户端直连；仅 Web 遇浏览器网络或 CORS 限制时可用后端兜底，桌面及原生移动端保持直连。已有 HTTP 响应或开始接收流式结果后，不得自动切换后端重复调用。
- **Cloudflare 部署**：严格按 `docs/agent-deploy-cloudflare.md` 执行。
- **Cloudflare 默认部署入口**：保留 Fork + Workers Builds 及现有上游同步机制；未经明确要求，不改用会改变 Fork 同步方式的 Deploy to Cloudflare 模板入口。
- **跨运行时架构**：Cloudflare 与 Docker 共用业务代码；运行入口和基础设施驱动适配器须保持薄且稳定，不含业务判断，并为其他运行时保留扩展边界。
- **数据库 Migration**：数据库或种子变化时，在 `migrations/` 下新增递增编号 SQL，禁止修改已执行的旧 Migration。
- **数据库读取预算**：备份、分页、同步和轮询必须评估整次操作的累计读取量，禁止逐页或逐次轮询重复全量扫描、计数。使用本地代表性数据验证读取量随页数与数据量的增长，并补充回归测试；不得用生产库全量扫描或压测来验证。额度耗尽必须明确诊断，不得只提示稍后重试。
- **发布与实例恢复**：部署、迁移或额度失败时，须核查相关实例的实际服务端版本和健康状态，明确未部署/未恢复情况；资产通过、客户端升级或额度重置均不代表服务端修复生效。
- **本地启动**：启动/重启 Web 默认用 `bun run dev`，同时启动本地 Web 与 API；仅明确要求纯前端或 `dev:web` 时用 `bun run dev:web`。远程实例用 `EDGE_EVER_INSTANCE=<实例名> bun run dev:remote`。
- **UI 组件**：优先复用 `shadcn/ui`。
- **交互原则**：可靠、可预测，操作有明确反馈。
- **悬停提示**：禁止 HTML 原生 `title`；Web 统一使用 shadcn/ui Tooltip，键盘聚焦时也须可见。

## 品牌视觉规范 / Brand Identity

- **Logo**：以 `assets/brand/edgeever-icon.svg` 为准；修改后执行 `bun run prepare:brand:icons` 同步各平台资源。
- **浅色炭灰基调（全端共用）**：以柔和炭灰替代纯黑，浅色模式避免纯黑文字和大面积纯黑按钮。
- **品牌绿仅限新建笔记主按钮（全端产品 UI 严禁滥用）**：产品 UI 中，品牌绿（`--brand-green*`、`emerald-*`、`green-*`、`#16a06e` 及相近绿色）**仅允许用于“新建笔记”主按钮**，严禁在其他任何位置出现（包括子功能/工具栏的新建或添加按钮如“添加记录”、视图 Tab、激活/选中态、图标、开关、复选框、角标与装饰高亮）；其余控件与强调一律使用中性炭灰及现有中性语义色（`foreground` / `muted-foreground` / `primary` / `accent`）。仅用户数据多色标签（如表格单选字段色卡）不在此限。
- **产品 UI（`apps/web`）**：复用 `apps/web/src/styles/globals.css` 现有中性语义色 token，不另起色系（品牌绿 token 仅限上述新建笔记主按钮）；调整色阶时同步维护 `apps/web/src/lib/ui-palette.test.mjs`。
- **官网（`apps/site`）**：遵循 Bear 编辑风克制留白（纯白底、无边框浅灰卡片、炭灰排版、青瓷绿强调），复用 `apps/site/src/styles/global.css` 与 `brand.css`（保持 `brand-gamut.test.mjs` 通过）；叙事区可配低饱和有机色块，避免炫光渐变、粒子动效与密集描边。
