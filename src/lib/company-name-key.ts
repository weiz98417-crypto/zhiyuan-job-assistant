/**
 * 公司名的匹配键：只去掉法律实体后缀和空白，不做模糊缩写。
 * 评估持久化和投递追踪共用，避免“星澜网络科技”与“星澜网络科技有限公司”
 * 被当成两家公司而重复建档（N-35）。
 */
const ENTITY_SUFFIXES = ["股份有限公司", "有限责任公司", "有限公司", "集团公司", "集团", "公司"];

export function companyNameKey(name: unknown): string {
  let value = String(name ?? "").toLowerCase().replace(/\s+/g, "").replace(/[（）()]/g, "");
  let changed = true;
  while (changed && value) {
    changed = false;
    for (const suffix of ENTITY_SUFFIXES) {
      if (value.endsWith(suffix) && value.length > suffix.length) {
        value = value.slice(0, -suffix.length);
        changed = true;
      }
    }
  }
  return value;
}
