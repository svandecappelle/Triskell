import { WINDOWS } from './paths';
import { spawn, stopTree } from './spawn';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
  /** De la sortie ; « latin1 » garde chaque octet, pour un texte dont on ignore l'encodage. */
  encoding?: BufferEncoding;
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
  signal?: AbortSignal;
}

/** Lance un programme sans shell ; ne rejette que si le lancement échoue. */
export function exec(command: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Sous Windows, « signal » n'arrêterait que ce programme, pas ceux qu'il a lancés.
      signal: WINDOWS ? undefined : options.signal,
    });
    const stop = () => stopTree(child);
    if (WINDOWS) options.signal?.addEventListener('abort', stop, { once: true });
    if (WINDOWS && options.signal?.aborted) stop();
    let stdout = '';
    let stderr = '';
    child.stdout!.setEncoding(options.encoding ?? 'utf8').on('data', (d: string) => {
      stdout += d;
      options.onStdout?.(d);
    });
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
      options.onStderr?.(d);
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(options.input);
    child.on('error', (e) => (e.name === 'AbortError' ? resolve({ code: -1, stdout, stderr }) : reject(e)));
    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', stop);
      resolve({ code: WINDOWS && options.signal?.aborted ? -1 : (code ?? -1), stdout, stderr });
    });
  });
}

/** Regroupe un flux en lignes complètes. */
export function lines(onLine: (line: string) => void): (chunk: string) => void {
  let rest = '';
  return (chunk) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop()!;
    parts.forEach(onLine);
  };
}
