# 扫描进度条公司名被截成 3 字且无省略号（F12）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：新增 `ScanCompanyChip`——公司名用 CSS 省略号（max-w 9rem + truncate），完整名称放 title；不再硬截 3 字。回归 1 例；浏览器实测长名显示「北京字节跳动科技有…」「阿里巴巴集团控股有限…」。

## Question

/discover 扫描进度条里公司名被截成 3 字：「字节跳」「哔哩哔」「阿里巴」，且没有省略号，看起来像错字。

## 证据

findings.md F12。

## 影响

进度条不可读、观感差。

## 建议 / 验收

用 CSS 文本省略号或加宽显示；回归：截断处显示「…」，不出现缺字错觉。
