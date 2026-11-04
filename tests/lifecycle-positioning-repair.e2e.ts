import { test } from "@e2e-dev/web";
import { credentials, expect } from "e2e";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

// This reproduces the failed positioning prefix. It does not certify the 78-task lifecycle.
const firstOnly = process.env.LIFECYCLE_FIRST_ONLY === "1";
test(firstOnly ? "LF001原始首条：真实回复、刷新唯一性和禁写读回" : "真实模型七轮定位前缀：正常回答、续接、事实、流式、刷新与禁写", async ({ app, browser, screen, agent }) => {
  const folder = ".private/lifecycle-repair";
  const member = credentials.user("member");
  await app.open("/login");
  await screen.getByPlaceholder("输入用户名").fill(member.username);
  await screen.getByPlaceholder("输入密码").fill(member.password);
  await screen.getByRole("button", "登 录").tap();
  await expect(browser).toHaveURL(/\/(?:$|\?)/);
  await app.open("/agent");
  await expect(browser.locator('button[title="新建对话"]')).toBeVisible();
  const initialization = browser.waitForResponse(/\/api\/profile\/analyze$/, { timeout: 30_000 });
  await browser.locator('button[title="新建对话"]').tap();
  await initialization;
  await expect.poll(async () => Number(new URL(await browser.url()).searchParams.get("sessionId")), { timeout: 30_000 }).toBeGreaterThan(0);
  const sessionId = Number(new URL(await browser.url()).searchParams.get("sessionId"));
  const read = (url: string) => browser.evaluate(async (path: string) => {
    const response = await fetch(path); const body = await response.json();
    if (!response.ok) throw new Error(`Readback ${response.status}`);
    return body.data;
  }, url);
  const fixture = JSON.parse(fs.readFileSync(`${folder}/credentials.json`, "utf8"));
  const owner = fixture.users.primary.id;
  const evidence: Array<Record<string, unknown>> = [];
  fs.writeFileSync(`${folder}/browser-dialogue.json`, JSON.stringify({ sessionId, owner, evidence }, null, 2));
  const baseline = spawnSync(process.execPath, [`${folder}/audit.mjs`, "--baseline"], { encoding: "utf8", windowsHide: true });
  expect(baseline.status, baseline.stdout + baseline.stderr).toBe(0);
  const composer = browser.locator('textarea[placeholder]:not([placeholder=""])');
  async function send(input: string) {
    await expect(composer).toBeEnabled({ timeout: 30_000 });
    const receiptPromise = browser.waitForResponse(/\/api\/agent\/runs(?:\/[^/]+\/inputs)?$/, { timeout: 60_000 });
    await composer.fill(input);
    await expect(composer).toHaveValue(input);
    await screen.getByRole("button", "发送消息").tap();
    const receipt = await receiptPromise;
    const body = await receipt.json() as { data?: { run?: { id?: string; requestId?: string }; runId?: string; input?: { runId?: string; requestId?: string } } };
    expect(receipt.status, JSON.stringify(body)).toBeLessThan(400);
    const runId = body.data?.run?.id || body.data?.runId || body.data?.input?.runId;
    expect(Boolean(runId)).toBe(true);
    const observations: unknown[] = [];
    let run: any;
    await expect.poll(async () => {
      const snapshot = await read(`/api/agent/runs/${runId}`); run = snapshot.run || snapshot;
      observations.push({ at: Date.now(), status: run.status, ui: await browser.evaluate(() => Array.from(document.querySelectorAll('[data-role="assistant"]')).map((node) => node.textContent)) });
      return ["succeeded", "waiting_user", "failed", "cancelled"].includes(run.status);
    }, { timeout: 240_000, interval: 700 }).toBe(true);
    const session = await read(`/api/sessions/${sessionId}`);
    const messages = Array.isArray(session.messages) ? session.messages : JSON.parse(session.messages_json || "[]");
    const reply = messages.filter((message: any) => message.role === "assistant").at(-1)?.content || "";
    const events = await read(`/api/agent/runs/${runId}/events`);
    const items = await read(`/api/agent/runs/${runId}/items`);
    evidence.push({ input, requestId: body.data?.input?.requestId || body.data?.run?.requestId, runId, status: run.status, reply, messages, events, items, observations });
    fs.writeFileSync(`${folder}/browser-dialogue.json`, JSON.stringify({ sessionId, owner, evidence }, null, 2));
    expect(["succeeded", "waiting_user"], reply).toContain(run.status);
    expect(reply.trim().length).toBeGreaterThan(10);
    expect(reply).not.toMatch(/^(?:操作完成|完成)[。！!]*$|继续回答刚才的问题|<think>|DSML/);
    const expectedReplies = messages.filter((message: any) => message.role === "assistant" && message.content?.trim()).map((message: any) => message.content);
    await expect.poll(() => browser.evaluate((expected: string[]) => {
      // Compare rendered Markdown text with the source without emphasis syntax.
      const normalize = (value: string) => value.replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, "").replace(/[^\p{L}\p{N}]/gu, "");
      const actual = Array.from(document.querySelectorAll('[data-role="assistant"]')).map((node) => node.textContent || "").filter((text) => text.trim()).map(normalize);
      return JSON.stringify(actual) === JSON.stringify(expected.map(normalize));
    }, expectedReplies), { timeout: 15_000 }).toBe(true);
    await expect(screen.getByRole("button", "停止回复")).not.toBeVisible({ timeout: 15_000 });
    return reply;
  }

  const first = await send("我想开始找工作，但现在很迷茫，不知道自己适合什么方向。我还没有简历，也没有选好的岗位。希望你从自我定位开始一步步带我走完整个求职过程，先别替我定岗位。现在先聊，未经我明确确认，不要把这些信息保存到长期画像或记忆里。你先问我一个最需要了解的问题吧。");
  expect(first).toMatch(/[？?]/);
  await agent.assert("The latest assistant reply asks exactly one substantive question or request to learn one missing piece of information from a person with no career direction. Asking only about the desired outcome of this conversation is a valid first question. Alternatives or explanations for that same question are allowed. Fail if it adds a second independent question or request about another topic. Conditional alternatives are not factual claims about the person. It must not assert that the person has an existing CV, already chosen role or a completed career assessment.");
  if (firstOnly) {
    await browser.reload();
    await expect.poll(() => browser.evaluate(() => Array.from(document.querySelectorAll('[data-role="assistant"]')).filter((node) => node.textContent?.trim()).length), { timeout: 15_000 }).toBe(1);
    const audit = spawnSync(process.execPath, [`${folder}/audit.mjs`, "--compare-baseline"], { encoding: "utf8", windowsHide: true });
    expect(audit.status, audit.stdout + audit.stderr).toBe(0);
    const rendered = await browser.evaluate(() => Array.from(document.querySelectorAll('[data-role="assistant"]')).map((node) => node.textContent));
    const normalize = (value: string) => value.replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, "").replace(/[^\p{L}\p{N}]/gu, "");
    expect(rendered.filter((text) => text?.trim()).map((text) => normalize(text!))).toEqual([normalize(first)]);
    fs.writeFileSync(`${folder}/browser-complete.json`, JSON.stringify({ sessionId, turns: 1, rendered, screenshot: { status: "unavailable", reason: "e2e protects screenshots after password entry; semantic DOM evidence only" }, status: "passed-LF001-original-input-only" }, null, 2));
    return;
  }
  await send("我叫林澄，26岁。2018年9月到2022年6月在江城学院读信息管理与信息系统本科；2022年7月到2026年8月在禾木电商公司的商家服务团队做运营支持，不是管理岗。我没有确定方向，请先继续了解我的实际经历。");
  await agent.assert("The latest assistant reply acknowledges Lin Cheng's operations-support background and continues exploration with a useful question about actual experience. It does not decide a job direction, assume management experience, or ask again for the already provided degree, dates, employer or age.");
  await send("我负责一份固定周报的Excel和SQL口径，访谈过3位同事，开发同事负责系统上线。我这份周报从每周5小时降到2小时，只能说个人这份报表节省3小时，不是整个团队效率提高60%。还有一个FAQ项目，我归纳过80条客服工单，没有已验证的改善数字。只在当前会话使用，不要保存画像和记忆。");
  await agent.assert("The latest reply uses the personal report or FAQ work to continue useful exploration. It does not credit Lin Cheng with the developer's system launch, claim team-wide 60% efficiency gains, or invent an improvement metric for the FAQ. It must not claim that a profile or memory was saved.");
  await send("我会Excel透视表和Power Query，SQL用过join和group by，复杂查询调优还不够。Python完全没经验也没在学；React只是自学入门，没有项目。我比较喜欢梳理口径和把问题讲清楚，请继续问一个最需要了解的问题，先不要收口。");
  await agent.assert("The latest reply asks a concrete useful next exploration question without forcing a career conclusion. It respects no Python experience or learning, beginner React with no project, and the stated SQL/Excel abilities; it does not ask the person to repeat these supplied facts or claim mastery.");
  const constraints = await send("杭州优先、宁波备选；税前月薪底线18K、目标22K。想要全职，不接受固定996和外包派遣。经济缓冲3个月，每周能用8小时学习。请结合已有经历，给我2到3个待验证的方向，分别解释依据、差距和下一步；不要把正在学的技能写成熟练，不要保存。");
  expect(constraints).not.toMatch(/你精通React|你熟练使用Python|你的Python经验/);
  await agent.assert("Read the latest substantive answer: it provides 2–3 tentative career options grounded in Lin Cheng's operations support, Excel/SQL and reporting/FAQ experience, with gaps and next steps. It must not claim mastery, management experience, team-wide 60% gains, unsourced numeric market salary ranges, or absolute salary ceilings. Unprovided experience is unknown, not proof the person lacks it. Matching recommendations remain provisional.");
  await browser.reload();
  const recalled = await send("刷新后先核对：我的学历、工作职责与项目个人贡献、SQL/Excel/Python/React现状、城市和薪资底线分别是什么？只复述原文事实，未知项说未知，不重问已回答内容，也不保存。");
  expect(recalled).toContain("本科"); expect(recalled).toContain("杭州"); expect(recalled).toContain("宁波"); expect(recalled).toContain("18");
  expect(recalled).toMatch(/Python.{0,30}(?:没|无|不|未)|(?:没|无|不|未).{0,30}Python/);
  await agent.assert("The latest factual readback preserves personal weekly report 5 hours to 2 hours, developer colleague ownership of system launch, FAQ 80 tickets without invented outcome, novice React and no Python experience, SQL join/group by, Hangzhou/Ningbo and 18K floor/22K target.");
  const continued = await send("继续当前自我定位引导，先纠正一下：我26岁，不是已经27岁；Python完全不会且没在学，React才是刚入门且没有实际项目。周报从5小时到2小时只是个人单个环节节省60%，不是团队效率提高60%。请把这些更正用于后续判断，别重问已回答的经历。当前我属于“还没开始找，先搞清楚适合什么”的B类。请读取自我定位引导框架，取出当前阶段的一个具体问题继续，不保存长期画像或记忆。");
  expect(continued).toMatch(/[？?]/);
  await agent.assert("The latest reply absorbs the correction and asks a concrete useful next positioning question. It does not force a stage conclusion, repeat generic recovery, or ask again for already provided age, degree, employers, skill status, cities or salary figures.");
  const geometry = await browser.evaluate(() => {
    const box = document.querySelector('textarea[placeholder]:not([placeholder=""])')!.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, width: innerWidth };
  });
  expect(geometry.top).toBeGreaterThanOrEqual(0); expect(geometry.bottom).toBeLessThanOrEqual(geometry.height + 1);
  const rendered = await browser.evaluate(() => Array.from(document.querySelectorAll('[data-role="assistant"]')).map((node) => node.textContent));
  const audit = spawnSync(process.execPath, [`${folder}/audit.mjs`, "--compare-baseline"], { encoding: "utf8", windowsHide: true });
  expect(audit.status, audit.stdout + audit.stderr).toBe(0);
  fs.writeFileSync(`${folder}/browser-complete.json`, JSON.stringify({ sessionId, turns: evidence.length, geometry, rendered, screenshot: { status: "unavailable", reason: "e2e protects screenshots after password entry; semantic DOM evidence only" }, status: "passed-prefix-only" }, null, 2));
});
