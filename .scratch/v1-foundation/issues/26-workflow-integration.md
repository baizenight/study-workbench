# 26 WF-14/15/16 模拟合并、审核绑定、补验、恢复与互斥

**Blocked by:** 25

**Status:** ready-to-merge

## Acceptance criteria

- [x] WF-14/15/16 模拟合并、审核绑定、补验、恢复与互斥
- [x] 通过临时 Git 仓库回归和完整验证，隔离现有施工。

## Testing Decisions

使用隔离 Git 工作树和真实项目副本。不得改动业务源码、依赖及其他施工目录。

## Comments


Spec PASS / Standards PASS. SHA 0aec7e2c398e0d6c6ac742d5b3a351ea5df7bfe9. Windows isolated fixture + pnpm verify. Only workflow files touched.
