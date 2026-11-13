# /profile 空态渲染缺陷（F1）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：`fetchProfile` 把 `success && data:null` 识别为无画像并进入引导空态，不再抛「server response failed」。回归 1 例；浏览器实测：删 fixture 画像行后显示空态+「去纸鸢 Agent 开始自我定位」，恢复数据后正常渲染（原行已备份还原）。

## Question

`profile=null`（尚未保存画像）时 /profile 空态展示异常；有数据后渲染正常。

## 证据

findings.md F1。

## 影响

新用户首次进入 /profile 看到异常空态，首屏体验受损。

## 建议 / 验收

修空态分支渲染（给出引导文案/操作入口）；回归：profile=null 时页面正常显示空态。
