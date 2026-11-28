"use client";

import { useEffect, useState, useRef, useId, useMemo } from "react";
import { Download, Upload, Trash2, User, Target, Banknote, Loader2, Database, Sparkles, Wrench, Heart, AlertTriangle, FileText, BellRing, Plus, X, LogOut, KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { WarmButton, PaperCard } from "@/components/design";
import { PageHeading } from "@/components/ui/workbench-primitives";
import LegacyBrowserRecovery from "@/components/settings/LegacyBrowserRecovery";
import Skeleton from "@/components/design/Skeleton";
import { captureOwnerDatabase, clearLocalBusinessData } from "@/lib/db";
import { assertBrowserOwner, ownerLocalStorage, ownerStoragePrefix, requireBrowserOwner } from "@/lib/browser-owner";
import { exportApplicationsMD, downloadAsFile } from "@/lib/exporters";
import { importApplicationsMarkdown } from "@/lib/application-import";
import { mapCliProfile } from "@/lib/settings-cli-import";
import { mergeServerProfile, syncSettingsProfileToServer } from "@/lib/settings-profile-sync";
import { recognizedApplicationStatus } from "@/lib/application-status";
import { parseReportMD } from "@/lib/parsers";
import { STATUS_LABELS, type ApplicationStatus } from "@/types";
import type { UserProfile, EvaluationScores } from "@/types";

const DEFAULT_PROFILE: UserProfile = {
  fullName: "", email: "", phone: "", location: "",
  linkedin: "", github: "", portfolioUrl: "", targetRoles: [],
  headline: "", exitStory: "", superpowers: [],
  salaryMinK: 0, salaryMaxK: 0, salaryFlexibility: "open",
};

export default function SettingsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile>(DEFAULT_PROFILE);
  const [superpowerInput, setSuperpowerInput] = useState("");
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [cliImporting, setCliImporting] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [clearing, setClearing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const profileSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingProfileSyncRef = useRef<UserProfile | null>(null);
  const profileTouchedRef = useRef(false);
  const owner = useMemo(() => requireBrowserOwner(), []);
  const browserStorage = useMemo(() => ownerLocalStorage(owner), [owner]);
  const db = useMemo(() => captureOwnerDatabase(owner), [owner]);
  const exitStoryId = useId();
  const superpowerId = useId();
  const salaryMinId = useId();
  const salaryMaxId = useId();
  const companyId = useId();
  const refreshIntervalId = useId();
  const ownerIsCurrent = () => {
    try { assertBrowserOwner(owner); return true; } catch { return false; }
  };
  const scheduleImportStatusClear = (delay: number) => {
    setTimeout(() => { if (ownerIsCurrent()) setImportStatus(null); }, delay);
  };

  useEffect(() => {
    const stored = browserStorage.getItem("zhiyuan-profile");
    let initial = DEFAULT_PROFILE;
    if (stored) {
      try { initial = { ...DEFAULT_PROFILE, ...JSON.parse(stored) }; } catch { /* ignore */ }
    }
    setProfile(initial);
    setMounted(true);
    let cancelled = false;
    void fetch("/api/data/profile").then((res) => res.json()).then((json) => {
      if (cancelled || profileTouchedRef.current) return;
      const server = json?.data?.data;
      const merged = mergeServerProfile(initial, server);
      setProfile(merged);
      const serverSalaryUnset = (!Number(server?.salaryMinK) && !Number(server?.salaryMaxK));
      if (serverSalaryUnset && (merged.salaryMinK > 0 || merged.salaryMaxK > 0)) {
        void syncSettingsProfileToServer(merged);
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [browserStorage]);

  /* ── News Settings ── */
  const [targetCompanies, setTargetCompanies] = useState<string[]>([]);
  const [companyInput, setCompanyInput] = useState("");
  const [refreshInterval, setRefreshInterval] = useState<string>("6h");
  const [newsSaving, setNewsSaving] = useState(false);

  useEffect(() => {
    // Load news settings from localStorage
    const stored = browserStorage.getItem("zhiyuan-news-settings");
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        setTargetCompanies(parsed.targetCompanies || []);
        setRefreshInterval(parsed.refreshInterval || "6h");
      } catch { /* ignore */ }
    }
  }, [browserStorage]);

  const saveNewsSettings = async (companies: string[], interval: string) => {
    if (!ownerIsCurrent()) return;
    setTargetCompanies(companies);
    setRefreshInterval(interval);
    const settings = { targetCompanies: companies, refreshInterval: interval };
    browserStorage.setItem("zhiyuan-news-settings", JSON.stringify(settings));

    // Also persist to server profiles API
    setNewsSaving(true);
    try {
      await fetch("/api/data/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goals: {
            target_companies: companies,
            news_refresh_interval: interval,
          },
        }),
      });
    } catch { /* non-critical */ }
    if (ownerIsCurrent()) setNewsSaving(false);
  };

  const addCompany = () => {
    const name = companyInput.trim();
    if (!name || targetCompanies.includes(name)) return;
    const updated = [...targetCompanies, name];
    saveNewsSettings(updated, refreshInterval);
    setCompanyInput("");
  };

  const removeCompany = (name: string) => {
    saveNewsSettings(targetCompanies.filter((c) => c !== name), refreshInterval);
  };

  const saveProfile = (p: UserProfile) => {
    if (!ownerIsCurrent()) return;
    profileTouchedRef.current = true;
    setProfile(p);
    if (!Number.isFinite(p.salaryMinK) || !Number.isFinite(p.salaryMaxK) || p.salaryMinK < 0 || p.salaryMaxK < 0 || p.salaryMinK > p.salaryMaxK) {
      setProfileError("薪资区间须为非负数，且最低薪资不能高于最高薪资；无效值未保存。");
      return;
    }
    setProfileError("");
    browserStorage.setItem("zhiyuan-profile", JSON.stringify(p));
    pendingProfileSyncRef.current = p;
    // 票30 F27：同步服务端画像（去抖，避免每次按键都请求）并读回校验，使薪资/城市对 Agent 生效。
    if (profileSyncTimer.current) clearTimeout(profileSyncTimer.current);
    profileSyncTimer.current = setTimeout(() => {
      void syncSettingsProfileToServer(p).then((result) => {
        if (pendingProfileSyncRef.current === p && result.ok) pendingProfileSyncRef.current = null;
        if (ownerIsCurrent() && !result.ok && result.error) setProfileError(result.error);
      });
    }, 800);
  };

  useEffect(() => {
    const flush = () => {
      if (profileSyncTimer.current) clearTimeout(profileSyncTimer.current);
      const pending = pendingProfileSyncRef.current;
      if (!pending) return;
      void syncSettingsProfileToServer(pending).then((result) => {
        if (pendingProfileSyncRef.current === pending && result.ok) pendingProfileSyncRef.current = null;
      });
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const exportAllData = async () => {
    try {
      assertBrowserOwner(owner);
      const apps = await db.applications.toArray();
      assertBrowserOwner(owner);
      downloadAsFile(exportApplicationsMD(apps), "applications.md");
    } catch (failure) {
      if (ownerIsCurrent()) setImportStatus(failure instanceof Error ? failure.message : "导出失败，请重试。");
    }
  };

  const importData = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      assertBrowserOwner(owner);
      const text = await file.text();
      assertBrowserOwner(owner);
      if (file.name.endsWith(".md")) {
        const { added, duplicated, invalid } = await importApplicationsMarkdown(text);
        assertBrowserOwner(owner);
        setImportStatus("新增 " + added + " 条，重复 " + duplicated + " 条，无效 " + invalid + " 条投递记录");
      } else {
        setImportStatus("暂不支持此文件格式，请使用 applications.md；没有写入数据。");
      }
    } catch (failure) { if (ownerIsCurrent()) setImportStatus(failure instanceof Error ? failure.message : "导入失败，没有写入数据。"); }
    scheduleImportStatusClear(3000);
    if (ownerIsCurrent() && fileRef.current) fileRef.current.value = "";
  };

  const importFromCLI = async () => {
    if (!ownerIsCurrent()) return;
    setCliImporting(true);
    setImportStatus(null);
    let profileWritten = false;
    let profileBefore: string | null = null;
    let importedProfileValue: UserProfile | null = null;
    try {
      assertBrowserOwner(owner);
      const res = await fetch("/api/data/import");
      assertBrowserOwner(owner);
      const result = await res.json().catch(() => null);
      assertBrowserOwner(owner);
      if (!res.ok || !result?.success || !result.data) {
        const safeCodes = new Set(["CLI_IMPORT_OWNERSHIP_REQUIRED", "CLI_IMPORT_OWNER_MISMATCH", "CLI_IMPORT_SOURCE_CHANGED", "CLI_IMPORT_INVALID_PROFILE"]);
        throw new Error(safeCodes.has(result?.code) && typeof result?.error === "string" ? result.error : "CLI 资料暂时不可用，请稍后重试。");
      }

      if (result.data.ownerId !== owner.ownerId) {
        throw new Error("账号已变更，已阻止导入其他账号的 CLI 资料");
      }

      const { applications, reports, profile: cliProfile } = result.data;
      let importedApps = 0;
      let importedReports = 0;
      let duplicatedApps = 0;
      let duplicatedReports = 0;
      let invalidProfile = false;
      let importedProfile = 0;
      let duplicatedProfile = 0;
      let invalidApps = Number(result.data.invalidApplications) || 0;
      let invalidReports = 0;

      const validApps = (applications || []).flatMap((app: Record<string, unknown>) => {
        const rawScore = String(app.score ?? "").trim().replace(/^\*+|\*+$/g, "");
        const score = ["N/A", "DUP", "待复核"].includes(rawScore.toUpperCase()) ? 0
          : typeof app.score === "number" ? app.score : Number(rawScore.split("/")[0]);
        const status = recognizedApplicationStatus(app.status)
          ?? (typeof app.status === "string" ? Object.entries(STATUS_LABELS).find(([, label]) => label === app.status)?.[0] as ApplicationStatus | undefined : undefined);
        const num = Number(app.num);
        if (!Number.isSafeInteger(num) || num < 0 || !Number.isFinite(score) || score < 0 || score > 5
          || !status || typeof app.company !== "string" || !app.company.trim() || typeof app.role !== "string" || !app.role.trim()) {
          invalidApps++;
          return [];
        }
        return [{
          num,
          date: typeof app.date === "string" ? app.date : "",
          company: app.company.trim(),
          role: app.role.trim(),
          score,
          status,
          pdfGenerated: app.pdf === "✅",
          reportPath: typeof app.report === "string" ? app.report.match(/\]\(([^)]+)\)/)?.[1] ?? app.report : "",
          notes: typeof app.notes === "string" ? app.notes : "",
          createdAt: new Date(),
          updatedAt: new Date(),
        }];
      });

      const validReports = (reports || []).flatMap((report: Record<string, unknown>) => {
        const reportNum = Number(report.reportNum);
        const header = report.header && typeof report.header === "object" ? report.header as Record<string, unknown> : {};
        const headerValue = (...names: string[]) => names.map(name => header[name]).find(value => value !== undefined);
        const rawScore = headerValue("overallScore", "Score", "score");
        const overallScore = Number(typeof rawScore === "string" ? rawScore.split("/")[0] : rawScore);
        if (!Number.isSafeInteger(reportNum) || reportNum <= 0 || rawScore === undefined || !Number.isFinite(overallScore) || overallScore < 0 || overallScore > 5) {
          invalidReports++;
          return [];
        }
        const emptyScores: EvaluationScores = { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, g: "" };
        const parsed = typeof report.rawContent === "string" ? parseReportMD(report.rawContent) : {};
        return [{
          reportNum,
          date: typeof headerValue("date", "Date", "日期") === "string" ? String(headerValue("date", "Date", "日期")) : "",
          company: typeof headerValue("company", "Company", "公司") === "string" && String(headerValue("company", "Company", "公司")).trim() ? String(headerValue("company", "Company", "公司")).trim() : "未知",
          role: typeof headerValue("role", "Role", "岗位") === "string" && String(headerValue("role", "Role", "岗位")).trim() ? String(headerValue("role", "Role", "岗位")).trim() : "未知",
          archetype: typeof headerValue("archetype", "Archetype") === "string" ? String(headerValue("archetype", "Archetype")) : "",
          overallScore,
          legitimacy: typeof headerValue("legitimacy", "Legitimacy", "合法性") === "string" ? String(headerValue("legitimacy", "Legitimacy", "合法性")) : "不确定",
          scores: parsed.scores ?? emptyScores,
          blocks: parsed.blocks ?? { a: "", b: "", c: "", d: "", e: "", f: "", g: "" },
          keywords: parsed.keywords ?? [],
          url: parsed.url,
          createdAt: new Date(),
        }];
      });

      if (cliProfile && Object.keys(cliProfile).length > 0) {
        profileBefore = browserStorage.getItem("zhiyuan-profile");
        if (!profileBefore) {
          importedProfileValue = mapCliProfile(cliProfile, DEFAULT_PROFILE);
          if (importedProfileValue) {
            browserStorage.setItem("zhiyuan-profile", JSON.stringify(importedProfileValue));
            profileWritten = true;
            if (browserStorage.getItem("zhiyuan-profile") !== JSON.stringify(importedProfileValue)) throw new Error("画像读回不一致");
            importedProfile = 1;
          } else invalidProfile = true;
        } else duplicatedProfile = 1;
      }

      await db.transaction("rw", db.applications, db.reports, async () => {
        assertBrowserOwner(owner);
        const beforeApps = await db.applications.count();
        const beforeReports = await db.reports.count();
        for (const app of validApps) {
          const sameNumber = await db.applications.where("num").equals(app.num).first();
          const exists = sameNumber || await db.applications
            .where({ company: app.company as string, role: app.role as string })
            .first();
          if (!exists) {
            await db.applications.add({ ...app });
            importedApps++;
          } else duplicatedApps++;
          assertBrowserOwner(owner);
        }
        for (const report of validReports) {
          const exists = await db.reports.where({ reportNum: report.reportNum as number }).first();
          if (!exists) {
            await db.reports.add({
              ...report,
            });
            importedReports++;
          } else duplicatedReports++;
          assertBrowserOwner(owner);
        }
        const [appCount, reportCount] = await Promise.all([db.applications.count(), db.reports.count()]);
        if (appCount !== beforeApps + importedApps || reportCount !== beforeReports + importedReports) throw new Error("导入读回数量不一致，已回滚");
        assertBrowserOwner(owner);
      });

      assertBrowserOwner(owner);
      if (importedProfileValue) setProfile(importedProfileValue);

      const parts: string[] = [];
      if (applications?.length || invalidApps > 0) parts.push(`投递：新增 ${importedApps}，重复 ${duplicatedApps}，无效 ${invalidApps}`);
      if (reports?.length) parts.push(`报告：新增 ${importedReports}，重复 ${duplicatedReports}，无效 ${invalidReports}`);
      if (invalidProfile) parts.push("画像无效 1，未写入");
      if (importedProfile || duplicatedProfile) parts.push(`画像：新增 ${importedProfile}，重复 ${duplicatedProfile}，无效 0`);
      if (parts.length > 0) {
        setImportStatus(importedApps > 0 || importedReports > 0
          ? `从 CLI 完成导入 ${parts.join("、")}`
          : `CLI 导入完成：${parts.join("、")}`);
      } else if (result.data.hasData) {
        setImportStatus("数据已存在，无需重复导入");
      } else {
        setImportStatus("CLI 端暂无数据。请先运行 CLI 系统生成数据文件。");
      }
    } catch (err: unknown) {
      if (profileWritten) {
        const profileKey = ownerStoragePrefix(owner.ownerId) + "zhiyuan-profile";
        if (localStorage.getItem(profileKey) === JSON.stringify(importedProfileValue)) {
          if (profileBefore === null) localStorage.removeItem(profileKey);
          else localStorage.setItem(profileKey, profileBefore);
        }
      }
      if (!ownerIsCurrent()) return;
      const message = err instanceof Error ? err.message : "未知错误";
      setImportStatus(`CLI 导入失败：${message}。请确保 CLI 系统已运行过。`);
    } finally {
      if (ownerIsCurrent()) setCliImporting(false);
      scheduleImportStatusClear(5000);
    }
  };

  const clearAll = async () => {
    if (!ownerIsCurrent()) return;
    if (clearing || !confirm("确定清除当前账号的全部浏览器本地资料？云端资料和隔离保留的旧缓存不会删除。建议先导出备份。")) return;
    setClearing(true);
    try {
      await clearLocalBusinessData();
      assertBrowserOwner(owner);
      setProfile(DEFAULT_PROFILE);
      setTargetCompanies([]);
      setRefreshInterval("6h");
      setImportStatus("当前账号的本地资料已清除，云端资料保持不变。");
    } catch (failure) {
      if (ownerIsCurrent()) setImportStatus(failure instanceof Error ? failure.message : "本地资料清除失败，请重试");
    } finally {
      if (ownerIsCurrent()) setClearing(false);
    }
  };

  if (!mounted) return <div className="py-8"><Skeleton lines={5} /></div>;

  return (
    <div className="max-w-2xl mx-auto space-y-8">
      <PageHeading meta="" title="个人设置" />
      {profileError && <p role="alert" className="text-sm text-red-600">{profileError}</p>}

      {/* Zhiyuan Profile Card — from explore summary */}
      {(profile.archetype || profile.narrative) && (
        <section className="space-y-4">
          <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]">
            <Sparkles size={16} /> 求职画像
          </h2>
          <PaperCard>
            <div className="space-y-4">
              {/* Archetype */}
              {profile.archetype && (
                <div className="text-sm">
                  <span className="text-xs text-[var(--color-muted)]">匹配类型</span>
                  <p className="text-[var(--color-primary)] font-medium">{profile.archetype}</p>
                </div>
              )}

              {/* Target Roles */}
              {profile.targetRoles.length > 0 && (
                <div>
                  <h3 className="text-xs font-medium text-[var(--color-text)] mb-2 flex items-center gap-1.5">
                    <Target size={12} className="text-[var(--color-primary)]" /> 推荐方向
                  </h3>
                  <div className="space-y-2">
                    {profile.targetRoles.map((r) => (
                      <div key={r.name} className="flex items-center justify-between p-2 rounded-[var(--radius-sm)] bg-[var(--color-bg)]">
                        <span className="text-sm">{r.name}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${r.fit === "primary" ? "bg-[var(--color-primary-muted)] text-[var(--color-text)]" : "bg-[var(--color-divider)] text-[var(--color-muted)]"}`}>
                          {r.fit === "primary" ? "首选" : "备选"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Skills */}
              {profile.superpowers.length > 0 && (
                <div>
                  <h3 className="text-xs font-medium text-[var(--color-text)] mb-2 flex items-center gap-1.5">
                    <Wrench size={12} className="text-[var(--color-primary)]" /> 优势技能
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {profile.superpowers.map((s) => (
                      <span key={s} className="text-xs px-2 py-0.5 rounded-full bg-[var(--color-primary-muted)] text-[var(--color-text)]">
                        {s}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Preferences */}
              {profile.preferences && (profile.preferences.companyType || profile.preferences.industry || profile.preferences.culture) && (
                <div>
                  <h3 className="text-xs font-medium text-[var(--color-text)] mb-2 flex items-center gap-1.5">
                    <Heart size={12} className="text-[var(--color-primary)]" /> 工作偏好
                  </h3>
                  <div className="text-xs space-y-1 text-[var(--color-text-soft)]">
                    {profile.preferences.companyType && <p>公司类型: {profile.preferences.companyType}</p>}
                    {profile.preferences.industry && <p>行业: {profile.preferences.industry}</p>}
                    {profile.preferences.culture && <p>文化: {profile.preferences.culture}</p>}
                    {profile.preferences.workStyle && <p>方式: {profile.preferences.workStyle}</p>}
                  </div>
                </div>
              )}

              {/* Constraints */}
              {profile.constraints && (profile.constraints.salary || profile.constraints.location || profile.constraints.hours || (Array.isArray(profile.constraints.other) && profile.constraints.other.length > 0)) && (
                <div>
                  <h3 className="text-xs font-medium text-[var(--color-text)] mb-2 flex items-center gap-1.5">
                    <AlertTriangle size={12} className="text-[var(--color-primary)]" /> 硬约束
                  </h3>
                  <div className="text-xs space-y-1 text-[var(--color-text-soft)]">
                    {profile.constraints.salary && <p>薪资: {profile.constraints.salary}</p>}
                    {profile.constraints.location && <p>地点: {profile.constraints.location}</p>}
                    {profile.constraints.hours && <p>工时: {profile.constraints.hours}</p>}
                    {Array.isArray(profile.constraints.other) && profile.constraints.other.map((o) => <p key={o}>· {o}</p>)}
                  </div>
                </div>
              )}

              {/* Narrative */}
              {profile.narrative && profile.narrative !== "未提及" && (
                <div>
                  <h3 className="text-xs font-medium text-[var(--color-text)] mb-2 flex items-center gap-1.5">
                    <FileText size={12} className="text-[var(--color-primary)]" /> 求职叙事
                  </h3>
                  <p className="text-xs text-[var(--color-text-soft)] leading-relaxed bg-[var(--color-bg)] rounded-[var(--radius-sm)] p-2">
                    {profile.narrative}
                  </p>
                </div>
              )}
            </div>
          </PaperCard>
        </section>
      )}

      {/* Basic Info */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]"><User size={16} /> 基本信息</h2>
        <PaperCard>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="姓名" value={profile.fullName} onChange={(v) => saveProfile({ ...profile, fullName: v })} />
            <Field label="邮箱" value={profile.email} onChange={(v) => saveProfile({ ...profile, email: v })} />
            <Field label="电话" value={profile.phone} onChange={(v) => saveProfile({ ...profile, phone: v })} />
            <Field label="城市" value={profile.location} onChange={(v) => saveProfile({ ...profile, location: v })} />
            <Field label="LinkedIn" value={profile.linkedin || ""} onChange={(v) => saveProfile({ ...profile, linkedin: v })} />
            <Field label="GitHub" value={profile.github || ""} onChange={(v) => saveProfile({ ...profile, github: v })} />
            <div className="sm:col-span-2">
              <Field label="作品集" value={profile.portfolioUrl || ""} onChange={(v) => saveProfile({ ...profile, portfolioUrl: v })} />
            </div>
          </div>
        </PaperCard>
      </section>

      {/* Zhiyuan */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]"><Target size={16} /> 职业定位</h2>
        <PaperCard>
          <div className="space-y-4">
            <Field label="职业头衔" value={profile.headline}
              onChange={(v) => saveProfile({ ...profile, headline: v })} placeholder="如：10年产品人转型AI产品" />
            <div>
              <label htmlFor={exitStoryId} className="block text-xs text-[var(--color-muted)] mb-1">职业故事</label>
              <textarea id={exitStoryId} value={profile.exitStory}
                onChange={(e) => saveProfile({ ...profile, exitStory: e.target.value })} rows={3}
                className="w-full p-3 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)] resize-y" />
            </div>
            <div>
              <label htmlFor={superpowerId} className="block text-xs text-[var(--color-muted)] mb-1">核心优势</label>
              <div className="flex flex-wrap gap-2 mb-2">
                {profile.superpowers.map((s, i) => (
                  <span key={i} className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--color-primary-muted)] text-[var(--color-text-soft)]">
                    {s}
                    <button onClick={() => saveProfile({ ...profile, superpowers: profile.superpowers.filter((_, j) => j !== i) })} className="hover:text-red-400">×</button>
                  </span>
                ))}
              </div>
              <div className="flex gap-2">
                <input id={superpowerId} value={superpowerInput} onChange={(e) => setSuperpowerInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && superpowerInput.trim()) { saveProfile({ ...profile, superpowers: [...profile.superpowers, superpowerInput.trim()] }); setSuperpowerInput(""); e.preventDefault(); } }}
                  placeholder="添加优势" className="flex-1 p-2 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] text-sm focus:outline-none focus:border-[var(--color-primary)]" />
                <WarmButton size="sm" variant="soft" onClick={() => { if (superpowerInput.trim()) { saveProfile({ ...profile, superpowers: [...profile.superpowers, superpowerInput.trim()] }); setSuperpowerInput(""); } }}>添加</WarmButton>
              </div>
            </div>
          </div>
        </PaperCard>
      </section>

      {/* Salary */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]"><Banknote size={16} /> 薪资（税前月薪/K）</h2>
        <PaperCard>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor={salaryMinId} className="block text-xs text-[var(--color-muted)] mb-1">最低 (K)</label>
              <input id={salaryMinId} type="number" value={profile.salaryMinK ?? ""} onChange={(e) => saveProfile({ ...profile, salaryMinK: Number(e.target.value) })}
                className="w-full p-2 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] text-sm focus:outline-none focus:border-[var(--color-primary)]" />
            </div>
            <div>
              <label htmlFor={salaryMaxId} className="block text-xs text-[var(--color-muted)] mb-1">最高 (K)</label>
              <input id={salaryMaxId} type="number" value={profile.salaryMaxK ?? ""} onChange={(e) => saveProfile({ ...profile, salaryMaxK: Number(e.target.value) })}
                className="w-full p-2 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] text-sm focus:outline-none focus:border-[var(--color-primary)]" />
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            {(["open", "firm"] as const).map((opt) => (
              <button key={opt} onClick={() => saveProfile({ ...profile, salaryFlexibility: opt })}
                className={`px-4 py-1.5 text-sm rounded-[var(--radius-sm)] transition-colors ${profile.salaryFlexibility === opt ? "bg-[var(--color-primary-soft)] text-[var(--color-text)]" : "bg-[var(--color-divider)] text-[var(--color-muted)]"}`}>
                {opt === "open" ? "可谈" : "不接受低于区间"}
              </button>
            ))}
          </div>
        </PaperCard>
      </section>

      {/* News Settings */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]"><BellRing size={16} /> 快讯设置</h2>
        <PaperCard>
          <div className="space-y-4">
            {/* Target Companies */}
            <div>
              <label htmlFor={companyId} className="block text-xs text-[var(--color-muted)] mb-1">目标公司</label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {targetCompanies.map((c) => (
                  <span key={c} className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-[var(--color-primary-muted)] text-[var(--color-text)]">
                    {c}
                    <button onClick={() => removeCompany(c)} className="hover:text-red-400 transition-colors">
                      <X size={12} />
                    </button>
                  </span>
                ))}
                {targetCompanies.length === 0 && (
                  <span className="text-xs text-[var(--color-muted)] py-1">尚未添加目标公司</span>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  id={companyId}
                  value={companyInput}
                  onChange={(e) => setCompanyInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") addCompany(); }}
                  placeholder="输入公司名称"
                  className="flex-1 p-2 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] text-sm focus:outline-none focus:border-[var(--color-primary)]"
                />
                <button
                  onClick={addCompany}
                  disabled={!companyInput.trim()}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs rounded-[var(--radius-sm)] bg-[var(--color-primary-muted)] text-[var(--color-text)] hover:bg-[var(--color-primary-soft)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Plus size={14} /> 添加
                </button>
              </div>
              <p className="text-xs text-[var(--color-muted)] mt-1.5">添加关注的公司后，首页将展示其招聘动态</p>
            </div>

            {/* Refresh Interval */}
            <div>
              <label id={refreshIntervalId} className="block text-xs text-[var(--color-muted)] mb-1">刷新频次</label>
              <div role="group" aria-labelledby={refreshIntervalId} className="flex gap-2 flex-wrap">
                {(["6h", "12h", "24h", "manual"] as const).map((opt) => (
                  <button
                    key={opt}
                    onClick={() => saveNewsSettings(targetCompanies, opt)}
                    className={`px-3 py-1.5 text-xs rounded-[var(--radius-sm)] transition-colors ${
                      refreshInterval === opt
                        ? "bg-[var(--color-primary-soft)] text-[var(--color-text)]"
                        : "bg-[var(--color-divider)] text-[var(--color-muted)] hover:bg-[var(--color-primary-muted)]"
                    }`}
                  >
                    {opt === "6h" ? "每 6 小时" : opt === "12h" ? "每 12 小时" : opt === "24h" ? "每天" : "手动"}
                  </button>
                ))}
              </div>
              {newsSaving && <p className="text-xs text-[var(--color-muted)] mt-1">保存中...</p>}
            </div>
          </div>
        </PaperCard>
      </section>

      {/* Account */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]"><User size={16} /> 账户</h2>
        <PaperCard>
          <div className="flex flex-wrap gap-3">
            <WarmButton variant="soft" size="sm" onClick={() => router.push('/change-password')}>
              <KeyRound size={16} className="mr-1.5" />修改密码
            </WarmButton>
            <WarmButton variant="ghost" size="sm" onClick={async () => {
              await fetch('/api/auth/logout', { method: 'POST' });
              window.location.assign('/login');
            }}>
              <LogOut size={16} className="mr-1.5" />退出登录
            </WarmButton>
          </div>
        </PaperCard>
      </section>

      {/* Data */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium text-[var(--color-muted)]"><Download size={16} /> 数据管理</h2>
        <PaperCard>
          <div className="flex flex-wrap gap-3">
            <WarmButton variant="soft" size="sm" onClick={exportAllData}><Download size={16} className="mr-1.5" />导出数据</WarmButton>
            <label><WarmButton variant="soft" size="sm" onClick={() => fileRef.current?.click()}><Upload size={16} className="mr-1.5" />导入文件</WarmButton>
              <input ref={fileRef} type="file" accept=".md,.json" onChange={importData} className="hidden" /></label>
            <WarmButton variant="soft" size="sm" onClick={importFromCLI} disabled={cliImporting}>
              {cliImporting ? <Loader2 size={16} className="mr-1.5 animate-spin" /> : <Database size={16} className="mr-1.5" />}
              {cliImporting ? "导入中..." : "从 CLI 导入"}
            </WarmButton>
            <WarmButton variant="ghost" size="sm" onClick={clearAll} disabled={clearing}><Trash2 size={16} className="mr-1.5" />{clearing ? "清除中…" : "清除本地数据"}</WarmButton>
          </div>
          {importStatus && <p className="text-xs mt-3 bg-[var(--color-primary-muted)] px-3 py-2 rounded-[var(--radius-sm)]">{importStatus}</p>}
          <p className="text-xs text-[var(--color-muted)] mt-3">浏览器本地资料按账号隔离。清除仅作用于当前账号，云端数据保留。无归属旧缓存已隔离保留，需证明归属后恢复。「从 CLI 导入」只接收已核验归属的资料；与 applications.md 文件导入一样，仅保存到当前账号浏览器，不会写入云端。</p>
          <LegacyBrowserRecovery />
        </PaperCard>
      </section>
    </div>
  );
}

function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const fieldId = useId();
  return (
    <div>
      <label htmlFor={fieldId} className="block text-xs text-[var(--color-muted)] mb-1">{label}</label>
      <input id={fieldId} type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        className="w-full p-2 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-[var(--radius-sm)] text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)]" />
    </div>
  );
}
