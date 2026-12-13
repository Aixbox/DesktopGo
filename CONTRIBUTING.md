# DesktopGo 分支与贡献指南

`master` 是 GitHub 默认分支，也是唯一长期主干。已发布的版本以 `vX.Y.Z` 标签为准。日常开发按任务建分支，不为开发者或每个版本保留长期分支。

## 开始一个任务

先确认工作区干净。已有同一任务的分支时继续使用；如果存在其他任务的改动，保留原工作区，另建 worktree。

```bash
git status -sb
git switch master
git pull --ff-only origin master
git switch -c fix/cross-volume-import
```

分支名使用小写英文和短横线。一个分支对应一个可独立合并、回滚的任务。

| 用途 | 分支示例 |
| --- | --- |
| 新功能、缺陷修复 | `feat/icon-drag-out`、`fix/cross-volume-import` |
| 重构、性能改进 | `refactor/icon-grid`、`perf/startup` |
| 文档、维护 | `docs/user-guide`、`chore/update-toolchain` |
| 并行验收、旧版紧急修复 | `release/v1.1.0`、`hotfix/v1.0.9-updater` |

多个任务并行时，每个任务使用独立目录。例如从已同步的主干开始另一个任务：

```bash
git worktree add ../DesktopGo-search -b feat/search-filter master
```

## 提交与合并

1. 按[提交规范](.agents/skills/commit/references/commit-standard.md)写中文 Conventional Commits。实现、相关测试和使用说明一起提交，避免混入其他任务的更改。
2. 根据改动运行项目检查，保留提交钩子。需要真机验证的 Windows 交互由开发者验证。小型文案或独立的小修复可直接提交到 `master`。
3. 需要协作时推送任务分支，以 `master` 为 PR 目标。零碎提交优先用 **Squash and merge**，PR 标题采用提交规范；有独立价值的提交可保留历史。在本地合并时，优先在 `master` 执行 `git merge --ff-only <任务分支>`。快进失败时先检查分叉，不强制覆盖主干。
4. 合并后确认改动已进入 `master`。GitHub 自动清理已合并 PR 的源分支。其他本地仓库可用 `git config --local fetch.prune true`，拉取时自动清理失效的远程跟踪引用。
5. 同步主干后，先用 `git worktree list` 确认任务目录，确认没有未提交改动再移除该任务的 worktree。用 `git branch -d <任务分支>` 清理普通合并的本地分支。压缩合并会生成新提交，若 Git 拒绝删除，先核对已合并的 PR 和剩余改动，不能仅凭分支名强删。

## 发布与紧急修复

- 常规发布从 `master` 执行[发布流程](docs/RELEASE_PROCESS.md)，核对构建提交后打正式标签。测试构建使用 `vX.Y.Z-test.*`。
- 只有在验收和下一版本开发必须并行时，才从待发布提交切出 `release/vX.Y.Z`，验收期间只收发布修复。发布后把修复合回主干，再清理分支。
- 主干已有未发布功能时，从受影响的正式标签创建热修复分支，例如 `git switch -c hotfix/v1.0.9-updater v1.0.9`。从该分支发布补丁版本，再将修复同步回 `master`，不要把主干的未发布功能带进补丁。

## 官网部署

`master` 上的官网相关改动触发 [deploy-website](.github/workflows/deploy-website.yml)。GitHub 仓库变量 `CLOUDFLARE_PAGES_PRODUCTION_BRANCH` 对应 Cloudflare Pages 项目的生产分支标识，与 Git 分支可以不同。调整 Pages 生产标识时同步更新该变量，无需保留同名 Git 分支。
