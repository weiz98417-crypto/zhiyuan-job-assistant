# Phase11 四项生产回归执行前审查

2026-10-15。本审查仅阅读当前测试、实现和本轮恢复证据，没有执行生产写入。四项不能直接按原 manifest 连续启动。发布修复仍不在本轮测试范围。

| 精确标题 | 当前判定 | 主要原因与执行前条件 |
| --- | --- | --- |
| `AC-RES-003-006-008 隔离事实提案审批应用冲突和UI回滚` | 阻断，需进一步适配 | 两个提案在 try/finally 前创建；旧提案没有精确废弃清理；finally 只回滚 first，若冲突缺陷让 old 实际应用则无法保证清理。`cv()`只比较 activeVersion/active/resumeDocument，未比全部 versions。尚未证明本轮新 Run 不会在恢复后迟到写入。 |
| `快讯目标公司新增重复删除与频次真实服务器读回` | 有条件可跑 | 需在任何写入前证明原 goals 本来就包含 `target_companies`、`news_refresh_interval`，否则 PUT 合并只能把缺失变为 `[]`/`6h`，无法还原“键不存在”。需固定 A owner，完整 source guard 并比较 profile data/goals/history，独占 A。当前 finally 已有状态和完整语义读回断言。 |
| `PRODUCT second CV project separation undo dirty import save reload and exact restore` | 阻断当前脚本；加防护后有条件可跑 | B 的 dirty-import 检测仅 route.continue。如果脏稿保护失败，真的 POST `/api/cv/import`，会创建正式文档/工件；finally PUT 旧 cv_data 不能撤销这些实体。需对该观察分支 abort 导入请求且记录 attempted=fail，再核页面脏稿提示；当前可测试的只是“本地保护禁止发请求”。手动保存分支须证明 B 是 manual CV 且没有 resumeDocument/documentId，完整 CV/source 恢复200。 |
| `PRODUCT second profile candidate edit reject delete confirm evidence and exact restore` | 阻断当前脚本；属于测试前置过期 | 当前 signals POST 只接受 `source: manual`；脚本六次前置均为 `e2e_fixture`，会422，不能解释成候选生命周期产品失败。需用明确手动合成来源或真实绑定输入批量入口重建前置。profile PUT 为浅合并；若原来无 skills 键，确认新增后 PUT original.data不能删除新键。还需 source readback失败但响应已含id时捕获清理ID。 |

## 归档 v1 和文档投影

本轮 A 的第三方参考资料误激活已恢复：`reference-import-recovery-receipt.jsonl` 记录文档 `resume_e98d38fa-a619-4cc6-b860-b913fe327b7b` 由 active 改为 archived，cv_data 还原为 `cv_a1`。原始资料、工件、分块和归档证据保留。

`src/lib/resume/document.ts` 的 `nextVersionId()`只扫描 cv_data.versions 中的 `vN`。当前只有 manual `cv_a1` 会再次生成 v1，而数据库 `resume_documents` 的 `(user_id, version_id)` 唯一约束仍有 archived v1。因此任何新的 A 正式导入都不安全，不能通过删除归档证据“解决”编号冲突。

事实提案 apply/rollback 目前直接更新 cv_data 现有版本，不调用 nextVersionId，单纯改 manual `cv_a1` 不会自动撞归档 v1。但 repository 的每次 CV upsert/apply/rollback 会同步对应 version 的 resume_document 投影；若该 active version 存在文档，内容修改会 invalidate integrity evidence，回写旧 cv_data 不保证恢复完整文档元数据。故必须核清当前 owner 的文档来源，不能只依赖 CV API 相等。

## 现有 launcher / guard 的限制

`11-current-snapshot-restoration` 会被 `.private/run-live-e2e.py` 自动拆成四个单例，设置 `stopOnFailure=true`。基于文件名，前两个用 A、`product-normal-second.e2e.ts` 用 B。before/after 会独立登录并比较 CV全versions/source、profile data/goals/history、reports、JDs、applications、signals；applications仅忽略 updated_at。不会比较 lastUpdated，是有意忽略恢复写时间。

还存在三项限制：

1. guard 在 receipt 中记录 owner，但没有与 manifest.requiredOwnerIds 强制相等；测试1/2也没有固定 owner。执行前应补 expected owner 检查。
2. `unfinished` 把 waiting_user/paused 视为可接受终态；它不能证明没有本轮新 pending 写 gate/待恢复 continuation。CV提案测试必须另外审计本轮Run和精确gate，避免恢复后再次批准或恢复写入。
3. guard只覆盖当前API投影，无法证明 archived resume_documents / sources / chunks / append-only audits 完整恢复。不能据 guard pass 推断正式导入已清理。

下一步先适配可逆前置与精确清理，再独占对应账号逐例执行；未完成这些条件的分支继续标记阻断。

## 已准备的私有测试防护（尚未执行）

已补 news 固定A owner及原两个快讯键不存在时的写前阻断；B CV 补 manual来源、无documentId/resumeDocument前置，dirty-import分支的意外导入请求改为abort并记录失败，避免产品保护失败后真的创建正式文档；恢复必须200。B profile改为显式手动候选前置，加入本轮唯一标记、原skills数组前置、500已返回新增ID时仍捕获清理ID，并以唯一文件名保存证据。

manual来源允许用户显式输入空证据，不能拿它冒充“自动候选缺证据必须拒绝”分支；该项现标记blocked，待通过绑定已接收会话输入批量入口另建用例。提案应用/冲突/回滚项仍保留阻断。其余三项即使runner通过，也只能证明实际执行的部分，不代表自动来源或导入成功分支完成。
