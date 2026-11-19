export type ReleaseNote = {
  version: string;
  stage: "production" | "development";
  summary: string;
  sections: {
    title: string;
    changes: { title?: string; description: string }[];
  }[];
  caveat?: string;
};

export const releaseNotes: ReleaseNote[] = [
  {
    version: "0.15.5",
    stage: "production",
    summary: "联网搜索接入 DeepSeek 实时搜索；定位事实核验单次异常不再导致整轮失败。",
    sections: [
      {
        title: "联网搜索",
        changes: [
          { title: "web_search 改用 DeepSeek Search API", description: "复用现有 DeepSeek Key 调用 /v1/tools/search，结果包含来源站点、发布日期与权威度；与 AI 知识库、维基百科并行汇总，单路失败不中断搜索。" },
          { title: "移除失效的 SerpAPI 默认依赖", description: "SerpAPI MCP npm 包已不存在（404），不再作为默认搜索来源；研究任务首次具备带日期的真实市场证据。" },
        ],
      },
      {
        title: "定位可靠性（OBS-007）",
        changes: [
          { title: "核验器单次异常自动重试", description: "final verifier 出现 invalid_response 或超时后自动重试一次，不再因单次异常让整轮定位回复失败；连续两次失败仍拒绝未核对内容。" },
        ],
      },
      {
        title: "运行与测试",
        changes: [
          { description: "新增 DeepSeek 搜索聚合与核验重试回归；全量测试、tsc、eslint 校验通过。" },
        ],
      },
    ],
    caveat: "无数据库变更；上线后复测 LF-10/LF-12（真实搜索证据）与 LF-06（定位回复）。",
  },
  {
    version: "0.15.4",
    stage: "production",
    summary: "委托研究工具执行窗口延长：研究子任务不再被 30 秒父工具上限取消。",
    sections: [
      {
        title: "委托研究",
        changes: [
          { title: "研究委派不再被 30 秒父工具上限截断", description: "delegate_research 的工具执行 deadline 从 30 秒放宽到 90 秒，覆盖子研究 60 秒超时与父任务 75 秒等待。" },
        ],
      },
      {
        title: "运行与测试",
        changes: [
          { description: "新增研究委派 capability 回归；全量测试与生产 LF-10 复测随后确认。" },
        ],
      },
    ],
    caveat: "本次无数据库变更；上线后复测 LF-10 市场研究（需外部搜索可用）。",
  },
  {
    version: "0.15.3",
    stage: "production",
    summary: "委托研究可靠性修复：单次可恢复搜索失败不再中止研究，延长超时并保留真实失败原因。",
    sections: [
      {
        title: "委托研究",
        changes: [
          { title: "单次搜索失败不再中止研究", description: "可恢复的 web_search 失败会交给模型重试或收窄查询，最多容忍 3 次；只有不可恢复失败才终止子任务。" },
          { title: "研究超时与等待对齐", description: "子研究超时 15 秒→60 秒，父任务等待 20 秒→75 秒；失败时保留最近工具错误，不再笼统写成「取消或超时」。" },
        ],
      },
      {
        title: "运行与测试",
        changes: [
          { description: "新增可恢复 web_search 失败后研究子 Run 仍成功的回归；全量 3205 通过 / 333 跳过 / 0 失败。" },
        ],
      },
    ],
    caveat: "本次无数据库变更；上线后建议复测 LF-10 市场研究（需外部搜索可用）。",
  },
  {
    version: "0.15.2",
    stage: "production",
    summary: "生命周期执行阻断修复：定位保存与路由稳定、失败回执可恢复，grounding 与上下文不再误判。",
    sections: [
      {
        title: "定位与任务路由",
        changes: [
          { title: "未保存声明不再覆盖实质回复", description: "「没有保存/暂不保存」等分句被移除，保留实质问题与下一问；真实的「已保存」谎言仍会改写为诚实提示。" },
          { title: "定位回答不再误切面试教练", description: "持久化的定位任务作为任务锁，冲突意图不会切走当前定位；未请求的「改进示范」不再出现在定位对话。" },
          { title: "面试示范标明事实边界", description: "用户主动要示例时标注「示例（虚构，仅演示表达）」，不把示范内容写成用户经历或回答。" },
        ],
      },
      {
        title: "失败恢复与上下文",
        changes: [
          { title: "失败有可读回执", description: "本轮失败会显示安全原因与重试入口，刷新后仍可见；原始工具/供应商信息不外泄。" },
          { title: "「不用保存资料」不再清空读取范围", description: "修正读范围解析把「不用」误判为「不 + 用」的问题；定位场次与已答内容正常进入上下文。" },
          { title: "失败后下一轮保留已答原话", description: "下一轮直接基于已持久化的上一轮回答继续提问，不再要求重贴整段经历。" },
          { title: "自然语言可授权专家研究", description: "「请相关业务专家研究…」等自然请求可授权只读研究委派；被拒的委派不会在下一轮自动重试，纠错轮正常处理。" },
        ],
      },
      {
        title: "运行与测试",
        changes: [
          { description: "全量测试 3197 通过 / 333 跳过（1 个已知并行抖动单跑通过）；tsc 0，eslint 0 error。" },
        ],
      },
    ],
    caveat: "本次无新增数据库列；上线后请复核定位连续问答、失败回执与刷新恢复。",
  },
  {
    version: "0.15.1",
    stage: "production",
    summary: "生产 E2E 阻断修复：定位可保存、面试可结束、记忆确认可用，写入意图与审批/已评估口径收口。",
    sections: [
      {
        title: "定位与任务续传",
        changes: [
          { title: "定位保存不再被首句禁写卡死", description: "「先不要保存/不要直接写入」按延迟写处理，明确「确认保存」「确认并交接画像更新」「应用/回滚/废弃简历修改提案」可解除；真正的全禁与域禁保持不变。" },
          { title: "定位场次不再依赖模型调用 start", description: "定位任务确定后由服务端从当前对话轮自动建立场次边界；stage_prompt 等同 start，重置边界丢失时仍 fail-closed。" },
          { title: "面试可以在聊天里结束", description: "结束/暂停等控制词保留在当前面试任务内，不再被当作新任务拒绝；结束后正常生成复盘。" },
          { title: "续传拒绝有可读原因", description: "任务切换被拒绝时，聊天展示服务端的安全原因与下一步提示，不再只显示「消息发送失败」。" },
        ],
      },
      {
        title: "记忆",
        changes: [
          { title: "确认记忆不再报 500", description: "没有显式分区配置的用户按默认 MemCube 权限读写，确认候选可以正常生效并读回。" },
          { title: "「请记住」不再产生重复候选", description: "同一主语+谓词下的 pending 候选按最新措辞刷新，不再因标点/措辞差异生成两批；拒信等多角色候选不受影响。" },
          { title: "写入状态与失败回执更诚实", description: "成功但无需读回的写入标记为 applied；回答失败但已有候选/草稿生效时，提示先核对再重试，不自动重放。" },
        ],
      },
      {
        title: "简历提案与审批",
        changes: [
          { title: "审批门列出被标记内容", description: "advisory 提案的审批门折叠展示判官标记的「无材料依据」条目，应用前可逐条核对；该展示不改变审批作用域。" },
          { title: "审批结果有完成态", description: "工具成功后审批卡落到「已完成」，失败时显示原因与安全重试入口；定位审阅的版本校验不再因 JSONB 键序误报。" },
          { title: "「优化工作经历」能生成提案", description: "未出现「简历」二字也会路由到简历修改提案流程；先确认再写入的措辞只允许提案，应用仍需明确批准。" },
        ],
      },
      {
        title: "Offer、JD 与求职数据",
        changes: [
          { title: "「正式直聘」正确识别", description: "用工形式补「正式直聘/直聘/正式录用」，并优先采用结构化参数；其他福利只保留明确福利句，不再把整段 Offer 原文写入。" },
          { title: "JD 评估复用已保存记录", description: "按来源链接或规范化正文复用已有 JD 并刷新报告关联，避免同一岗位重复入库。" },
          { title: "对话内可更新投递", description: "显式「标记为已投递/已回复/面试、更新投递状态」可在对话内完成并读回校验；投递卡片显示公司、岗位与事件号。" },
          { title: "「已评估」口径明确", description: "首页改为「已评估报告」按报告数统计；分析页保留「当前阶段」口径并说明差异，显示累计评估报告数。" },
          { title: "扫描完成态与面试评分一致", description: "刷新 /discover 后保留扫描完成摘要；进行中的面试记录不再显示部分平均分；已在追踪的报告显示「已在追踪中」。" },
        ],
      },
      {
        title: "运行与测试",
        changes: [
          { description: "新增意图、定位、记忆、审批、Offer、JD 复用与 UI 投影回归；全量测试 3158 通过 / 333 跳过 / 0 失败。" },
          { description: "DB 集成测试超时调整为 30 秒，消除全量并行下的偶发超时；顶层安全白名单字段不再被误裁。" },
        ],
      },
    ],
    caveat: "本次无新增数据库列；上线后请复核定位保存、面试结束、/memory 确认、简历提案审批门、Offer 直聘解析与首页/分析页口径。历史测试数据（重复 JD、旧 Offer 记录）不在本次自动修复范围内。",
  },
  {
    version: "0.15.0",
    stage: "production",
    summary: "事实门与定位治理收口：编造判定降级为待确认、复盘与失败可读、Offer/扫描口径统一，并把「请记住」与设置画像接回服务端。",
    sections: [
      {
        title: "简历、定位与审批",
        changes: [
          { description: "简历优化的编造/不实判定改为「仅供参考」待确认提案，不再整段丢弃；数字溯源硬门保持零容忍，应用前逐条列明疑点。" },
          { description: "职业定位以场次边界隔离历史对话，开始/重置/恢复均有读回校验；定位确认后保存画像，历史定位可一键恢复。" },
          { description: "简历修改提案卡会回填最新状态，历史卡自动失效并禁用操作，避免对已应用/已废弃提案重复操作。" },
          { description: "审批通过后若执行失败，审批卡显示失败原因与安全重试入口；可能已生效的写入只提示核对，不自动重试。" },
          { description: "JD 完整评估中断后按来源哈希读回报告与 JD 记录，能核对则恢复；无法重建的材料保持未知，不谎报成功。" },
        ],
      },
      {
        title: "面试与复盘",
        changes: [
          { description: "支持用自然语言结束面试；中途结束会明确披露未评分题数，平均分不再被误读为覆盖全部回答。" },
          { description: "复盘卡只展示三态判定与主要缺口前两条，完整复盘（每题证据、表现判定与回答结构）按需展开。" },
          { description: "回看区明确标注进行中/已暂停/已中止会话，未完成会话不再显示完成态评分。" },
        ],
      },
      {
        title: "求职数据、Offer 与扫描",
        changes: [
          { description: "首页「Offer 记录」与数据分析页「收到 Offer」的口径差异会在两处说明，避免同屏数字互相矛盾。" },
          { description: "Offer 详情的聘用形式、加班情况与保底改为中文展示，缺值统一为「未明确」，不再直显原始枚举。" },
          { description: "扫描来源记录真实的开始时间与耗时，超时来源可审计；进度条公司名使用省略号并保留完整提示。" },
        ],
      },
      {
        title: "设置与运行可靠性",
        changes: [
          { description: "设置页画像与薪资/城市同步到服务端并读回校验；首屏不再等待网络，慢请求不会卡住整页。" },
          { description: "「请记住」写入待确认记忆候选，并在后台 Worker 模式下正确暴露，不再被工具白名单隐藏。" },
          { description: "失败原因按「可能已生效 / 安全策略拦截 / 缺信息 / 系统失败」分类展示，全量测试恢复为 0 失败。" },
        ],
      },
    ],
    caveat: "本次数据库仅补充可重复执行的加列检查，不改写既有数据；切换后需复核 web/worker 启动、首页、Agent 会话与关键写入读写回。",
  },
  {
    version: "0.14.0",
    stage: "production",
    summary: "求职工作流与 Agent 可靠性升级：统一 PostgreSQL 存储，强化事实来源、授权、跨轮上下文及专家协作。",
    sections: [
      {
        title: "对话与专家协作",
        changes: [
          { description: "跨目标交接先展示确认卡，再创建独立任务；材料来源、读取范围和工具权限贯穿交接，撤回授权后停止使用旧材料。" },
          { description: "研究委派保留父子任务与结果来源，修复接管后的取消边界；观察端断线不取消正在执行的任务。" },
          { description: "改进长对话输入栏、草稿、附件及错误恢复，保留刷新后的上下文和材料用途。" },
        ],
      },
      {
        title: "求职业务与事实核验",
        changes: [
          { description: "投递详情中的谈薪与 HR 问询读取精确申请和关联材料，直接交付只读建议，不要求重复提交已有信息。" },
          { description: "强化简历、JD、面试、Offer 与职业定位的来源绑定、审批及写入读回；缺失待遇保留未知，估算明确假设。" },
          { description: "完善岗位搜索条件、扫描结果、投递轮次、提醒、Offer 对比和统计口径，避免状态或结果相互混淆。" },
        ],
      },
      {
        title: "存储、账号与运行稳定性",
        changes: [
          { description: "服务端统一使用 PostgreSQL，移除旧 SQLite/Turso 运行和同步路径；旧浏览器无归属数据继续隔离保留。" },
          { description: "加强账号切换、记忆确认与纠正、导入回执及语音录制播放边界，修复 Next.js 路由类型签名以恢复生产构建。" },
        ],
      },
    ],
    caveat: "发布验收记录分别列出通过、失败与未执行项；故障注入保留在隔离环境，历史真实用户数据按清单确认后处理。",
  },
  {
    version: "0.13.3",
    stage: "production",
    summary: "对话、面试与个人记忆稳定性修复：保留上下文和事实来源，明确授权与未知条件。",
    sections: [
      {
        title: "对话与 Agent 协作",
        changes: [
          { description: "任务恢复后保留已消费的用户补充、图片用途和禁止写入要求，避免重复追加输入或把“仅整理”误变成保存操作。" },
          { description: "会话加载或切换完成后才允许发送，避免消息与回复失去会话关联；加载失败提供明确提示和重试。" },
          { description: "专家交接保留原目标、材料来源与工具权限；研究委派需要明确执行指令，引用或解释指令不会触发委派。" },
        ],
      },
      {
        title: "面试与职业定位",
        changes: [
          { description: "面试的格式指令与正式答案分别处理；补充材料、重新开始及切换 JD/简历保留场次边界和核验要求。" },
          { description: "面试评分引用必须来自当前回答原文；无效分数或缺少有效证据时显示未评分，不伪造零分。" },
          { description: "职业定位区分用户陈述、学习计划、示例和推断，展示简短来源与可展开证据，确认保存后核验读回。" },
        ],
      },
      {
        title: "账号与个人记忆",
        changes: [
          { description: "按账号隔离浏览器资料和迟到响应；无归属的旧缓存保留在隔离区，可核验归属的旧简历支持恢复和撤销。" },
          { description: "薪资底线等敏感记忆需要明确用途确认，取消不写入；已清除、错账号或错分区的来源不会继续出现在记忆列表与召回中。" },
          { description: "个人记忆页面区分加载、空列表与服务不可用，失败时提供重试；记忆限制会传递到对话上下文。" },
          { description: "自动信息采集核验实际对话来源；禁止保存、仅当前对话使用和虚构示例不会作为个人资料写入，后续轮次继续遵守限制。" },
        ],
      },
      {
        title: "Offer 条件与数据写入",
        changes: [
          { description: "未提供的奖金、社保、公积金和试用期条件保持未知，明确零值仍保留；确定现金、非保证奖金与计算假设分别展示。" },
          { description: "导入回执区分新增、重复与非法数据；无效状态、薪资负值和范围倒置不会用默认值掩盖，失败写入保留事务回滚。" },
        ],
      },
    ],
    caveat: "本版本发布已验证的分批修复。67 项问题及完整 392 项外部验收仍在继续；历史真实用户记录保留原始证据，按清单确认后处理。",
  },
  {
    version: "0.13.2",
    stage: "production",
    summary: "今日手账首页视觉升级：让求职进展更像一张有方向的行动地图。",
    sections: [
      {
        title: "视觉舞台",
        changes: [
          { description: "纸鸢主视觉成为今日焦点的深色舞台，悬浮的开始与完成手账卡把三张美术资源串成一段行动叙事。" },
          { description: "保留纸鸢朱砂品牌色，同时加强明暗、层次、阴影和动效，让首屏从信息卡片变成有记忆点的入口。" },
        ],
      },
      {
        title: "机会旅程",
        changes: [
          { description: "机会进展改为横向旅程地图，用节点、连线和完成标记表达阶段关系，移除低信息量的圆角进度条。" },
          { description: "旅程地图继续使用真实阶段数量，不引入虚构转化率，并保留直达投递追踪的入口。" },
        ],
      },
    ],
  },
  {
    version: "0.13.1",
    stage: "production",
    summary: "今日手账首页升级：把求职数据整理成可执行的今日行动台。",
    sections: [
      {
        title: "首页体验",
        changes: [
          { description: "新增今日焦点主舞台、行动队列、求职进展摘要和阶段路径，打开首页即可知道下一步做什么。" },
          { description: "面试、跟进和已评估未投递的事项按优先级集中展示，避免重复统计已发现与已评估岗位。" },
          { description: "加入纸鸢视觉资源、微动效，以及加载、错误、空态和移动端布局，首页在不同状态下都保持可用。" },
        ],
      },
      {
        title: "数据与稳定性",
        changes: [
          { description: "首页数据计算收敛到独立的 dashboard 领域逻辑，并补充覆盖关键排序与阶段统计的测试。" },
          { description: "新闻内容降级为后部外部风向，首页主路径优先服务当天的求职行动。" },
        ],
      },
    ],
  },
  {
    version: "0.13.0",
    stage: "production",
    summary: "10 月能力升级：语音面试、可信度门禁、题库与薪资基准、岗位精选和 Agent 运行可观测性。",
    sections: [
      {
        title: "语音面试",
        changes: [
          { description: "面试教练支持按住说话、MiMo ASR 转写和 MiMo TTS 逐句朗读，语音模式可在所有 Agent 会话中使用。" },
          { description: "语音密钥仅由服务端读取，前端不暴露供应商凭据；播放中可停止，录音和播放状态相互独立。" },
        ],
      },
      {
        title: "可信度与评估",
        changes: [
          { description: "简历生成增加事实来源和忠实度门禁，ATS 与 PDF 视觉检查纳入发布前验证。" },
          { description: "面试评分显示证据引用和三态结论，题库、薪资来源和岗位精选结果保留可追溯依据。" },
        ],
      },
      {
        title: "运行体验",
        changes: [
          { description: "统一工作台原语和浮层，补齐 Agent 调用追踪、token 成本、浏览器工具治理与 MCP 重连。" },
          { description: "导出链路和依赖完成收敛，保留生产门禁、数据库迁移和 Worker 发布前检查。" },
        ],
      },
    ],
  },
  {
    version: "0.12.2",
    stage: "production",
    summary: "9 月 30 日补丁：执行态布局、对话可读性、简历草稿完成条件和记忆回写修复。",
    sections: [
      {
        title: "执行态布局",
        changes: [
          { description: "修复窄屏工作台横向错排：移动顶部栏改为占满宽度，正文不再被挤到右侧并留下半屏空白。" },
          { description: "阶段进度、Agent 交接标签和暂停/取消控制在小屏自动换行，桌面双栏旅程栏保持不变。" },
        ],
      },
      {
        title: "对话可读性",
        changes: [
          { description: "助手回复增加低透明度暖色纸张层、细边界和轻阴影，保留品牌底图层次并提升正文对比度。" },
          { description: "新增窄屏执行态与底图对比度回归 eval，避免布局和可读性问题再次回退。" },
        ],
      },
      {
        title: "任务完成与记忆",
        changes: [
          { description: "明确只生成简历建议或草稿时，以草稿持久化和读回为完成条件，不再要求批准、应用或新增简历版本；应用修改仍需要用户批准。" },
          { description: "任务未完成时使用清晰的中文提示，不再把内部英文判据直接展示给用户。" },
          { description: "修复记忆清除抑制查询的 PostgreSQL bigint/text 类型冲突，避免 JD 分析后的记忆回写报错。" },
          { description: "新增生产事故 eval、只读 Event/Checkpoint 投影核验和测试数据清理证据；候选版本验收结果以实际生产测试报告为准。" },
        ],
      },
    ],
  },
  {
    version: "0.12.1",
    stage: "production",
    summary: "9 月 29 日补丁：品牌上线与生产对话稳定性修复。",
    sections: [
      {
        title: "品牌与登录",
        changes: [
          { description: "可见品牌统一为“纸鸢 Agent”，登录页与工作台接入透明 Logo、品牌色与深色变体。" },
          { description: "本地登录兼容 localhost、127.0.0.1 和 ::1 的回环来源；生产环境继续严格匹配 APP_ORIGIN。" },
          { description: "线上 release 与 Git 提交重新对齐，登录页品牌资源、Web 和 Agent Worker 一起更新。" },
          { description: "发布前增加同源与跨源登录验收，避免合法登录再次显示“Request origin is not allowed”。" },
        ],
      },
      {
        title: "对话修复",
        changes: [
          { description: "修复对话消息对账：一次发送只显示一个用户气泡，真实的连续两次发送仍分别保留。" },
          { description: "修复普通对话无回复：Worker 继承共享模型配置，失败或无正文时给出明确提示。" },
        ],
      },
      {
        title: "版本记录",
        changes: [
          { description: "版本更新页可选择历史版本，查看该版本的详细记录；刷新或使用浏览器前进、后退时保留选择。" },
          { description: "开发整合阶段与资料不完整的旧版本分别标明，避免把未发布内容或未经核实的变更当成生产发布。" },
        ],
      },
    ],
  },
  {
    version: "0.12.0",
    stage: "production",
    summary: "双面板工作台与 Agent 任务轨道，以及 0.12.0 期间的后续修复。",
    sections: [
      {
        title: "0.12.0 后续修复",
        changes: [
          { description: "Agent 的普通对话回复会显示在当前会话，重开历史会话也能读回已保存的回复和图片。" },
          { description: "已保存简历中的工作经历与项目经历可准确分栏，后续导入会保留原文并检查内容完整性。" },
          { description: "历史评估中超出 5 分制的分数标为“待复核”，不再参与推荐、画像和导出；新评估拒绝无效分数。" },
          { description: "画像分数限制在有效范围，旧的异常数值不再作为当前竞争力展示。" },
          { description: "扫描岗位只保存真实 JD 正文；遇到招聘网站的人机验证时明确提示补录，不再把验证页当职位描述。" },
          { description: "登录页左右区域过渡更柔和，首页标题、状态菜单与卡片的层级和遮挡问题已调整。" },
          { description: "版本更新页收紧排版，并列出可核实的历史生产版本。" },
        ],
      },
      {
        title: "首次发布",
        changes: [
          {
            title: "全新界面：纸鸢配色与双面板",
            description: "界面换上纸鸢朱砂新配色；报告和证据材料移入独立的“分析台”面板，聊天界面保持清爽；左侧旅程栏展示求职任务进度。",
          },
          {
            title: "任务响应更快、更透明",
            description: "发出任务后立即开始执行并给出回执；理解、执行、核对和输出阶段都有进度提示，委派与交接以卡片形式可见。",
          },
          {
            title: "对话记录不再闪烁或错乱",
            description: "点击历史会话后立即展示对应内容，后台刷新只更新当前选中的对话；快速切换也不会把其他对话的消息混进来。",
          },
          {
            title: "简历工作与项目经历分栏",
            description: "新导入简历区分工作职责和项目段落；已保存的简历可先预览分栏并撤销，核对无误后再保存。",
          },
          {
            title: "工作台卡片与文字更清晰",
            description: "各页面改用暖色半透明卡片、细边框与柔和阴影；JD 管理的标题、说明和正文增加底衬与对比度。",
          },
          {
            title: "输入与滚动体验升级",
            description: "输入框随内容自动伸缩，Enter 发送、Shift+Enter 换行，支持粘贴截图；长对话自动停留在最新消息，向上翻阅时不会被强行拉回底部。",
          },
          {
            title: "高风险操作统一审批卡",
            description: "写入画像、保存简历等敏感操作显示统一的批准或拒绝卡片，处理结果和历史状态清晰可见。",
          },
        ],
      },
    ],
  },
  {
    version: "0.11.0",
    stage: "development",
    summary: "Agent 连贯性与双面画布的开发整合阶段。",
    sections: [
      {
        title: "开发整合记录",
        changes: [
          { description: "Run 准入改为确定性入口，意图识别成为 Worker 的首个步骤。" },
          { description: "Worker 成为对话记录的唯一写入者，统一 Agent 事件词汇和任务状态。" },
          { description: "聊天界面接入 assistant-ui，逐步落地双面画布、旅程栏和审批卡。" },
        ],
      },
    ],
    caveat: "该阶段未作为独立生产版本发布，以上为 Git 中可核实的开发整合内容。",
  },
  {
    version: "0.10.8",
    stage: "development",
    summary: "基于 dev 的 Agent 运行时与 0.10.7 行为整合。",
    sections: [
      {
        title: "开发整合记录",
        changes: [
          { description: "以 Worker 作为 Agent 生产执行路径，保留回执、requestId 幂等、截图诊断和 JD 匹配范围约束。" },
          { description: "增加兼容的 JD 匹配与 M5 记忆 schema、迁移前检查和备份门禁。" },
        ],
      },
    ],
    caveat: "该阶段未作为独立生产版本发布，以上为 Git 中可核实的开发整合内容。",
  },
  {
    version: "0.10.7",
    stage: "production",
    summary: "0.12.0 之前的生产版本，改进 Agent 稳定性与 JD 匹配。",
    sections: [
      {
        title: "主要更新",
        changes: [
          { description: "回答、JD 和简历识图及岗位页提取统一使用 deepseek-flash，长图分段识别。" },
          { description: "简历截图或 PDF 无对应 JD 时也可评估内容、结构和可读性。" },
          { description: "消息确认超时后核实送达状态，切换会话时隔离任务，发送失败时保留输入。" },
          { description: "JD 不匹配简历的明确要求对同一份 JD 持续生效，换 JD 时恢复默认。" },
          { description: "增加版本更新入口，优化对话滚动、历史栏和任务停止操作。" },
        ],
      },
    ],
  },
  {
    version: "0.10.6",
    stage: "production",
    summary: "已核实的较早生产版本。",
    sections: [
      {
        title: "已核实信息",
        changes: [
          { description: "历史生产检查确认当时的 Web 与 Agent Worker 在线，Agent 主循环及图片识别使用 deepseek-flash。" },
        ],
      },
    ],
    caveat: "此版本的逐项更新记录尚未找到可靠来源，暂不补写未经核实的变更。",
  },
];
