# E2E 修复覆盖责任表（2026-10-20）

状态：责任与补验去向已登记，未据此执行或关闭任何规范。[修复任务计划](e2e-repair-task-plan-2026-10-20.md)定义实现及验收；本表覆盖原392和新增279共671个唯一规范，原291个runner身份仍为另一分母。

逐ID机器账本见[e2e-repair-assignment-2026-10-20.json](e2e-repair-assignment-2026-10-20.json)。`baselineObservationState`原样保留最新覆盖状态，不是修复后状态；`planningStatus=assigned_not_verified`仅表示已分配责任。族主责负责其中所有ID的展开和闭环，协作任务提供领域实现；跨域具体case需按用户请求绑定实际任务风险，不能因分到QA或general_chat降低门槛。

每行状态列为“失败观察 / partial或blocked / 仅pass观察 / 无观察”；原始误报也可能保留在失败观察里，须由QA-01逐attempt分类，不将其直接计作产品缺陷。全部族统一依赖QA-01/02/03/04；设备适用项另依赖QA-05。R列是族最终补验门，P0与永久回归必须按计划提前进入R0，不能等到族终验。

## 原规范（392）

| 规范族 | 唯一ID数 | 当前观察（失败/部分/仅pass/无） | 主责任务 | 协作任务 | 责任角色 | 补验门 |
| --- | ---: | --- | --- | --- | --- | --- |
| AC-SIN | 24 | 14 / 5 / 2 / 3 | FIX-04 | FIX-01、FIX-05、FIX-06、FIX-07、FIX-09、FIX-10、FIX-12、FIX-23 | Runtime | R1 |
| AC-TOL | 29 | 12 / 10 / 1 / 6 | FIX-05 | FIX-04、FIX-08、FIX-18、FIX-19、FIX-21、FIX-24、FIX-25 | 工具运行时 | R2 |
| AC-CTX | 18 | 6 / 4 / 5 / 3 | FIX-04 | FIX-01、FIX-02、FIX-03、FIX-06、FIX-09、FIX-22、FIX-23 | Runtime | R1 |
| AC-POS | 10 | 4 / 2 / 1 / 3 | FIX-09 | FIX-02、FIX-04、FIX-21 | 定位与事实 | R1 |
| AC-INT | 24 | 9 / 7 / 2 / 6 | FIX-06 | FIX-14、FIX-21、FIX-24 | 面试领域 | R1 |
| AC-OFR | 8 | 6 / 2 / 0 / 0 | FIX-10 | FIX-04、FIX-11、FIX-24 | Offer领域 | R1 |
| AC-RES | 12 | 5 / 3 / 1 / 3 | FIX-07 | FIX-01、FIX-08、FIX-11 | CV工作流 | R1 |
| AC-UIX | 25 | 8 / 10 / 4 / 3 | FIX-23 | FIX-16、FIX-17、FIX-22 | 前端 | R3 |
| AC-COL | 12 | 8 / 1 / 0 / 3 | FIX-24 | FIX-03、FIX-04、FIX-05 | 协作Runtime | R2 |
| AC-RUN | 20 | 3 / 6 / 2 / 9 | FIX-24 | FIX-04、FIX-05、FIX-07、FIX-11 | 协作Runtime | R2 |
| AC-MEM | 9 | 0 / 6 / 0 / 3 | FIX-21 | FIX-02、FIX-03、FIX-22 | 记忆服务 | R2 |
| AC-VOC | 10 | 4 / 3 / 3 / 0 | FIX-15 | FIX-06、FIX-14 | 语音 | R3 |
| AC-EXT | 10 | 8 / 1 / 0 / 1 | FIX-25 | FIX-03、FIX-04、FIX-05、FIX-11 | 外部工具 | R2 |
| AC-CHN | 11 | 3 / 6 / 0 / 2 | QA-03 | FIX-04、FIX-05、FIX-06、FIX-07、FIX-08、FIX-10、FIX-19、FIX-24 | 端到端验收 | R4 |
| PG-AUTH | 12 | 1 / 2 / 8 / 1 | FIX-22 | — | 账号与数据边界 | R2 |
| PG-NAV | 8 | 2 / 1 / 4 / 1 | FIX-23 | FIX-17、FIX-22 | 前端 | R3 |
| PG-HOME | 9 | 2 / 4 / 2 / 1 | FIX-23 | FIX-19、FIX-20、FIX-25 | 前端 | R3 |
| PG-DISC | 10 | 1 / 3 / 3 / 3 | FIX-13 | FIX-12、FIX-25 | 扫描Worker | R2 |
| PG-JD | 11 | 4 / 3 / 2 / 2 | FIX-18 | FIX-09、FIX-19、FIX-23 | 报告与JD | R2 |
| PG-CV | 18 | 2 / 2 / 1 / 13 | FIX-08 | FIX-01、FIX-07、FIX-09、FIX-16、FIX-23 | CV持久化 | R2 |
| PG-TRACK | 10 | 1 / 1 / 0 / 8 | FIX-19 | FIX-18、FIX-24 | 投递业务 | R2 |
| PG-IV | 10 | 4 / 2 / 1 / 3 | FIX-06 | FIX-15、FIX-19、FIX-23 | 面试领域 | R2 |
| PG-OFFER | 8 | 2 / 1 / 1 / 4 | FIX-10 | FIX-11、FIX-19、FIX-24 | Offer领域 | R2 |
| PG-PROFILE | 8 | 1 / 3 / 1 / 3 | FIX-09 | FIX-02、FIX-21、FIX-23 | 画像与事实 | R2 |
| PG-MEM | 9 | 0 / 4 / 4 / 1 | FIX-21 | FIX-02、FIX-03 | 记忆服务 | R2 |
| PG-SET | 9 | 3 / 4 / 2 / 0 | FIX-22 | FIX-23 | 账号与数据边界 | R2 |
| PG-AN | 8 | 3 / 3 / 0 / 2 | FIX-20 | FIX-02、FIX-10、FIX-19 | 分析 | R2 |
| PG-ADMIN | 12 | 1 / 4 / 4 / 3 | QA-02 | FIX-23、FIX-26 | 后台与测试基础设施 | R2 |
| PG-VIS | 7 | 2 / 4 / 0 / 1 | FIX-23 | — | 前端与设备验收 | R3 |
| PG-PERF | 4 | 1 / 3 / 0 / 0 | QA-05 | — | 性能与设备验收 | R3 |
| PG-SEC | 8 | 2 / 3 / 2 / 1 | FIX-22 | FIX-01、FIX-03、FIX-05、FIX-11、FIX-16、FIX-25 | 账号与安全边界 | R2 |
| PG-REL | 5 | 0 / 0 / 1 / 4 | REL-01 | QA-03、QA-04 | 发布 | R4 |
| PG-JOURNEY | 4 | 0 / 2 / 0 / 2 | QA-03 | FIX-04、FIX-05、FIX-06、FIX-08、FIX-10、FIX-19、FIX-20、FIX-24 | 端到端验收 | R4 |

## 新增模板（279）

| 规范族 | 唯一ID数 | 当前观察（失败/部分/仅pass/无） | 主责任务 | 协作任务 | 责任角色 | 补验门 |
| --- | ---: | --- | --- | --- | --- | --- |
| XAC-SIN | 20 | 6 / 2 / 0 / 12 | FIX-04 | FIX-01、FIX-02、FIX-03、FIX-09、FIX-10、FIX-11 | Runtime | R1 |
| XAC-CTX | 22 | 6 / 1 / 0 / 15 | FIX-04 | FIX-01、FIX-02、FIX-03、FIX-09、FIX-22 | Runtime | R1 |
| XAC-POS | 5 | 0 / 0 / 0 / 5 | FIX-09 | FIX-02、FIX-21 | 定位与事实 | R1 |
| XAC-INT | 7 | 0 / 0 / 0 / 7 | FIX-06 | FIX-03、FIX-15 | 面试领域 | R1 |
| XAC-OFR | 8 | 3 / 0 / 0 / 5 | FIX-10 | FIX-02、FIX-04、FIX-11 | Offer领域 | R1 |
| XAC-MAT | 7 | 1 / 1 / 0 / 5 | FIX-05 | FIX-01、FIX-09、FIX-16、FIX-18、FIX-23 | 材料与工具运行时 | R2 |
| XAC-QLT | 10 | 1 / 1 / 0 / 8 | QA-04 | FIX-02、FIX-04、FIX-09、FIX-10、FIX-16 | Agent质量 | R4 |
| XCR-COL | 24 | 0 / 0 / 0 / 24 | FIX-24 | FIX-03、FIX-04、FIX-05 | 协作Runtime | R2 |
| XCR-RUN | 28 | 0 / 0 / 0 / 28 | FIX-24 | FIX-04、FIX-05、FIX-11 | 协作Runtime | R2 |
| XCR-GAT | 24 | 0 / 0 / 0 / 24 | FIX-11 | FIX-01、FIX-07、FIX-08 | 写入治理 | R2 |
| XCR-ISO | 14 | 0 / 0 / 0 / 14 | FIX-22 | FIX-02、FIX-03、FIX-11、FIX-24 | 账号与数据边界 | R2 |
| XPG-HOME | 10 | 1 / 1 / 0 / 8 | FIX-23 | FIX-19、FIX-20、FIX-25、QA-05 | 前端 | R3 |
| XPG-NAV | 8 | 1 / 0 / 0 / 7 | FIX-23 | FIX-17、FIX-22 | 前端 | R3 |
| XPG-VIS | 7 | 1 / 0 / 0 / 6 | QA-05 | FIX-23 | 视觉与设备验收 | R3 |
| XPG-AUTH | 4 | 0 / 0 / 0 / 4 | FIX-22 | — | 账号与数据边界 | R2 |
| XPG-CV | 10 | 0 / 0 / 0 / 10 | FIX-08 | FIX-01、FIX-07、FIX-09、FIX-23 | CV持久化 | R2 |
| XPG-PRO | 4 | 0 / 0 / 0 / 4 | FIX-09 | FIX-02、FIX-23 | 画像与事实 | R2 |
| XPG-MEM | 6 | 0 / 0 / 0 / 6 | FIX-21 | FIX-02、FIX-03 | 记忆服务 | R2 |
| XPG-JD | 8 | 1 / 0 / 0 / 7 | FIX-18 | FIX-05、FIX-09 | 报告与JD | R2 |
| XPG-TRK | 5 | 0 / 0 / 0 / 5 | FIX-19 | FIX-18、FIX-24 | 投递业务 | R2 |
| XPG-OFR | 4 | 0 / 0 / 0 / 4 | FIX-10 | FIX-11、FIX-19 | Offer领域 | R2 |
| XPG-INT | 5 | 0 / 0 / 0 / 5 | FIX-06 | FIX-14、FIX-15、FIX-19 | 面试领域 | R2 |
| XPG-AN | 4 | 0 / 0 / 0 / 4 | FIX-20 | FIX-19 | 分析 | R2 |
| XPG-DISC | 7 | 0 / 0 / 0 / 7 | FIX-13 | FIX-12、FIX-25 | 扫描Worker | R2 |
| XPG-SET | 3 | 0 / 0 / 0 / 3 | FIX-22 | FIX-23 | 账号与数据边界 | R2 |
| XPG-ADM | 5 | 1 / 0 / 0 / 4 | QA-02 | FIX-23、FIX-26 | 后台与测试基础设施 | R2 |
| XPG-SEC | 3 | 0 / 1 / 0 / 2 | FIX-22 | FIX-01、FIX-03、FIX-11、FIX-16 | 账号与安全边界 | R2 |
| XPG-REL | 5 | 2 / 0 / 0 / 3 | REL-01 | QA-03、QA-04 | 发布 | R4 |
| XPG-JNY | 12 | 0 / 0 / 0 / 12 | QA-03 | FIX-04、FIX-05、FIX-06、FIX-08、FIX-10、FIX-19、FIX-20、FIX-24 | 端到端验收 | R4 |

## 实施前必须补齐的执行manifest

本责任账本没有捏造fixture、参数或实际测试结果。QA-03领取后逐ID填入适用语义类、状态边、材料与身份、故障/设备/模型层、fixtureVersion及hash、输入与oracle、禁止副作用范围、自然前置、首次/重试与证据。族级协作列表不能替代这些字段；不适用必须有可评审理由，缺设施或没有执行保持blocked/not-run。

原48个安全阻断title的逐组解锁任务见QA-02；它们不能与本表无观察数相加。新增248个无观察模板需要逐项决定safe-production / isolated / device / dependency-blocked及执行顺序，当前不统称全部阻断。每个族所有适用参数完成后才可关闭对应规范；已有窄分支通过可保留，不能据此升级fullyAccepted。

