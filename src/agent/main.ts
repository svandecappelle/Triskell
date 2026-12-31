/** Agent lancé par SSH sur le serveur : ouvre le dossier là-bas et répond à l'IDE, une ligne JSON par message. */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { loadShellEnv } from '../main/env';
import { LoadMeter } from '../main/load';
import { homedir, join, realpath, tmpdir } from '../main/paths';
import { userSettings } from '../main/settings';
import { createWorkspace } from '../main/workspace';
import { AGENT_READY, type AgentRequest } from '../shared/agent';
import { encodeLine, jsonLines } from '../shared/json-lines';
import type { Settings } from '../shared/types';
import { serverPorts } from './ports';
import { trash } from './trash';
import { tr } from '../shared/i18n';

/** Sans nouvelle de l'IDE, le poste a disparu sans fermer la connexion. */
const SILENCE = 10 * 60_000;

const send = (msg: unknown) => void process.stdout.write(encodeLine(msg));
const runDir = mkdtempSync(join(tmpdir(), 'triskell-'));
let fromDesk: Partial<Settings> = {};
const { methods, control } = createWorkspace({
  emit: (event, payload) => send({ event, payload }),
  trash,
  // Les programmes du poste n'ont pas de sens ici : ceux du serveur les remplacent.
  userSettings: () => {
    const { tools = {}, containers = '', databases = {} } = userSettings();
    return { ...fromDesk, tools, containers, databases };
  },
  runDir,
});

const meter = new LoadMeter(tr`Agent Triskell`);
const home = (path: string) => path.replace(/^~(?=\/|$)/, homedir());
const own = {
  ping: () => null,
  /** Chemin réel d'un dossier. */
  folder(path: string): string {
    const real = realpath(home(path));
    if (!statSync(real).isDirectory()) throw new Error(tr`Ce n’est pas un dossier : ${path}`);
    return real;
  },
  async subfolders(path: string): Promise<{ path: string; names: string[] }> {
    const real = own.folder(path);
    const entries = await readdir(real, { withFileTypes: true });
    const kept = await Promise.all(entries.map(async (e) => e.isDirectory() || (e.isSymbolicLink() && (await stat(join(real, e.name)).then((s) => s.isDirectory(), () => false)))));
    return { path: real, names: entries.filter((_, i) => kept[i]).map((e) => e.name).sort((a, b) => Number(a.startsWith('.')) - Number(b.startsWith('.')) || a.localeCompare(b)) };
  },
  ports: serverPorts,
  load: () => meter.read(control.programs()),
  userSettings: (settings: Partial<Settings>) => void (fromDesk = settings),
  open: control.open,
  addFolder: control.addFolder,
  removeFolder: control.removeFolder,
  termPrepare: control.termPrepare,
};
const table = { ...methods, ...own } as Record<string, (...args: any[]) => unknown>;

let watchdog: NodeJS.Timeout | undefined;
let leaving = false;
function leave(): void {
  if (leaving) return;
  leaving = true;
  clearTimeout(watchdog);
  control.close();
  rmSync(runDir, { recursive: true, force: true });
  // Processes laisse 3 s aux programmes avant de les tuer.
  setTimeout(() => process.exit(0), 3500);
}
const alive = () => {
  clearTimeout(watchdog);
  watchdog = setTimeout(leave, SILENCE);
};

async function answer({ id, method, args }: AgentRequest): Promise<void> {
  try {
    if (!Object.hasOwn(table, method)) throw new Error(tr`Méthode inconnue : ${method}`);
    // JSON change « undefined » en null dans une liste.
    send({ id, result: await table[method](...args.map((a) => a ?? undefined)) });
  } catch (e) {
    send({ id, error: e instanceof Error ? e.message : String(e) });
  }
}

process.on('SIGHUP', leave);
process.on('SIGTERM', leave);
process.stdout.on('error', leave);
void loadShellEnv().then(() => {
  const receive = jsonLines((msg) => void answer(msg));
  process.stdin.setEncoding('utf8').on('data', (d: string) => (alive(), receive(d))).on('end', leave).on('error', leave);
  alive();
  process.stdout.write(`\n${AGENT_READY}\n`);
});
