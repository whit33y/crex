import { FOCUS_AREAS, type FocusArea, type FocusWeight, type EffectiveConfig } from '@crex/core';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { defaultEffectiveConfig } from './defaults';

/** `.crex.yaml` cannot be used. The message names the file and the key at fault. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export interface ParsedCrexYaml {
  config: EffectiveConfig;
  /** Problems that do not stop the review run, such as unknown keys. */
  warnings: string[];
}

const focusWeight = z.enum(['off', 'low', 'medium', 'high']).optional();
const focusSchema = z.strictObject(
  Object.fromEntries(FOCUS_AREAS.map((area) => [area, focusWeight])) as Record<
    FocusArea,
    typeof focusWeight
  >,
);

/** The M1 keys of `.crex.yaml` (D34). Strict, so unknown keys show up as issues. */
const crexYamlSchema = z.strictObject({
  version: z.literal(1).nullish(),
  language: z.string().min(1).nullish(),
  review: z
    .strictObject({
      focus: focusSchema.nullish(),
      ignore: z.array(z.string().min(1)).nullish(),
      paths: z
        .array(z.strictObject({ path: z.string().min(1), instructions: z.string().min(1) }))
        .nullish(),
    })
    .nullish(),
  triggers: z
    .strictObject({
      skipDrafts: z.boolean().nullish(),
      skipAuthors: z.array(z.string().min(1)).nullish(),
    })
    .nullish(),
});

type CrexYaml = z.infer<typeof crexYamlSchema>;

/**
 * Parses the text of `.crex.yaml` into the effective config of a review run: defaults with the
 * file on top. `review.ignore` is appended to the default list; other values replace the
 * defaults. Unknown keys become warnings; anything else invalid throws a `ConfigError`.
 */
export function parseCrexYaml(text: string, fileName = '.crex.yaml'): ParsedCrexYaml {
  let raw: unknown;
  try {
    raw = parseYaml(text) ?? {};
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${fileName} is not valid YAML: ${detail.trimEnd()}`);
  }

  const warnings: string[] = [];
  let result = crexYamlSchema.safeParse(raw);
  if (!result.success) {
    const unknown = result.error.issues.filter((issue) => issue.code === 'unrecognized_keys');
    const invalid = result.error.issues.find((issue) => issue.code !== 'unrecognized_keys');
    if (invalid) {
      throw new ConfigError(`${fileName}: ${formatPath(invalid.path)}: ${invalid.message}`);
    }
    for (const issue of unknown) {
      for (const key of issue.keys) {
        warnings.push(`${fileName}: unknown key ${formatPath([...issue.path, key])} is ignored`);
        deleteAt(raw, issue.path, key);
      }
    }
    result = crexYamlSchema.safeParse(raw);
    if (!result.success) throw new ConfigError(`${fileName}: ${result.error.message}`);
  }

  return { config: toEffectiveConfig(result.data), warnings };
}

function toEffectiveConfig(file: CrexYaml): EffectiveConfig {
  const defaults = defaultEffectiveConfig();
  return {
    settings: {
      language: file.language ?? defaults.settings.language,
      focus: Object.fromEntries(
        FOCUS_AREAS.map((area) => [
          area,
          file.review?.focus?.[area] ?? defaults.settings.focus[area],
        ]),
      ) as Record<FocusArea, FocusWeight>,
      paths: file.review?.paths ?? defaults.settings.paths,
    },
    ignore: [...defaults.ignore, ...(file.review?.ignore ?? [])],
    triggers: {
      skipDrafts: file.triggers?.skipDrafts ?? defaults.triggers.skipDrafts,
      skipAuthors: file.triggers?.skipAuthors ?? defaults.triggers.skipAuthors,
    },
  };
}

/** `['review', 'paths', 0, 'path']` -> `review.paths[0].path`. */
function formatPath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return 'the top level';
  return path
    .map((segment, i) =>
      typeof segment === 'number' ? `[${segment}]` : `${i === 0 ? '' : '.'}${String(segment)}`,
    )
    .join('');
}

function deleteAt(root: unknown, path: readonly PropertyKey[], key: string): void {
  let node = root;
  for (const segment of path) node = (node as Record<PropertyKey, unknown>)[segment];
  delete (node as Record<string, unknown>)[key];
}
