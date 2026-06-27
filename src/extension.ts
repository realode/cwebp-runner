import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

type RunResult = { code: number | null; stderr: string; error?: string };

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand(
    'cwebpRunner.convert',
    async (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => {
      const config = vscode.workspace.getConfiguration('cwebpRunner');
      const binaryPath = config.get<string>('binaryPath', 'cwebp');
      const defaultArgs = config.get<string[]>('defaultArgs', ['-q', '80', '-mt']);
      const skipIfExists = config.get<boolean>('skipIfExists', true);
      const configuredExtensions = config.get<string[]>('supportedExtensions', ['.png', '.jpg', '.jpeg', '.tif', '.tiff']);
      const supportedExtensions = new Set(configuredExtensions.map(ext => ext.toLowerCase()));

      const files = await resolveFiles(uri, selectedUris, supportedExtensions);
      if (!files.length) {
        vscode.window.showWarningMessage('No supported image files selected.');
        return;
      }

      const output = vscode.window.createOutputChannel('cwebp Runner');
      output.clear();

      const stats = { converted: 0, skipped: 0, failed: 0, totalInputBytes: 0, totalOutputBytes: 0 };

      for (const file of files) {
        const parsed = path.parse(file.fsPath);
        const outputPath = path.join(parsed.dir, `${parsed.name}.webp`);
        const label = parsed.base;

        if (skipIfExists && fs.existsSync(outputPath)) {
          output.appendLine(`${label}  →  skipped (already exists)`);
          stats.skipped += 1;
          continue;
        }

        const args = [...defaultArgs, file.fsPath, '-o', outputPath];
        const result = await runProcess(binaryPath, args);

        if (result.code === 0) {
          const inputBytes = fs.statSync(file.fsPath).size;
          const outputBytes = parseOutputBytes(result.stderr);
          if (outputBytes !== null) {
            stats.totalInputBytes += inputBytes;
            stats.totalOutputBytes += outputBytes;
            const pct = Math.round((1 - outputBytes / inputBytes) * 100);
            output.appendLine(`${label}  →  ${formatBytes(inputBytes)} → ${formatBytes(outputBytes)} (${pct}% smaller)`);
          } else {
            output.appendLine(`${label}  →  converted`);
          }
          stats.converted += 1;
        } else {
          const reason = result.error ?? `exit code ${result.code}`;
          output.appendLine(`${label}  →  FAILED (${reason})`);
          if (result.stderr) {
            output.append(result.stderr);
          }
          output.show(true);
          stats.failed += 1;
        }
      }

      let message = `Converted ${stats.converted}, skipped ${stats.skipped}, failed ${stats.failed}.`;
      if (stats.totalInputBytes > 0) {
        const pct = Math.round((1 - stats.totalOutputBytes / stats.totalInputBytes) * 100);
        message += ` Avg reduction: ${pct}%`;
      }

      if (stats.failed > 0) {
        const action = await vscode.window.showWarningMessage(message, 'Show Log');
        if (action === 'Show Log') { output.show(true); }
      } else {
        const action = await vscode.window.showInformationMessage(message, 'Show Log');
        if (action === 'Show Log') { output.show(true); }
      }
    }
  );

  context.subscriptions.push(disposable);
}

export function deactivate(): void {}

async function resolveFiles(
  uri: vscode.Uri | undefined,
  selectedUris: vscode.Uri[] | undefined,
  supportedExtensions: Set<string>
): Promise<vscode.Uri[]> {
  let files: vscode.Uri[] = [];

  if (selectedUris && selectedUris.length > 0) {
    files = selectedUris;
  } else if (uri) {
    files = [uri];
  } else {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
      filters: {
        Images: Array.from(supportedExtensions).map(ext => ext.replace(/^\./, ''))
      }
    });

    if (!picked?.length) {
      return [];
    }

    files = picked;
  }

  const deduped = new Map<string, vscode.Uri>();
  for (const file of files) {
    const ext = path.extname(file.fsPath).toLowerCase();
    if (supportedExtensions.has(ext)) {
      deduped.set(file.fsPath, file);
    }
  }

  return Array.from(deduped.values());
}

function runProcess(binaryPath: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(binaryPath, args, { shell: false });

    let stderr = '';
    child.stderr.on('data', data => { stderr += data.toString(); });
    child.stdout.resume();

    child.on('error', err => {
      resolve({ code: -1, stderr, error: err.message });
    });

    child.on('close', code => {
      resolve({ code, stderr });
    });
  });
}

function parseOutputBytes(stderr: string): number | null {
  const match = stderr.match(/^Output:\s+(\d+)\s+bytes/m);
  return match ? parseInt(match[1], 10) : null;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) { return `${(bytes / 1_000_000).toFixed(1)} MB`; }
  if (bytes >= 1_000) { return `${(bytes / 1_000).toFixed(0)} KB`; }
  return `${bytes} B`;
}
