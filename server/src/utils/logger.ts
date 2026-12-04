import { redactSensitiveMeta } from './errors.ts';

export type LogLevel = 'info' | 'warn' | 'error';

export function logStructured(
  level: LogLevel,
  event: string,
  meta: Record<string, unknown> = {},
): void {
  const safeMeta = redactSensitiveMeta(meta) as Record<string, unknown>;
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...safeMeta,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
