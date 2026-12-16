/** Filters take Manila calendar dates. The Philippines has no daylight saving: always +08:00. */
export const manilaStart = (date: string): Date => new Date(`${date}T00:00:00+08:00`);

export const manilaEnd = (date: string): Date => new Date(manilaStart(date).getTime() + 86_400_000);

/** Both dates included. Undefined when neither is given. */
export function between(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (!from && !to) return undefined;
  return {
    ...(from ? { gte: manilaStart(from) } : {}),
    ...(to ? { lt: manilaEnd(to) } : {}),
  };
}
