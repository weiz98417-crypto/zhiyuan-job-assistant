# Offer 详情把原始枚举直显给用户（F13）

Type: task
Status: open
Blocked by: 无

## Question

Offer 详情把原始枚举直接显示给用户：「聘用形式：unknown」「加班情况：unknown」，而其余缺值都是中文「未明确/未录入」。

## 证据

findings.md F13。

## 影响

原始英文枚举对用户不可读、与页面其余缺值口径不一致。

## 建议 / 验收

unknown 等枚举映射为中文文案（与「未明确/未录入」一致）；回归：详情无原始枚举泄露。
