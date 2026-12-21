# 领域文档（Domain Docs）

工程类 skills 在探索本仓库代码/内容时，应如何消费本仓库的领域文档。

## 探索之前先读这些

- 仓库根目录的 **`GLOSSARY.md`**；或
- 如果根目录存在 **`GLOSSARY-MAP.md`**（多上下文布局）：它指向每个上下文各自的 `GLOSSARY.md`，按需阅读与当前主题相关的那些。
- **`docs/adr/`**：阅读涉及你即将着手区域的 ADR。多上下文仓库中还要检查 `src/<context>/docs/adr/` 里的上下文级决策。

如果上述文件/目录不存在，**静默跳过**：不要指出缺失，也不要主动建议提前创建。`/domain-modeling` skill（经由 `/grill-with-docs` 和 `/improve-codebase-architecture` 触达）会在术语或决策真正落定时按需惰性创建它们。

## 文件结构

单上下文仓库（大多数仓库）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

多上下文仓库（根目录存在 `GLOSSARY-MAP.md`）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          # 系统级决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  # 上下文级决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 使用词汇表中的词汇

当你的产出需要命名一个领域概念（issue 标题、重构提案、假设、测试名等）时，使用 `GLOSSARY.md` 中定义的术语。不要漂移到词汇表明确避免的同义词。

如果你需要的概念还不在词汇表中，这是一个信号：要么你在发明项目不使用的语言（重新考虑），要么存在真实的术语缺口（记下来留给 `/domain-modeling`）。

## 标出 ADR 冲突

如果你的产出与现有 ADR 矛盾，明确指出来，而不是悄悄覆盖：

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_
