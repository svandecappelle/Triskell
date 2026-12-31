/** Références et renommage Perl sur tout un dossier, à partir de la lecture de chaque fichier. */
import { isBuiltin, isSpecial, type Occurrence, type Scan, scan } from './scan';
import { tr } from '../shared/i18n';

export interface Place {
  path: string;
  start: number;
  end: number;
  decl?: boolean;
  /** Appel de méthode sur un objet de classe inconnue. */
  unsure?: boolean;
}
export interface Rename {
  places: Place[];
  warnings: string[];
}
/** Une même clé désigne une même variable, fonction ou classe. */
interface Target {
  key: string;
  unsure?: boolean;
}
interface Class {
  parents: Set<string>;
  subs: Set<string>;
  attributes: Set<string>;
}

/** Appelées par Perl lui-même. */
const RESERVED = /^(?:BEGIN|END|INIT|CHECK|UNITCHECK|AUTOLOAD|DESTROY|CLONE|CLONE_SKIP|BUILD|BUILDARGS|DEMOLISH|import|unimport|main|TIE[A-Z]+|FETCH|STORE|DELETE|CLEAR|EXISTS|FIRSTKEY|NEXTKEY|SCALAR|READ|READLINE|GETC|WRITE|PRINT|PRINTF|CLOSE|EOF)$/;
/** Parents qui n'appellent pas les méthodes de leurs enfants. */
const PLAIN_PARENTS = new Set(['Exporter', 'DynaLoader', 'XSLoader', 'UNIVERSAL']);

export class Project {
  private readonly classes = new Map<string, Class>();
  private readonly scans = new Map<string, Scan>();
  /** Classe → représentant du groupe lié par héritage. */
  private readonly groups = new Map<string, string>();
  /** Nom de fonction → groupes qui la définissent. */
  private readonly families = new Map<string, Set<string>>();
  private readonly exports = new Map<string, { byDefault: Set<string>; all: Set<string> }>();

  constructor(files: Iterable<[path: string, text: string, scan?: Scan]>) {
    for (const [path, text, known] of files) this.scans.set(path, known ?? scan(text));
    for (const [path, s] of this.scans) {
      for (const [name, parents] of s.packages) parents.forEach((p) => this.class(name, path).parents.add(p));
      for (const [name, e] of s.exports) {
        const all = this.exports.get(name) ?? { byDefault: new Set(), all: new Set() };
        e.byDefault.forEach((n) => all.byDefault.add(n));
        e.all.forEach((n) => all.all.add(n));
        this.exports.set(name, all);
      }
      for (const o of s.occurrences) {
        if (o.kind !== 'sub' || !o.decl) continue;
        const [pkg, name] = split(o.name);
        const c = this.class(pkg, path);
        c.subs.add(name);
        if (o.attribute) c.attributes.add(name);
      }
    }
    for (const [id, c] of this.classes) for (const p of c.parents) if (this.classes.has(p)) this.groups.set(this.group(id), this.group(p));
    for (const [id, c] of this.classes) {
      for (const name of c.subs) {
        if (!this.families.has(name)) this.families.set(name, new Set());
        this.families.get(name)!.add(this.group(id));
      }
    }
  }

  /** Chaque script a son propre paquet « main ». */
  private id = (pkg: string, path: string) => (pkg === 'main' ? `main@${path}` : pkg);

  private class(pkg: string, path: string): Class {
    const id = this.id(pkg, path);
    let c = this.classes.get(id);
    if (!c) this.classes.set(id, (c = { parents: new Set(), subs: new Set(), attributes: new Set() }));
    return c;
  }

  private group(id: string): string {
    let at = id;
    while (this.groups.has(at) && this.groups.get(at) !== at) at = this.groups.get(at)!;
    return at;
  }

  private defined(pkg: string, name: string, path: string): Target | undefined {
    const id = this.id(pkg, path);
    if (!this.classes.has(id)) return undefined;
    const group = this.group(id);
    return this.families.get(name)?.has(group) ? { key: `sub ${group} ${name}` } : undefined;
  }

  private targets(path: string, o: Occurrence): Target[] {
    switch (o.kind) {
      case 'lexical':
        return [{ key: `my ${path} ${o.id}` }];
      case 'global': {
        const [pkg, name] = split(o.name.slice(1));
        const from = this.imported(path, o, `${o.name[0]}${name}`);
        return [{ key: `our ${o.name[0]}${this.id(from ?? pkg, path)}::${name}` }];
      }
      case 'package':
        return [{ key: `package ${o.name}` }];
      case 'method': {
        if (o.receiver !== undefined) return [this.defined(o.receiver, o.name, path) ?? { key: `ailleurs ${o.receiver}::${o.name}` }];
        return [...(this.families.get(o.name) ?? [])].map((group) => ({ key: `sub ${group} ${o.name}`, unsure: true }));
      }
      case 'sub': {
        const [pkg, name] = split(o.name);
        if (pkg) {
          const found = this.defined(pkg, name, path);
          // « Foo::Bar » sans parenthèses est aussi un nom de classe.
          if (!found && this.classes.has(o.name)) return [{ key: `package ${o.name}` }];
          return [found ?? { key: `ailleurs ${o.name}` }];
        }
        // Un nom inconnu n'est pas forcément une fonction : descripteur, étiquette, mot-clé d'un module…
        const own = this.classes.get(this.id(o.pkg, path))?.subs.has(name) ? o.pkg : this.imported(path, o, name);
        const found = own && this.defined(own, name, path);
        return found ? [found] : [];
      }
    }
  }

  /** Module du projet d'où vient un nom importé. */
  private imported(path: string, o: Occurrence, name: string): string | undefined {
    return this.scans.get(path)!.uses.find((u) => {
      const e = this.exports.get(u.module);
      if (u.pkg !== o.pkg || !e) return false;
      const tags = u.names.some((n) => /^[:/]/.test(n));
      const listed = u.names.some((n) => n === name || n === `&${name}`);
      return listed || (tags && e.all.has(name)) || (u.names.length === 0 && u.bare && e.byDefault.has(name));
    })?.module;
  }

  /** Occurrence sous le curseur, sigle compris. */
  at(path: string, offset: number): Occurrence | undefined {
    const list = this.scans.get(path)?.occurrences ?? [];
    return list.find((o) => o.start <= offset && offset <= o.end) ?? list.find((o) => /^(?:lexical|global)$/.test(o.kind) && o.start === offset + 1);
  }

  private find(path: string, offset: number): { o: Occurrence; keys: Set<string>; unsure: boolean } | undefined {
    const o = this.at(path, offset);
    if (!o) return undefined;
    const targets = this.targets(path, o);
    return { o, keys: new Set(targets.map((t) => t.key)), unsure: targets.some((t) => t.unsure) };
  }

  references(path: string, offset: number): Place[] {
    const found = this.find(path, offset);
    if (!found?.keys.size) return [];
    const out = new Map<string, Place>();
    for (const [file, s] of this.scans) {
      for (const o of s.occurrences) {
        const name = split(o.name)[1];
        // Évite de résoudre tout le projet : le nom suffit à écarter presque tout.
        if (o.kind !== 'package' && name !== split(found.o.name)[1] && o.kind !== found.o.kind) continue;
        const hit = this.targets(file, o).find((t) => found.keys.has(t.key));
        if (hit) out.set(`${file}\0${o.start}`, { path: file, start: o.start, end: o.end, ...(o.decl && { decl: true }), ...(hit.unsure && { unsure: true }) });
      }
    }
    return [...out.values()].sort((a, b) => a.path.localeCompare(b.path) || a.start - b.start);
  }

  /** `texts` : texte de chaque fichier. Lève une erreur plutôt que de changer le sens du code. */
  rename(path: string, offset: number, wanted: string, texts: Map<string, string>, where: (p: Place) => string): Rename {
    const found = this.find(path, offset);
    if (!found?.keys.size) throw new Error(tr`Rien à renommer ici`);
    const { o, keys } = found;
    const variable = o.kind === 'lexical' || o.kind === 'global';
    const old = split(variable ? o.name.slice(1) : o.name)[1];
    const newName = variable && /^[$@%]/.test(wanted) ? wanted.slice(1) : wanted;
    if (variable && wanted !== newName && wanted[0] !== o.name[0]) throw new Error(tr`« ${o.name[0]}${old} » ne peut pas devenir « ${wanted} » : le sigle changerait`);
    if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(newName)) throw new Error(tr`« ${wanted} » n’est pas un nom Perl`);
    const [key] = keys;
    if (key.startsWith('package ')) throw new Error(tr`Un paquet ne se renomme pas ici : son fichier devrait être déplacé`);
    if (found.unsure && keys.size > 1) throw new Error(tr`Plusieurs classes définissent « ${old} » : renommez depuis la déclaration voulue`);
    if (key.startsWith('ailleurs ')) throw new Error(tr`« ${old} » est défini hors du projet`);
    if (o.kind === 'global' && (isSpecial(old) || /^(?:ISA|EXPORT|EXPORT_OK|EXPORT_TAGS|VERSION|AUTOLOAD)$/.test(old))) throw new Error(tr`« ${old} » est réservé par Perl`);
    if (!variable && (RESERVED.test(old) || RESERVED.test(newName))) throw new Error(tr`« ${RESERVED.test(old) ? old : newName} » est réservé par Perl`);
    if (!variable && isBuiltin(newName)) throw new Error(tr`« ${newName} » est une fonction de Perl`);
    if (newName === old) return { places: [], warnings: [] };

    const all = this.references(path, offset);
    if (!all.some((p) => p.decl)) {
      if (o.kind !== 'global') throw new Error(tr`Déclaration de « ${old} » introuvable`);
      if (!this.classes.has(split(o.name.slice(1))[0]) && split(o.name.slice(1))[0] !== 'main') throw new Error(tr`« ${o.name} » appartient à un paquet hors du projet`);
    }
    const group = key.startsWith('sub ') ? key.split(' ')[1] : '';
    const members = group ? [...this.classes].filter(([id]) => this.group(id) === group) : [];
    if (members.some(([, c]) => c.attributes.has(old))) throw new Error(tr`« ${old} » est un attribut (has) : son nom sert aussi au constructeur`);
    // Un objet inconnu peut être d'une autre classe : on n'y touche que si une seule définit ce nom.
    const alone = !group || this.families.get(old)!.size === 1;
    const places = all.filter((p) => !p.unsure || alone);
    this.verify(path, offset, places, newName, texts, old);

    const warnings: string[] = [];
    const list = (p: Place[]) => `${p.slice(0, 5).map(where).join(', ')}${p.length > 5 ? tr`… (${p.length} en tout)` : ''}`;
    const unsure = all.filter((p) => p.unsure);
    if (unsure.length) warnings.push(alone ? tr`Appels renommés sans connaître la classe de l’objet, à vérifier : ${list(unsure)}` : tr`Appels laissés tels quels, la classe de l’objet est inconnue : ${list(unsure)}`);
    if (group) {
      const outside = new Set(members.flatMap(([, c]) => [...c.parents]).filter((p) => !this.classes.has(p) && !PLAIN_PARENTS.has(p)));
      if (outside.size) warnings.push(tr`Classe parente hors du projet, qui peut appeler « ${old} » : ${[...outside].join(', ')}`);
      const mine = new Set(places.map((p) => `${p.path}\0${p.start}`));
      const others: Place[] = [];
      for (const [file, s] of this.scans) {
        for (const w of s.words) if (w.name === old) others.push({ path: file, start: w.start, end: w.start + old.length });
        // Fonction appelée sans être trouvée : fichier chargé par « require », import fabriqué à la volée…
        for (const x of s.occurrences) if (x.kind === 'sub' && x.name === old && !mine.has(`${file}\0${x.start}`) && !this.targets(file, x).length && /^\s*\(/.test(texts.get(file)!.slice(x.end, x.end + 10))) others.push({ path: file, start: x.start, end: x.end });
      }
      if (others.length) warnings.push(tr`« ${old} » figure aussi ici, sans lien certain : ${list(others)}`);
    }
    return { places, warnings };
  }

  /** Relit le projet une fois renommé : chaque occurrence doit encore désigner la même chose, et rien d'autre. */
  private verify(path: string, offset: number, places: Place[], newName: string, texts: Map<string, string>, old: string): void {
    const edits = Map.groupBy(places, (p) => p.path);
    const moved = new Map<string, Set<number>>();
    let at = offset;
    const files = [...this.scans].map(([file, s]): [string, string, Scan?] => {
      const list = edits.get(file);
      const text = texts.get(file)!;
      if (!list) return [file, text, s];
      let out = '';
      let from = 0;
      const starts = new Set<number>();
      for (const p of list) {
        out += text.slice(from, p.start);
        starts.add(out.length);
        if (file === path && p.start <= offset + 1 && offset <= p.end) at = out.length;
        out += newName;
        from = p.end;
      }
      moved.set(file, starts);
      return [file, out + text.slice(from)];
    });
    const after = new Project(files).references(path, at);
    const kept = new Set(after.map((p) => `${p.path}\0${p.start}`));
    const lost = [...moved].some(([file, starts]) => [...starts].some((s) => !kept.has(`${file}\0${s}`)));
    if (lost || after.some((p) => !p.unsure && !moved.get(p.path)?.has(p.start))) throw new Error(tr`« ${newName} » existe déjà : renommer « ${old} » changerait le sens du code`);
  }
}

/** « A::B::nom » : paquet et nom. */
function split(name: string): [string, string] {
  const at = name.lastIndexOf('::');
  return at < 0 ? ['', name] : [name.slice(0, at), name.slice(at + 2)];
}
