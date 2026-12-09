import { ToolError } from '../util/errors.js';

export function recordArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new ToolError('Tool arguments must be a JSON object.');
  }
  return args as Record<string, unknown>;
}

export function requiredString(args: unknown, key: string, maxLength = 200_000): string {
  const value = recordArgs(args)[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new ToolError(`Argument "${key}" is required and must be a non-empty string.`);
  }
  if (value.length > maxLength) {
    throw new ToolError(`Argument "${key}" is too long (${value.length} > ${maxLength}).`);
  }
  return value;
}

export function optionalString(args: unknown, key: string, fallback?: string): string | undefined {
  const value = recordArgs(args)[key];
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') throw new ToolError(`Argument "${key}" must be a string.`);
  return value;
}

export function optionalNumber(args: unknown, key: string, fallback?: number): number | undefined {
  const value = recordArgs(args)[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new ToolError(`Argument "${key}" must be a number.`);
  }
  return value;
}

export function optionalBoolean(args: unknown, key: string, fallback = false): boolean {
  const value = recordArgs(args)[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new ToolError(`Argument "${key}" must be a boolean.`);
  return value;
}

export function optionalStringArray(args: unknown, key: string): string[] | undefined {
  const value = recordArgs(args)[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new ToolError(`Argument "${key}" must be an array of strings.`);
  }
  return value as string[];
}

export const objectSchema = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
