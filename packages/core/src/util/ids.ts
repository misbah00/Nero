import { randomUUID } from 'node:crypto';

export function newId(): string {
  return randomUUID();
}

export function shortId(length = 8): string {
  return randomUUID().replace(/-/g, '').slice(0, length);
}

export function newSessionId(): string {
  return `ses_${shortId(12)}`;
}

export function newMemoryId(): string {
  return `mem_${shortId(12)}`;
}

export function newSkillId(slug: string): string {
  return `skill_${slug}`;
}

export function newScheduleId(): string {
  return `job_${shortId(10)}`;
}
