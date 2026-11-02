import type { UserProfile } from "@/types";

function salary(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

export function mapCliProfile(value: Record<string, unknown>, defaults: UserProfile): UserProfile | null {
  const record = (field: unknown): Record<string, unknown> | null => field && typeof field === "object" && !Array.isArray(field) ? field as Record<string, unknown> : null;
  const candidate = value.candidate === undefined ? value : record(value.candidate);
  const compensation = value.compensation === undefined ? value : record(value.compensation);
  if (!candidate || !compensation) return null;
  const min = salary(compensation.target_monthly_salary_min ?? compensation.salary_min_k);
  const max = salary(compensation.target_monthly_salary_max ?? compensation.salary_max_k);
  if (min === null || max === null || min > max) return null;
  const text = (field: unknown) => typeof field === "string" ? field.trim() : "";
  const rolesValue = value.target_roles ?? candidate.target_roles;
  const roles: UserProfile["targetRoles"] = [];
  const appendRole = (name: unknown, level: unknown = "", fit: unknown = "adjacent") => {
    if (typeof name !== "string" || !name.trim() || typeof level !== "string" || !["primary", "secondary", "adjacent"].includes(String(fit))) return false;
    const role = { name: name.trim(), level: level.trim(), fit: fit as UserProfile["targetRoles"][number]["fit"] };
    const index = roles.findIndex(existing => existing.name === role.name);
    if (index < 0) roles.push(role);
    else roles[index] = role;
    return true;
  };
  if (typeof rolesValue === "string") {
    for (const name of rolesValue.split(",").filter(name => name.trim())) appendRole(name);
  } else if (Array.isArray(rolesValue)) {
    for (const name of rolesValue) if (!appendRole(name)) return null;
  } else if (rolesValue !== undefined) {
    const roleGroups = record(rolesValue);
    if (!roleGroups) return null;
    for (const group of ["primary", "secondary", "adjacent"] as const) {
      if (roleGroups[group] === undefined) continue;
      if (!Array.isArray(roleGroups[group])) return null;
      for (const name of roleGroups[group]) if (!appendRole(name, "", group)) return null;
    }
    if (roleGroups.archetypes !== undefined) {
      if (!Array.isArray(roleGroups.archetypes)) return null;
      for (const entry of roleGroups.archetypes) {
        const archetype = record(entry);
        if (!archetype || !appendRole(archetype.name, archetype.level ?? "", archetype.fit ?? "adjacent")) return null;
      }
    }
  }
  const narrativeValue = value.narrative ?? candidate.narrative;
  const narrative = record(narrativeValue);
  if (narrativeValue !== undefined && !narrative) return null;
  if (narrative?.superpowers !== undefined && (!Array.isArray(narrative.superpowers) || !narrative.superpowers.every(entry => typeof entry === "string"))) return null;
  return {
    ...defaults,
    fullName: text(candidate.full_name) || text(candidate.name),
    email: text(candidate.email),
    phone: text(candidate.phone),
    location: text(candidate.location),
    linkedin: text(candidate.linkedin),
    github: text(candidate.github),
    portfolioUrl: text(candidate.portfolio_url),
    targetRoles: roles,
    headline: text(narrative?.headline) || text(value.headline),
    exitStory: text(narrative?.exit_story),
    superpowers: Array.isArray(narrative?.superpowers) ? narrative.superpowers.map(entry => text(entry)).filter(Boolean) : [],
    salaryMinK: min,
    salaryMaxK: max,
  };
}
