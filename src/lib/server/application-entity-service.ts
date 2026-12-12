import type { PoolClient } from "pg";
import { withPostgresClient } from "@/lib/postgres";
import { applicationInteger, ApplicationInputError } from "@/lib/application-validation";
import { normalizeApplicationStatus } from "@/lib/application-status";
import { companyNameKey } from "@/lib/company-name-key";

async function lockApplication(client: PoolClient, userId: string, id: number) {
  await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
  const app = (await client.query("SELECT * FROM applications WHERE user_id=$1 AND id=$2 FOR UPDATE", [userId, id])).rows[0];
  if (!app) throw new ApplicationInputError("投递记录不存在", 404);
  return { ...app, status: normalizeApplicationStatus(app.status) };
}

function text(value: unknown, label: string, max = 2000): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max) throw new ApplicationInputError(`${label}无效`);
  return value.trim();
}
function timestamp(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw new ApplicationInputError("时间必须包含有效日期、时间和时区");
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) !== value.slice(0, 10)) throw new ApplicationInputError("日期无效");
  return new Date(value).toISOString();
}
async function readEntities(client: PoolClient, userId: string, ids: number[]) {
  const interviews = (await client.query("SELECT * FROM application_interviews WHERE user_id=$1 AND application_id=ANY($2::bigint[]) ORDER BY application_id,round", [userId, ids])).rows;
  const reminders = (await client.query("SELECT * FROM application_reminders WHERE user_id=$1 AND application_id=ANY($2::bigint[]) ORDER BY due_at,id", [userId, ids])).rows;
  return ids.map((id) => ({
    id,
    interviews: interviews.filter((row) => Number(row.application_id) === id).map((row) => ({ id: Number(row.id), round: row.round, totalRounds: row.total_rounds ?? undefined, date: new Date(row.scheduled_at).toISOString(), contact: row.contact, location: row.location, notes: row.notes })),
    reminders: reminders.filter((row) => Number(row.application_id) === id).map((row) => ({ id: Number(row.id), title: row.title, dueAt: new Date(row.due_at).toISOString(), status: row.status })),
  }));
}
async function readApplication(client: PoolClient, userId: string, row: { id: number }) {
  return { ...row, ...(await readEntities(client, userId, [Number(row.id)]))[0], status: normalizeApplicationStatus((row as { status?: string }).status) };
}
export async function withApplicationEntities<T extends { id?: number }>(rows: T[], userId: string) {
  if (!rows.length) return [];
  return withPostgresClient(async (client) => {
    const entities = new Map((await readEntities(client, userId, rows.flatMap((row) => row.id ? [Number(row.id)] : []))).map((entity) => [entity.id, entity]));
    return rows.map((row) => ({ ...row, interviews: entities.get(Number(row.id))?.interviews || [], reminders: entities.get(Number(row.id))?.reminders || [] }));
  });
}
export async function mutateApplicationEntity(userId: string, body: Record<string, unknown>) {
  const id = applicationInteger(body.id, "申请编号");
  if (body.action === "create_reminder" || body.action === "cancel_reminder") return mutateReminder(userId, id, body);
  if (body.action === "add_comparison") return addComparison(
    userId,
    id,
    body.offerId === undefined ? undefined : applicationInteger(body.offerId, "Offer 编号", 2_147_483_647),
  );
  if (body.action !== "save_interview") throw new ApplicationInputError("不支持的投递动作");
  const round = applicationInteger(body.round, "轮次", 50);
  const totalRounds = body.totalRounds === undefined ? null : applicationInteger(body.totalRounds, "总轮次", 50);
  if (totalRounds !== null && totalRounds < round) throw new ApplicationInputError("总轮次不能小于当前轮次");
  const scheduledAt = timestamp(body.scheduledAt);
  const contact = text(body.contact, "联系人", 200), location = text(body.location, "地点", 500), notes = text(body.notes, "备注");
  const interviewId = body.interviewId === undefined ? undefined : applicationInteger(body.interviewId, "面试记录编号");
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const app = await lockApplication(client, userId, id);
      const prior = (await client.query(`SELECT * FROM application_interviews WHERE user_id=$1 AND application_id=$2 AND ${interviewId ? "id=$3" : "round=$3"}`, [userId, id, interviewId || round])).rows[0];
      if (interviewId && !prior) throw new ApplicationInputError("面试记录不存在", 404);
      // F2-04：offer 阶段再新增轮次会与“已接受 offer”冲突；先让用户确认。
      if (!interviewId && app.status === "offer" && body.allowAfterOffer !== true) {
        const maxRound = Number((await client.query(
          "SELECT COALESCE(MAX(round),0) AS max_round FROM application_interviews WHERE user_id=$1 AND application_id=$2",
          [userId, id],
        )).rows[0]?.max_round || 0);
        if (round > maxRound) {
          throw new ApplicationInputError(
            `该投递已是 offer 阶段，再新增第 ${round} 轮会与已接受的 offer 冲突。请确认是否真的还要记录这一轮，确认后我再保存。`,
            409,
            "interview_after_offer",
          );
        }
      }
      // F2-03：轮次时间必须与已有轮次单调一致；冲突时先让用户确认，而不是先写后问。
      if (body.allowOutOfOrder !== true) {
        const others = (await client.query(
          "SELECT round, scheduled_at FROM application_interviews WHERE user_id=$1 AND application_id=$2 AND id<>$3",
          [userId, id, prior?.id ?? -1],
        )).rows as Array<{ round: number; scheduled_at: string }>;
        const currentMs = new Date(scheduledAt).getTime();
        const conflicts = others.filter((row) => {
          const otherMs = new Date(row.scheduled_at).getTime();
          return Number(row.round) < round ? otherMs > currentMs : Number(row.round) > round ? otherMs < currentMs : false;
        });
        if (conflicts.length > 0) {
          const detail = conflicts.map((row) => `第${row.round}轮 ${new Date(row.scheduled_at).toISOString()}`).join("；");
          throw new ApplicationInputError(
            `轮次时间与已有记录冲突：${detail}。请确认哪个时间/轮次是正确的，确认后我再按你给的信息保存。`,
            409,
            "interview_round_conflict",
          );
        }
      }
      // F2-02：同一轮再次记录反馈时追加备注，不覆盖旧反馈；只有显式传 interviewId
      // （编辑既有记录）才允许覆盖 notes。空备注也不会抹掉已有备注。
      const normalizeNote = (value: unknown) => String(value || "").replace(/\s+/g, " ").trim();
      const priorNotes = prior ? String(prior.notes || "") : "";
      const incomingNormalized = normalizeNote(notes);
      const alreadyIncluded = Boolean(incomingNormalized && normalizeNote(priorNotes).includes(incomingNormalized));
      const appendedNotes = Boolean(prior && !interviewId && notes && priorNotes && !alreadyIncluded);
      const effectiveNotes = interviewId
        ? notes
        : !notes
          ? priorNotes
          : !priorNotes
            ? notes
            : alreadyIncluded ? priorNotes : `${priorNotes}\n${notes}`;
      // 同轮追加时，模型常省略联系人/地点/总轮次；空值不能覆盖已有事实。
      const effectiveContact = contact || (prior && !interviewId ? String(prior.contact || "") : "");
      const effectiveLocation = location || (prior && !interviewId ? String(prior.location || "") : "");
      const effectiveTotalRounds = totalRounds === null && prior && !interviewId
        ? (prior.total_rounds === null || prior.total_rounds === undefined ? null : Number(prior.total_rounds))
        : totalRounds;
      const changed = !prior || prior.round !== round || prior.total_rounds !== effectiveTotalRounds || new Date(prior.scheduled_at).toISOString() !== scheduledAt || prior.contact !== effectiveContact || prior.location !== effectiveLocation || prior.notes !== effectiveNotes;
      let entity = prior;
      if (changed) {
        const args = [userId, id, round, effectiveTotalRounds, scheduledAt, effectiveContact, effectiveLocation, effectiveNotes];
        const result = prior
          ? await client.query("UPDATE application_interviews SET round=$3,total_rounds=$4,scheduled_at=$5,contact=$6,location=$7,notes=$8,updated_at=now() WHERE user_id=$1 AND application_id=$2 AND id=$9 RETURNING *", [...args, prior.id])
          : await client.query("INSERT INTO application_interviews(user_id,application_id,round,total_rounds,scheduled_at,contact,location,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *", args);
        entity = result.rows[0];
        if (["evaluated", "applied", "responded"].includes(app.status)) {
          await client.query("UPDATE applications SET status='interview',updated_at=now() WHERE user_id=$1 AND id=$2", [userId, id]);
          await client.query("INSERT INTO application_events(user_id,application_id,event_type,from_status,to_status,note,source) VALUES($1,$2,'status_changed',$3,'interview','保存面试安排','tracker_page')", [userId, id, app.status]);
        }
        await client.query("INSERT INTO application_events(user_id,application_id,event_type,from_status,to_status,note,source,metadata_json) SELECT $1,$2,'interview_saved',$3,status,$4,'tracker_page',$5::jsonb FROM applications WHERE user_id=$1 AND id=$2", [userId, id, app.status, effectiveNotes, JSON.stringify({ interviewId: Number(entity.id), round, appendedNotes })]);
      }
      const saved = (await client.query("SELECT * FROM applications WHERE user_id=$1 AND id=$2", [userId, id])).rows[0];
      const data = await readApplication(client, userId, saved);
      await client.query("COMMIT");
      return { success: true, data, entity: { ...entity, id: Number(entity.id) } };
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505") throw new ApplicationInputError("该轮次已存在，请编辑已有面试记录", 409);
      throw error;
    }
  });
}

export async function listApplicationComparison(userId: string) {
  return withPostgresClient(async (client) => (await client.query(`
    SELECT m.id,m.application_id,m.offer_id,
           COALESCE(a.company,o.company) AS company,
           COALESCE(a.role,o.role) AS role
    FROM offer_comparison_members m
    LEFT JOIN applications a ON a.id=m.application_id AND a.user_id=m.user_id
    LEFT JOIN offers o ON o.id=m.offer_id AND o.user_id=m.user_id
    WHERE m.user_id=$1 ORDER BY m.id
  `, [userId])).rows.map((row) => ({
    id: Number(row.id),
    applicationId: row.application_id === null ? null : Number(row.application_id),
    offerId: row.offer_id === null ? null : Number(row.offer_id),
    company: row.company,
    role: row.role,
  })));
}

function roleKey(value: unknown): string {
  return String(value || "").toLowerCase().replace(/\s+/g, "");
}

async function addComparison(userId: string, id: number, requestedOfferId?: number) {
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const app = await lockApplication(client, userId, id);
      const linked = (await client.query("SELECT id FROM offers WHERE user_id=$1 AND application_id=$2", [userId, id])).rows;
      let offerId: number | null = requestedOfferId && Number.isFinite(requestedOfferId) ? Number(requestedOfferId) : null;
      if (offerId) {
        const explicit = (await client.query("SELECT id FROM offers WHERE user_id=$1 AND id=$2", [userId, offerId])).rows[0];
        if (!explicit) offerId = null;
      }
      if (offerId === null && linked.length) offerId = Number(linked[0].id);
      if (offerId === null) {
        // 公司名去掉法律实体后缀 + 岗位包含匹配；不要用 SQL lower() 精确相等，
        // 否则“星澜网络科技”与“星澜网络科技有限公司”永远对不上。
        const unlinked = (await client.query(
          "SELECT id, company, role FROM offers WHERE user_id=$1 AND application_id IS NULL",
          [userId],
        )).rows as Array<{ id: number; company: string; role: string }>;
        const appCompany = companyNameKey(app.company);
        const appRole = roleKey(app.role);
        const matches = unlinked.filter((row) => (
          companyNameKey(row.company) === appCompany
          && (roleKey(row.role) === appRole || roleKey(row.role).includes(appRole) || appRole.includes(roleKey(row.role)))
        ));
        if (matches.length === 1) offerId = Number(matches[0].id);
      }
      if (offerId !== null) {
        await client.query("UPDATE offers SET application_id=$1 WHERE user_id=$2 AND id=$3 AND application_id IS NULL", [id, userId, offerId]);
      }
      const prior = (await client.query("SELECT * FROM offer_comparison_members WHERE user_id=$1 AND application_id=$2", [userId, id])).rows[0];
      const entity = (await client.query("INSERT INTO offer_comparison_members(user_id,application_id,offer_id) VALUES($1,$2,$3) ON CONFLICT(user_id,application_id) DO UPDATE SET offer_id=COALESCE(offer_comparison_members.offer_id,EXCLUDED.offer_id) RETURNING *", [userId, id, offerId])).rows[0];
      if (!prior) await client.query("INSERT INTO application_events(user_id,application_id,event_type,from_status,to_status,note,source,metadata_json) VALUES($1,$2,'comparison_added',$3,$3,'加入Offer对比','tracker_page',$4::jsonb)", [userId, id, app.status, JSON.stringify({ comparisonMemberId: Number(entity.id), offerId: entity.offer_id })]);
      const data = await readApplication(client, userId, app);
      await client.query("COMMIT");
      return { success: true, data, entity: { ...entity, id: Number(entity.id) } };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}

async function mutateReminder(userId: string, id: number, body: Record<string, unknown>) {
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const app = await lockApplication(client, userId, id);
      let entity, changed = false;
      if (body.action === "cancel_reminder") {
        const reminderId = applicationInteger(body.reminderId, "提醒编号");
        entity = (await client.query("SELECT * FROM application_reminders WHERE user_id=$1 AND application_id=$2 AND id=$3 FOR UPDATE", [userId, id, reminderId])).rows[0];
        if (!entity) throw new ApplicationInputError("提醒不存在", 404);
        if (entity.status === "pending") { entity = (await client.query("UPDATE application_reminders SET status='cancelled' WHERE user_id=$1 AND id=$2 RETURNING *", [userId, reminderId])).rows[0]; changed = true; }
      } else {
        const dueAt = timestamp(body.dueAt), title = text(body.title, "提醒内容", 500), requestId = text(body.requestId, "请求编号", 100);
        if (!title || !requestId) throw new ApplicationInputError("请填写提醒内容和请求编号");
        entity = (await client.query("SELECT * FROM application_reminders WHERE user_id=$1 AND request_id=$2", [userId, requestId])).rows[0];
        if (entity && (Number(entity.application_id) !== id || new Date(entity.due_at).toISOString() !== dueAt || entity.title !== title)) throw new ApplicationInputError("请求编号已用于其他提醒", 409);
        if (!entity) {
          if (Date.parse(dueAt) <= Date.now()) throw new ApplicationInputError("提醒时间必须晚于现在");
          entity = (await client.query("INSERT INTO application_reminders(user_id,application_id,request_id,due_at,title) VALUES($1,$2,$3,$4,$5) RETURNING *", [userId, id, requestId, dueAt, title])).rows[0]; changed = true;
        }
      }
      if (changed) await client.query("INSERT INTO application_events(user_id,application_id,event_type,from_status,to_status,note,source,metadata_json) VALUES($1,$2,$3,$4,$4,$5,'tracker_page',$6::jsonb)", [userId, id, body.action === "create_reminder" ? "reminder_created" : "reminder_cancelled", app.status, entity.title, JSON.stringify({ reminderId: Number(entity.id), dueAt: new Date(entity.due_at).toISOString() })]);
      const data = await readApplication(client, userId, app);
      await client.query("COMMIT");
      return { success: true, data, entity: { ...entity, id: Number(entity.id) } };
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505") throw new ApplicationInputError("请求编号已用于其他提醒", 409);
      throw error;
    }
  });
}

/**
 * F2-05：重复投递合并（一等操作）。
 *
 * 语义（用户确认后执行，可重复调用）：
 * - 面试轮次：目标没有同轮 → 迁移到目标；目标已有同轮 → 把来源备注并入目标同轮备注，
 *   删除来源重复行，避免同一轮出现两条记录；
 * - 提醒与状态事件：全部改挂到目标（pending 提醒因此不会随重复记录作废）；
 * - 来源记录：标记 discarded，并在备注中写明“已合并到 #目标”，保留原备注；
 * - 目标记录：追加一条合并说明事件；重复合并同一对记录是幂等的。
 */
export async function mergeApplication(userId: string, sourceId: number, body: Record<string, unknown>) {
  const targetId = applicationInteger(body.targetId ?? body.into, "目标申请编号");
  if (sourceId === targetId) throw new ApplicationInputError("不能把投递合并到自己");
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const source = await lockApplication(client, userId, sourceId);
      const target = await lockApplication(client, userId, targetId);
      if (target.status === "discarded") throw new ApplicationInputError("目标投递已废弃，请选择仍有效的记录作为合并目标");
      const marker = `已合并到 #${targetId}`;
      if (source.status === "discarded" && String(source.notes || "").includes(marker)) {
        const sourceAfter = await readApplication(client, userId, source);
        const targetAfter = await readApplication(client, userId, target);
        await client.query("COMMIT");
        return { success: true, merged: false, alreadyMerged: true, source: sourceAfter, target: targetAfter };
      }

      const sourceInterviews = (await client.query(
        "SELECT * FROM application_interviews WHERE user_id=$1 AND application_id=$2 ORDER BY round,id",
        [userId, sourceId],
      )).rows;
      const targetInterviews = (await client.query(
        "SELECT * FROM application_interviews WHERE user_id=$1 AND application_id=$2 ORDER BY round,id",
        [userId, targetId],
      )).rows;
      let interviewsMoved = 0, roundsMerged = 0;
      for (const row of sourceInterviews) {
        const sameRound = targetInterviews.find((candidate) => Number(candidate.round) === Number(row.round));
        if (sameRound) {
          const incoming = String(row.notes || "").trim();
          const existingNotes = String(sameRound.notes || "").trim();
          if (incoming && !existingNotes.includes(incoming)) {
            await client.query(
              "UPDATE application_interviews SET notes=$1, updated_at=now() WHERE id=$2",
              [`${existingNotes}${existingNotes ? "\n\n" : ""}${incoming}`, sameRound.id],
            );
            sameRound.notes = incoming;
          }
          await client.query("DELETE FROM application_interviews WHERE id=$1", [row.id]);
          roundsMerged += 1;
        } else {
          await client.query("UPDATE application_interviews SET application_id=$1, updated_at=now() WHERE id=$2", [targetId, row.id]);
          interviewsMoved += 1;
        }
      }
      const reminders = await client.query(
        "UPDATE application_reminders SET application_id=$1 WHERE user_id=$2 AND application_id=$3",
        [targetId, userId, sourceId],
      );
      const events = await client.query(
        "UPDATE application_events SET application_id=$1 WHERE user_id=$2 AND application_id=$3",
        [targetId, userId, sourceId],
      );
      const mergedNote = `${String(source.notes || "").trim()}${source.notes ? "\n" : ""}${marker}（${new Date().toISOString().slice(0, 10)}）`;
      await client.query(
        "UPDATE applications SET status='discarded', notes=$1, updated_at=now() WHERE user_id=$2 AND id=$3",
        [mergedNote, userId, sourceId],
      );
      await client.query(
        `INSERT INTO application_events (user_id,application_id,event_type,note,source)
         VALUES ($1,$2,'merge',$3,'agent')`,
        [userId, sourceId, `合并到 #${targetId}：迁移面试 ${interviewsMoved} 条、合并同轮 ${roundsMerged} 条、提醒 ${reminders.rowCount || 0} 条、事件 ${events.rowCount || 0} 条`],
      );
      await client.query(
        `INSERT INTO application_events (user_id,application_id,event_type,note,source)
         VALUES ($1,$2,'merge',$3,'agent')`,
        [userId, targetId, `已接收重复投递 #${sourceId} 的面试、提醒与事件`],
      );
      const sourceAfter = await readApplication(client, userId, source);
      const targetAfter = await readApplication(client, userId, target);
      await client.query("COMMIT");
      return {
        success: true,
        merged: true,
        source: sourceAfter,
        target: targetAfter,
        migrated: {
          interviewsMoved,
          roundsMerged,
          reminders: reminders.rowCount || 0,
          events: events.rowCount || 0,
        },
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}
