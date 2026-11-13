# 设置页基本信息/薪资只写浏览器本地，不写服务端（F27）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：新增 `lib/settings-profile-sync.ts`（payload 映射 + PUT `/api/data/profile` + GET 读回校验 + `mergeServerProfile`）；设置页 `saveProfile` 在写 localStorage 后**去抖 800ms 同步服务端**并读回校验（失败提示），本地无画像时从服务端预填。回归 5 例（payload/PUT+读回 ok/PUT 失败/读回不一致/预填合并）。

## Question

设置页填 姓名=林晓、城市=杭州、薪资 25–40K 后，`localStorage` 更新，但服务端 `profiles.data_json` 与 `last_updated` 完全未变（仍停在 2026-11-10T11:30）。

## 证据

- [settings/page.tsx:107-116](file:///C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered/src/app/settings/page.tsx#L107) `saveProfile` 只 `browserStorage.setItem("zhiyuan-profile", …)`，无服务端写入。
- 同页不一致：快讯设置（目标公司/刷新频次）会 `PUT /api/data/profile` 落服务端（[settings/page.tsx:81](file:///C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered/src/app/settings/page.tsx#L81)）。
- 另：设置页「姓名/邮箱/电话/城市」初始全空，未从已注册账号（`users.display_name`/`email`）预填。findings.md F27。

## 影响

用户填的薪资底线/城市对 Agent 推荐与评估无效（Agent 读服务端画像），换设备或清缓存即丢失；也是 /profile「底线条件」长期为空的一条独立原因。

## 建议 / 验收

`saveProfile` 落服务端 profiles（带读回校验），初始值从账号预填；回归：保存后 `profiles.data_json` 更新且 Agent 可读到。
