# /profile 空态渲染缺陷（F1）

Type: task
Status: open
Blocked by: 无

## Question

`profile=null`（尚未保存画像）时 /profile 空态展示异常；有数据后渲染正常。

## 证据

findings.md F1。

## 影响

新用户首次进入 /profile 看到异常空态，首屏体验受损。

## 建议 / 验收

修空态分支渲染（给出引导文案/操作入口）；回归：profile=null 时页面正常显示空态。
