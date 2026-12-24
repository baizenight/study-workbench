# 27 WF-17 受保护路径与本地钩子、迁移演练

**Blocked by:** 26

**Status:** in-progress

## Acceptance criteria

- [ ] WF-17 受保护路径与本地钩子、迁移演练
- [ ] 通过临时 Git 仓库回归和完整验证，隔离现有施工。

## Testing Decisions

使用隔离 Git 工作树和真实项目副本。不得改动业务源码、依赖及其他施工目录。

**Allow-Path:** .githooks/commit-msg
**Allow-Path:** .githooks/pre-commit
**Allow-Path:** .gitattributes
**Allow-Path:** scripts/lib/workflow/protection.mjs
**Allow-Path:** scripts/lib/workflow/integration.ps1
**Allow-Path:** scripts/lib/workflow/review.ps1
**Allow-Path:** scripts/lib/workflow/verification.mjs
**Allow-Path:** scripts/ticket-worktree.ps1
**Allow-Path:** docs/agents/workflow-gates.md
**Allow-Path:** docs/agents/parallel-workflow.md
**Allow-Path:** docs/agents/ticket-lifecycle.md
**Allow-Path:** docs/agents/workflow-improvements.md
**Allow-Path:** AGENTS.md
**Allow-Path:** tests/workflow/hooks.mjs
**Allow-Path:** tests/workflow/fixture.mjs
**Allow-Path:** tests/workflow/integration.mjs
**Allow-Path:** tests/workflow/lifecycle.mjs
**Allow-Path:** tests/workflow/concurrency.mjs

## Comments

