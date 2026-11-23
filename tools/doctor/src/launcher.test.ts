import { describe, expect, it } from 'vitest';

interface LauncherModule {
  BUILD_FIRST_LINE: string;
  launch: (options: { distUrl: string; writeErr: (text: string) => void }) => Promise<number>;
}

const launcherUrl = new URL('../bin/launcher.mjs', import.meta.url).href;

describe('launcher', () => {
  it('prints the fixed line and returns exit code 1 when dist is missing', async () => {
    const { launch, BUILD_FIRST_LINE } = (await import(/* @vite-ignore */ launcherUrl)) as LauncherModule;
    const missing = new URL('./no-such-dist/main.js', import.meta.url).href;
    let err = '';
    const code = await launch({ distUrl: missing, writeErr: (text) => (err += text) });
    expect(BUILD_FIRST_LINE).toBe('Run "pnpm build" first.');
    expect(err).toBe('Run "pnpm build" first.\n');
    expect(code).toBe(1);
  });
});
