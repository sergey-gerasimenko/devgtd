---
type: [reference]
created: 2026-12-18
project:
area: "[[70 Areas/Конвертация лидов в CRM]]"
tags: [gtd, type/reference, demo]
---

# SQL — Сравнение источников

Быстрая выборка расхождений на вымышленных строках. Она показывает кандидатов для разбора, но не вычисляет приоритет.

```sql
WITH samples (lead_id, form_source, import_source) AS (
    VALUES ('demo-01', 'demo-web', 'demo-batch'),
           ('demo-02', '', 'demo-batch'),
           ('demo-03', 'demo-web', 'demo-web')
)
SELECT lead_id, form_source, import_source
FROM samples
WHERE form_source <> import_source;
```
