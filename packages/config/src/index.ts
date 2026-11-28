/**
 * @crex/config – Config schemas, layer merging, .crex.yaml and PR override parsing.
 * See docs/03-specyfikacja-mvp.md (7.2) and D34.
 */
export { ConfigError, parseCrexYaml, type ParsedCrexYaml } from './crex-yaml';
export { DEFAULT_IGNORE, defaultEffectiveConfig, defaultReviewSettings } from './defaults';
export { matchesAnyPath, matchesPath } from './path-match';
export { createCrexYamlSource, CREX_YAML, type CrexYamlSourceOptions } from './source';
