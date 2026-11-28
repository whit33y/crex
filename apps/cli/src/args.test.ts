import { describe, expect, it } from 'vitest';
import { parseCommand, UsageError } from './args';

describe('parseCommand', () => {
  it('shows help when no command is given', () => {
    expect(parseCommand([])).toEqual({ name: 'help' });
  });

  it('runs migrations before serving unless disabled', () => {
    expect(parseCommand(['serve'])).toEqual({ name: 'serve', migrate: true });
    expect(parseCommand(['serve', '--no-migrate'])).toEqual({ name: 'serve', migrate: false });
  });

  it('accepts --version and --help flags', () => {
    expect(parseCommand(['--version'])).toEqual({ name: 'version' });
    expect(parseCommand(['serve', '-h'])).toEqual({ name: 'help' });
  });

  it('rejects unknown commands and options', () => {
    expect(() => parseCommand(['deploy'])).toThrow(UsageError);
    expect(() => parseCommand(['serve', '--port', '1'])).toThrow();
  });
});
