# 27 WF-17 受保护路径与本地钩子、迁移演练

**Blocked by:** 26

**Status:** done

## Acceptance criteria

- [x] WF-17 受保护路径与本地钩子、迁移演练
- [x] 通过临时 Git 仓库回归和完整验证，隔离现有施工。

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

<!-- workflow-approval-history: {"Version":1,"Round":1,"Decision":"approved","Ticket":"27","ReviewedHead":"e55445df1986472e116a14f93ba417ddedf757f7","ReviewedBase":"8edcc0b28da4606be3e6d160eb3a99c002e72847","Reviewer":"Codex","Evidence":"D:\\A资源\\AI智能开发\\在工程中学习\\review-27.md","EvidenceHash":"73df6fb381ea6f40057777a49896b92f7aaa82884a622d44f1d24ec47211d63b","SpecDecision":"PASS","StandardsDecision":"PASS","SkipReason":null,"SkipApprovedBy":null,"SkipFollowUp":null,"SkipExpiresUtc":null,"SpecHash":"e07f02e79e8f9192cf18cec7f643deb2b31660641f8cc462a36938e96c0ec0b1","ApprovedAtUtc":"2026-12-24T07:57:41.8231798Z"} -->

Windows long path cleanup failed after full verification. Review isolated worktree cleanup fix before retry.

<!-- workflow-approval: {"Version":1,"Round":2,"Decision":"approved","Ticket":"27","ReviewedHead":"a3b8a63d39d647437b44517b8b44b37d413683dd","ReviewedBase":"a6b5ecd0bcce67d2bc19c35d775241c3cd1caa8e","Reviewer":"Codex","Evidence":"D:\\A资源\\AI智能开发\\在工程中学习\\review-27.md","EvidenceHash":"5a2e7a6240adcecb133841ec9e78e0ef6855856a56a276f4f134f9c3de94ccf4","SpecDecision":"PASS","StandardsDecision":"PASS","SkipReason":null,"SkipApprovedBy":null,"SkipFollowUp":null,"SkipExpiresUtc":null,"SpecHash":"e07f02e79e8f9192cf18cec7f643deb2b31660641f8cc462a36938e96c0ec0b1","ApprovedAtUtc":"2026-12-24T08:01:12.3947722Z"} -->
<!-- workflow-result: {"Version":1,"Ticket":"27","Base":"8c4b20fdf18ba385ab6dfa3f469866d47b52ebaf","Head":"a3b8a63d39d647437b44517b8b44b37d413683dd","Tree":"17f22081fcd5f4e3840a515d73e78b5115188a61","Extra":[],"Audit":"D:\\A资源\\AI智能开发\\在工程中学习\\wf-lab\\.git\\workflow-verification\\17f22081fcd5f4e3840a515d73e78b5115188a61-9e17bf9c-376d-4e87-8efa-4a8c2eed44d6.json","MergeCommit":"ee0280fd58361120425cd977a479c07e759ab086","Closed":false,"Status":"PASS","Skip":false,"Reason":"","ApprovedBy":"","FollowUp":"","StartedUtc":"2026-12-24T08:01:30.3857236Z","ReviewedBase":"a6b5ecd0bcce67d2bc19c35d775241c3cd1caa8e"} -->
