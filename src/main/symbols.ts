/** Déclarations de tout un dossier ; un fichier inchangé n'est pas relu. */
import { readFile, stat } from 'node:fs/promises';
import { languageOf } from '../shared/language';
import { type CodeSymbol, symbolsIn } from '../shared/symbols';
import { decode } from './encoding';
import { allFiles, skipper } from './files';
import { relative } from './paths';

export interface FileSymbols {
  path: string;
  symbols: CodeSymbol[];
}
const BATCH = 64;
const MAX_SIZE = 2 << 20;
/** Code des dépendances recopié dans le projet. */
export const DEPENDENCY = /(^|\/)(vendor|site-packages|dist-packages)\/|^local\/lib\/perl5\//;

export class SymbolIndex {
  private known = new Map<string, { version: string; symbols: CodeSymbol[] }>();

  constructor(private readonly root: string) {}

  /** `unsaved` : texte des fichiers modifiés dans l'éditeur ; `skip` : chemins à laisser de côté. */
  async list(unsaved: Record<string, string>, skip: string[]): Promise<FileSymbols[]> {
    const skipped = skipper(skip);
    const files = (await allFiles(this.root)).filter((path) => {
      const name = relative(this.root, path);
      return languageOf(path) && !DEPENDENCY.test(name) && !skipped(name);
    }).sort();
    const next: typeof this.known = new Map();
    const out: FileSymbols[] = [];
    for (let i = 0; i < files.length; i += BATCH) {
      const batch = await Promise.all(files.slice(i, i + BATCH).map(async (path) => {
        const language = languageOf(path)!;
        if (Object.hasOwn(unsaved, path)) return { path, symbols: symbolsIn(language, unsaved[path]) };
        const info = await stat(path).catch(() => null);
        if (!info || info.size > MAX_SIZE) return null;
        const version = `${info.mtimeMs} ${info.size}`;
        let entry = this.known.get(path);
        if (entry?.version !== version) {
          const text = await readFile(path).then((data) => decode(data)?.text, () => undefined);
          if (text === undefined) return null;
          entry = { version, symbols: symbolsIn(language, text) };
        }
        next.set(path, entry!);
        return { path, symbols: entry!.symbols };
      }));
      for (const f of batch) if (f?.symbols.length) out.push(f);
    }
    this.known = next;
    return out;
  }
}
