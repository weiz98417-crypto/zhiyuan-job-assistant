export class ApplicationInputError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message);
    this.name = "ApplicationInputError";
  }
}
export function applicationInteger(value: unknown, name: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) throw new ApplicationInputError(`${name}必须是有效正整数`);
  return value;
}
