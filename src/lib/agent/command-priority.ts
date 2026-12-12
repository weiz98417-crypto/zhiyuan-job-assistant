import type { AgentTaskType } from "@/lib/agent/task-contract";
import type { TaskWriteDomain } from "@/lib/agent/task-operation";
import { detectExplicitWriteCommand, isSalaryNegotiationStatement } from "@/lib/agent/write-command";
import { getJobDiscoveryIntent, isInterviewRecordIntent, isOfferReceiptIntent } from "@/lib/agent/task-routing";
import { isResumeDraftSubmitIntent } from "@/lib/agent/resume-save-guard";

/**
 * N-36 / N-39 / N-40：显式命令优先于“当前任务上下文”。
 *
 * 一个会话可能正在面试、正在等待谈薪参数，但用户这一句可能是明确的跨领域命令
 * （提交简历、登记投递、做最终决定、找岗位）。此时把它当成对当前任务的回答，
 * 就会吞掉命令（N-36）或把谈薪参数写成画像（N-39）。
 *
 * 这里只识别“可执行命令”，不识别普通陈述/追问：明确的写命令、带动作框架的
 * 简历/岗位命令、谈薪准备命令。面试回答里提到的“简历”“岗位”“谈薪”不触发。
 */
export interface CommandPriority {
  taskType: AgentTaskType;
  kind: string;
  audit: string;
  /** 句子是明确指令（而不是叙述/假设/回答）。 */
  explicit: boolean;
  /** 命令自带的写入范围；空表示按任务类型默认操作。 */
  writeScope?: TaskWriteDomain[];
  toolName?: string;
  /** 服务端按原文冻结的工具参数。 */
  args?: Record<string, unknown>;
}

const COMMAND_START = /^(?:请|帮我|麻烦|先|现在|那|就|把|将|给我|提交|保存|收藏|登记|记录|更新|改|修改|删|删除|导出|下载|搜索|搜|找|扫描|评估|分析|只保存|记住|准备|整理|生成|写|做)/;
const NARRATIVE = /^(?:我|我们|我的|咱)|(?:我(?:会|要|想|打算|已经|当时|之前|觉得|认为)|如果|假设|因为|所以|当时|曾经|平时|通常)/;
const RESUME_COMMAND = /(?:提交|保存|应用|写入|更新|修改|改|优化|生成|导出|润色|重写|调整|补充).{0,12}(?:简历|履历|resume|cv)|(?:简历|履历|resume|cv).{0,12}(?:提交|保存|应用|写入|更新|修改|改|优化|生成|导出|润色|重写|调整|补充)/i;
const NEGOTIATION = /(?:谈薪|薪资谈判|薪酬谈判|涨薪|加薪|谈判策略|谈\s*offer|offer\s*谈判|offer\s*条件)/i;
const APPLICATION_COMMAND_KINDS = new Set([
  "track_application",
  "update_application_status",
  "manage_application_lifecycle",
  "application_note",
]);

export function detectCommandPriority(content: string): CommandPriority | null {
  const text = content.trim();
  if (!text) return null;

  // 1. 明确的投递/备注/状态命令（含“接受 #7、放弃 #8”式最终决定）。
  const write = detectExplicitWriteCommand(text);
  if (write) {
    if (write.kind === "save_reference_resume") {
      return { taskType: "reference_resume_save", kind: write.kind, audit: `command:${write.kind}`, explicit: true, writeScope: write.writeScope, toolName: write.toolName, args: write.args };
    }
    if (write.kind === "save_jd") {
      return { taskType: "general_chat", kind: write.kind, audit: "command:save_jd", explicit: true, writeScope: write.writeScope, toolName: write.toolName, args: write.args };
    }
    if (write.kind === "save_profile") {
      const explicitProfileSave = /(?:记住|保存|写入|记录|记到|记在|存|加到|更新).{0,8}(?:画像|profile)|(?:画像|profile).{0,8}(?:保存|写入|记录|更新)/i.test(text);
      if (explicitProfileSave) {
        return { taskType: "profile_update", kind: write.kind, audit: "command:save_profile", explicit: true, writeScope: write.writeScope, toolName: write.toolName, args: write.args };
      }
    } else if (APPLICATION_COMMAND_KINDS.has(write.kind)) {
      return { taskType: "general_chat", kind: write.kind, audit: `command:${write.kind}`, explicit: true, writeScope: write.writeScope, toolName: write.toolName, args: write.args };
    }
  }

  const commandFramed = COMMAND_START.test(text) && !NARRATIVE.test(text);

  // 收到 Offer 是跨领域命令：即使当前还有面试上下文，也应进入 Offer 评估。
  if (isOfferReceiptIntent(text)) {
    return { taskType: "offer_evaluation", kind: "offer_receipt", audit: "command:offer_receipt", explicit: true };
  }

  // 2. 谈薪语境优先于画像采集（N-39）。
  if (NEGOTIATION.test(text) && (commandFramed || isSalaryNegotiationStatement(text) && !NARRATIVE.test(text))) {
    return { taskType: "offer_evaluation", kind: "salary_negotiation", audit: "command:salary_negotiation", explicit: true };
  }

  // 3. 简历提交/修改命令。
  if (isResumeDraftSubmitIntent(text) || (RESUME_COMMAND.test(text) && commandFramed)) {
    return { taskType: "resume_edit", kind: "resume_write", audit: "command:resume_write", explicit: commandFramed };
  }

  // 4. 发现/扫描岗位命令。
  if (getJobDiscoveryIntent(text).intent) {
    return { taskType: "job_search", kind: "job_discovery", audit: "command:job_discovery", explicit: commandFramed };
  }

  return null;
}

/**
 * 面试 shortcut 之前的命令仲裁：只有明确指令才抢走这一轮。
 * 面试回答（叙述句、经历描述、假设句）仍然交给确定性面试轮处理——
 * 例如“我会把反馈记录到投递 #18 的备注里”是回答，不是命令。
 */
export function shouldPreemptInterviewTurn(content: string): CommandPriority | null {
  const text = content.trim();
  if (isOfferReceiptIntent(text)) {
    return { taskType: "offer_evaluation", kind: "offer_receipt", audit: "command:offer_receipt", explicit: true };
  }
  const commandFramed = COMMAND_START.test(text) && !NARRATIVE.test(text);
  // F2：真实面试反馈/轮次的写入是面试任务自己的写命令，不是“换任务”，
  // 因此不切换契约；由 shouldBypassInterviewShortcut 跳过确定性回答轮。
  if (commandFramed && isInterviewRecordIntent(text)) return null;
  const priority = detectCommandPriority(content);
  if (!priority || priority.taskType === "interview_coaching") return null;
  const decisionCommand = /^我(?:决定|确认|已经决定)/.test(text);
  if (!commandFramed && !decisionCommand) return null;
  return priority;
}

/**
 * 面试 shortcut 之前是否要跳过“确定性回答轮”。
 * - 跨领域命令：切到别的任务，跳过；
 * - 真实面试反馈/轮次写入：任务仍是面试，但要交给 agent 的工具链，而不是当成回答。
 */
export function shouldBypassInterviewShortcut(content: string): CommandPriority | null {
  const text = content.trim();
  const commandFramed = COMMAND_START.test(text) && !NARRATIVE.test(text);
  if (commandFramed && isInterviewRecordIntent(text)) {
    return { taskType: "interview_coaching", kind: "interview_record", audit: "command:interview_record", explicit: true };
  }
  return shouldPreemptInterviewTurn(content);
}
