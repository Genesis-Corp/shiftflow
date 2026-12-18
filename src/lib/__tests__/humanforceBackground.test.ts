import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8');
describe('background sync launch configuration', () => {
  it('only opens a browser window for explicit session setup', () => {
    const script = read('automation/humanforce-sync.mjs');
    expect(script).toContain('chromium.launch({ headless: !setupSession })');
  });
  it('runs scheduled PowerShell through the hidden host and waits for completion', () => {
    const installer = read('automation/windows/Install-SyncTask.ps1');
    const host = read('automation/windows/Run-HiddenSync.vbs');
    expect(installer).toContain('Run-HiddenSync.vbs');
    expect(installer).toContain('New-ScheduledTaskAction -Execute $hostPath');
    expect(host).toContain('shell.Run(command, 0, True)');
    expect(host).toContain('WScript.Quit code');
  });
});
