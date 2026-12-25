/**
 * Lecture d'un fichier Perl sans l'exécuter : variables avec leur portée, fonctions, méthodes, paquets.
 * Perl ne s'analyse pas parfaitement sans le lancer ; dans le doute, rien n'est signalé.
 */
export interface Occurrence {
  start: number;
  end: number;
  /**
   * lexical : `name` = sigle et nom, `id` = position de la déclaration ; global : « $Paquet::nom » ;
   * sub : fonction, avec son paquet s'il est écrit ; method : appel par « -> » ; package : nom de paquet.
   */
  kind: 'lexical' | 'global' | 'sub' | 'method' | 'package';
  name: string;
  /** Paquet courant. */
  pkg: string;
  id?: number;
  decl?: boolean;
  /** Attribut Moo ou Moose, qui sert aussi de clé au constructeur. */
  attribute?: boolean;
  /** Classe à gauche de « -> », si elle est connue. */
  receiver?: string;
}
export interface Scan {
  occurrences: Occurrence[];
  /** Paquets déclarés, avec leurs parents. */
  packages: Map<string, Set<string>>;
  /** Modules chargés ; `names` : ce qui est demandé, vide pour l'export par défaut. */
  uses: { pkg: string; module: string; names: string[]; bare: boolean }[];
  /** Noms exportés : par défaut, ou sur demande. */
  exports: Map<string, { byDefault: Set<string>; all: Set<string> }>;
  /** Chaînes qui ne contiennent qu'un nom. */
  words: { name: string; start: number }[];
}

interface Lexical {
  id: number;
  /** `our` : variable globale désignée. */
  global?: string;
  /** Classe dont elle est un objet ; vide si elle en change. */
  type?: string;
}
interface Scope {
  vars: Map<string, Lexical>;
  pkg: string;
}
/** Instruction en cours : ses « my » ne sont visibles qu'à la suivante. */
interface Statement {
  pending: [string, Lexical][];
  depth: number;
  /** En-tête de if, for, sub… : sa portée couvre l'en-tête et ses blocs. */
  header?: 'control' | 'named' | 'value';
}
type Brace = 'subscript' | 'cast' | 'hash' | 'statement' | 'value' | 'list' | 'header';
interface Frame {
  open: string;
  brace?: Brace;
  context?: Context;
}
interface Context {
  kind: 'use' | 'constant' | 'parent' | 'vars' | 'export' | 'modifier' | 'has' | 'overload';
  depth: number;
  target: string;
  use?: Scan['uses'][number];
  byDefault?: boolean;
  /** has : dernier mot avant « => », une fois l'attribut nommé. */
  option?: string;
}
interface Previous {
  /** start : début d'instruction ; op : un terme est attendu ; value et variable : un opérateur l'est. */
  type: 'start' | 'op' | 'word' | 'value' | 'variable';
  text: string;
  start: number;
}

const set = (words: string) => new Set(words.split(/\s+/));
/** Mots suivis d'un terme : « / » y commence un motif, « % » un hachage. */
const TERM = set(`and or not xor x lt gt le ge eq ne cmp isa if elsif unless while until for foreach when return print printf say push unshift split grep map join
  sort reverse keys values each defined ref scalar delete exists die warn unlink open close chomp chop chdir mkdir rmdir opendir sprintf lc uc lcfirst ucfirst length
  abs int sqrt log exp sin cos hex oct ord chr pack unpack splice bless eval do undef local wait waitpid system exec require else lock study pos quotemeta index rindex substr sleep exit`);
const BUILTIN = new Set([...TERM, ...set(`accept alarm atan2 bind binmode caller chmod chown chroot closedir connect continue crypt dbmclose dbmopen dump endgrent endhostent endnetent endprotoent
  endpwent endservent eof fcntl fileno flock fork format formline getc getgrent getgrgid getgrnam gethostbyaddr gethostbyname getlogin getpeername getpgrp getppid getpriority getpwent getpwnam getpwuid
  getsockname getsockopt glob gmtime goto ioctl kill last link listen localtime lstat msgctl msgget msgrcv msgsnd my next no our package pipe pop prototype rand read readdir readline readlink readpipe recv
  redo rename reset rewinddir seek seekdir select semctl semget semop send setpgrp setpriority setsockopt shift shmctl shmget shmread shmwrite shutdown socket socketpair srand stat state sub symlink syscall
  sysopen sysread sysseek syswrite tell telldir tie tied time times truncate umask untie use utime vec wantarray write __FILE__ __LINE__ __PACKAGE__ __SUB__ STDIN STDOUT STDERR BEGIN END INIT CHECK UNITCHECK`)]);
const CONTROL = set('if unless while until for foreach given when');
const QUOTES = set('q qq qw qr qx m s tr y');
const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
const SPECIAL = set('_ 0 a b ENV ARGV INC STDIN STDOUT STDERR ARGVOUT');
const WORD = /[\p{L}_][\p{L}\p{N}_]*(?:::[\p{L}\p{N}_]+)*(?:::(?![\p{L}\p{N}_]))?/uy;
const NAME = /(?:::)?[\p{L}_][\p{L}\p{N}_]*(?:::[\p{L}\p{N}_]+)*(?:::(?![\p{L}\p{N}_$]))?/uy;
const BRACED = /\{\s*((?:::)?[\p{L}_][\p{L}\p{N}_]*(?:::[\p{L}\p{N}_]+)*)\s*([}[{])/uy;
const SPACE = /(?:\s+|#[^\n]*)*/y;
const IDENTIFIER = /^[\p{L}_][\p{L}\p{N}_]*$/u;

export const isBuiltin = (name: string) => BUILTIN.has(name);
export const isSpecial = (name: string) => SPECIAL.has(name) || !IDENTIFIER.test(name);

export function scan(text: string): Scan {
  return new Scanner(text).run();
}

class Scanner {
  private readonly out: Scan = { occurrences: [], packages: new Map(), uses: [], exports: new Map(), words: [] };
  private pos = 0;
  private end: number;
  private prev: Previous = { type: 'start', text: '', start: 0 };
  private frames: Frame[] = [];
  private scopes: Scope[] = [{ vars: new Map(), pkg: 'main' }];
  private statements: Statement[] = [{ pending: [], depth: 0 }];
  private context?: Context;
  /** my, our, state : ce qui suit déclare, jusqu'à la fin de la liste. */
  private declaring?: { word: string; depth: number };
  private signature = false;
  /** Fin des documents en ligne annoncés sur la ligne courante. */
  private heredoc = 0;

  constructor(private readonly text: string) {
    this.end = text.length;
  }

  run(): Scan {
    this.code();
    this.out.occurrences.sort((a, b) => a.start - b.start);
    return this.out;
  }

  // ---- outils ----
  private get scope(): Scope {
    return this.scopes[this.scopes.length - 1];
  }
  private get statement(): Statement {
    return this.statements[this.statements.length - 1];
  }
  private match(re: RegExp, at = this.pos): RegExpExecArray | null {
    re.lastIndex = at;
    return re.exec(this.text);
  }
  private skip(at: number): number {
    this.match(SPACE, at);
    return Math.max(at, SPACE.lastIndex);
  }
  private set(type: Previous['type'], text: string, start: number, end: number): void {
    this.prev = { type, text, start };
    this.pos = end;
  }
  private emit(o: Omit<Occurrence, 'pkg'>): void {
    this.out.occurrences.push({ ...o, pkg: this.scope.pkg });
  }
  private pushScope(pkg = this.scope.pkg): void {
    this.scopes.push({ vars: new Map(), pkg });
  }
  private get termExpected(): boolean {
    const { type, text } = this.prev;
    return type === 'start' || type === 'op' || (type === 'word' && TERM.has(text));
  }
  private activate(s = this.statement): void {
    for (const [name, lexical] of s.pending) this.scope.vars.set(name, lexical);
    s.pending = [];
  }
  private lookup(name: string): Lexical | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i].vars.get(name);
      if (found) return found;
    }
    return undefined;
  }
  /** Position du délimiteur fermant ; -1 s'il manque. */
  private closing(open: string, from: number): number {
    const close = PAIRS[open] ?? open;
    let depth = 0;
    for (let i = from; i < this.end; i++) {
      const c = this.text[i];
      if (c === '\\') i++;
      else if (c === close && depth-- === 0) return i;
      else if (c === open && close !== open) depth++;
    }
    return -1;
  }
  /** Analyse un morceau de code enchâssé (« @{[ … ]} », remplacement de s///e). */
  private nested(from: number, to: number): void {
    const saved = { pos: this.pos, end: this.end, prev: this.prev, frames: this.frames, context: this.context, declaring: this.declaring, heredoc: this.heredoc, statements: this.statements };
    Object.assign(this, { pos: from, end: to, prev: { type: 'start', text: '', start: from }, frames: [], context: undefined, declaring: undefined, heredoc: 0, statements: [{ pending: [], depth: 0 }] });
    const scopes = this.scopes.length;
    this.pushScope();
    this.code();
    this.scopes.length = scopes;
    Object.assign(this, saved);
  }

  // ---- boucle principale ----
  private code(): void {
    const { text } = this;
    while (this.pos < this.end) {
      const c = text[this.pos];
      if (c === '\n') {
        if (this.heredoc) {
          this.pos = this.heredoc;
          this.heredoc = 0;
        } else this.pos++;
        // Documentation (POD), jusqu'à « =cut ».
        if (text[this.pos] === '=' && /[a-zA-Z]/.test(text[this.pos + 1] ?? '')) this.pod();
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f') this.pos++;
      else if (c === '#') this.pos = this.lineEnd(this.pos);
      else if (c === '=' && this.pos === 0 && /[a-zA-Z]/.test(text[1] ?? '')) this.pod();
      else if (/[\p{L}_]/u.test(c)) {
        if (this.word()) return;
      } else if (/\d/.test(c)) {
        const m = this.match(/0[xXbB][\da-fA-F_]+|\d[\d_]*(?:\.(?!\.)[\d_]*)?(?:[eE][+-]?\d+)?/y)!;
        this.set('value', m[0], this.pos, this.pos + m[0].length);
      } else this.symbol(c);
    }
  }

  private lineEnd(at: number): number {
    const i = this.text.indexOf('\n', at);
    return i < 0 || i > this.end ? this.end : i;
  }

  private pod(): void {
    const cut = this.match(/^=cut\b.*$/gm);
    this.pos = cut ? this.lineEnd(cut.index) : this.end;
  }

  private symbol(c: string): void {
    const { text, pos } = this;
    const two = text.slice(pos, pos + 2);
    const op = (length = 1) => this.set('op', text.slice(pos, pos + length), pos, pos + length);
    switch (c) {
      case '$':
      case '@':
        return this.variable(c);
      case '%':
        if (this.sigil(/[\p{L}_:${^+!-]/u)) return this.variable(c);
        return op();
      case '&':
        if (two !== '&&' && this.sigil(/[\p{L}_:${]/u)) return this.ampersand();
        return op(two === '&&' ? 2 : 1);
      case '*':
        if (this.termExpected && /[\p{L}_:${]/u.test(two[1] ?? '')) return this.ampersand();
        return op(two === '**' ? 2 : 1);
      case '"':
      case "'":
      case '`': {
        const close = this.closing(c, pos + 1);
        if (close < 0) return op();
        if (c === "'") this.literal(pos + 1, close);
        else if (!this.literal(pos + 1, close)) this.interpolate(pos + 1, close, false);
        return this.set('value', c, pos, close + 1);
      }
      case '/':
        if (!this.termExpected) return op(two === '//' ? 2 : 1);
        return this.quoted('m', pos, pos);
      case '<':
        return this.angle();
      case '-':
        if (two === '->') return op(2);
        // « -s $fichier », « -e "x" » : test de fichier, pas une substitution.
        if (this.termExpected && /[a-zA-Z]/.test(two[1] ?? '') && !/[\p{L}\p{N}_]/u.test(text[pos + 2] ?? '')) {
          if (/^\s*(?:=>|\})/.test(text.slice(pos + 2, pos + 20))) return this.set('value', two, pos, pos + 2);
          return op(2);
        }
        if (two === '--') return this.step();
        return op();
      case '+':
        return two === '++' ? this.step() : op();
      case ';':
        return this.semicolon();
      case '(':
      case '[':
        this.frames.push({ open: c });
        return op();
      case ')':
      case ']':
        return this.close(c);
      case '{':
        return this.open();
      case '}':
        return this.close(c);
      case ',':
        return op();
      default:
        return op(['=>', '==', '=~', '!~', '||', '..', '!=', '::'].includes(two) ? 2 : 1);
    }
  }

  /** « ++ » et « -- » ne changent pas ce qui est attendu ensuite. */
  private step(): void {
    if (this.termExpected) this.set('op', '++', this.pos, this.pos + 2);
    else this.pos += 2;
  }

  /** Après un mot inconnu, « f %h » passe un hachage mais « N % 2 » calcule un reste. */
  private sigil(next: RegExp): boolean {
    const { text, pos } = this;
    if (!next.test(text[pos + 1] ?? '')) return false;
    return this.termExpected || (this.prev.type === 'word' && /\s/.test(text[pos - 1] ?? ''));
  }

  // ---- instructions et blocs ----
  private semicolon(): void {
    const top = this.frames.at(-1);
    this.pos++;
    this.prev = { type: 'start', text: ';', start: this.pos - 1 };
    // for (my $i = 0; $i < 3; $i++) ou crochet jamais fermé.
    if (top && !this.isBlock(top)) {
      this.activate();
      this.prev.type = 'op';
      return;
    }
    // En-tête sans bloc : « sub nom; ».
    while (this.statement.header) this.endHeader();
    this.activate();
    this.declaring = undefined;
    if (this.context && this.frames.length <= this.context.depth) this.context = undefined;
  }

  private isBlock = (f: Frame) => f.open === '{' && f.brace !== 'subscript' && f.brace !== 'hash';

  private header(kind: Statement['header'], pkg?: string): void {
    this.statements.push({ pending: [], depth: this.frames.length, header: kind });
    this.pushScope(pkg);
  }

  private endHeader(): void {
    this.statements.pop();
    this.scopes.pop();
  }

  private open(): void {
    const { prev, statement } = this;
    let brace: Brace;
    const header = statement.header && statement.depth === this.frames.length;
    if (header) brace = 'header';
    else if (prev.type === 'variable' || prev.text === '->' || (prev.type === 'value' && /^[\]}]$/.test(prev.text))) brace = 'subscript';
    else if (prev.text === 'cast') brace = 'cast';
    else if (prev.type === 'start') brace = 'statement';
    else if (prev.type === 'word') {
      if (/^(?:do|eval)$/.test(prev.text)) brace = 'value';
      else if (/^(?:BEGIN|END|INIT|CHECK|UNITCHECK|try|catch|finally|defer|ADJUST)$/.test(prev.text)) brace = 'statement';
      else brace = /^(?:map|grep|sort|print|printf|say)$/.test(prev.text) || !TERM.has(prev.text) ? 'list' : 'hash';
    } else brace = prev.type === 'value' && prev.text === ')' ? 'statement' : 'hash';
    if (header) this.activate();
    const frame: Frame = { open: '{', brace, context: this.context };
    this.frames.push(frame);
    this.set(brace === 'subscript' || brace === 'hash' ? 'op' : 'start', '{', this.pos, this.pos + 1);
    if (this.isBlock(frame)) {
      this.context = undefined;
      this.declaring = undefined;
      this.statements.push({ pending: [], depth: this.frames.length });
      this.pushScope();
    }
  }

  private close(c: string): void {
    const open = { ')': '(', ']': '[', '}': '{' }[c]!;
    const start = this.pos;
    this.pos++;
    const at = this.frames.findLastIndex((f) => f.open === open);
    // Fermeture sans ouverture, ou qui traverserait un bloc : ignorée.
    if (at < 0 || (c !== '}' && this.frames.slice(at + 1).some(this.isBlock))) return void (this.prev = { type: 'value', text: c, start });
    const frame = this.frames[at];
    while (this.frames.length > at) {
      const f = this.frames.pop()!;
      if (!this.isBlock(f)) continue;
      while (this.statement.header) this.endHeader();
      this.statements.pop();
      this.scopes.pop();
      this.context = f.context;
    }
    if (this.declaring && this.frames.length <= this.declaring.depth) this.declaring = undefined;
    this.prev = { type: 'value', text: c, start };
    const { statement } = this;
    if (c === ')' && statement.header && statement.depth === this.frames.length) this.activate();
    if (frame.brace === 'statement') this.prev = { type: 'start', text: '}', start };
    // map { … } @liste : un terme suit.
    else if (frame.brace === 'list') this.prev = { type: 'op', text: 'bloc', start };
    else if (frame.brace === 'value') this.prev.text = 'bloc';
    else if (frame.brace === 'header') {
      if (statement.header === 'control' && this.match(/(?:elsif|else|continue)\b/y, this.skip(this.pos))) return;
      const kind = statement.header;
      this.endHeader();
      this.prev = { type: kind === 'value' ? 'value' : 'start', text: kind === 'value' ? 'bloc' : '}', start };
    }
  }

  // ---- variables ----
  private variable(sigil: string): void {
    const { text, pos } = this;
    let at = pos + 1;
    if (this.prev.text === '->') {
      // $x->@*, $x->%*, $x->$#*, $x->@[0, 1] ; $x->$methode continue plus bas.
      const m = this.match(/[@%$](?:#?\*)|[@%](?=[[{])/y);
      if (m) return this.set('value', ']', pos, pos + m[0].length);
    }
    if (/[ \t]/.test(text[at] ?? '')) {
      const spaced = this.match(/[ \t]+(?=[\p{L}_{$])/uy, at);
      if (!spaced) return this.set('op', sigil, pos, at);
      at += spaced[0].length;
    }
    const last = sigil === '$' && text[at] === '#' && /[\p{L}_:${]/u.test(text[at + 1] ?? '');
    if (last) at++;
    const found = this.named(at);
    if (found) {
      const { name, start, end } = found;
      let after = text[end];
      if (!last && /\s/.test(after ?? '')) {
        after = text[this.skip(end)];
        // « @x {…} » est rare, « for (…) { » ne l'est pas : il faut que %x existe, et pas @x.
        if (sigil !== '$' && (this.lookup(sigil + name) || !this.lookup((after === '[' ? '@' : '%') + name))) after = '';
      }
      const isDeclared = this.declares();
      const cast = this.prev.text === 'cast' && this.prev.start === pos - 1;
      const real = last ? '@' : isDeclared || cast ? sigil : after === '[' ? '@' : after === '{' ? '%' : sigil;
      this.use(real, name, start, isDeclared);
      this.containers(real, name, end);
      return this.set(cast ? 'value' : 'variable', cast ? ']' : `${sigil}${name}`, pos, end);
    }
    // $$x, @$x, @{ … } : le suivant est analysé à son tour.
    if (/[{$]/.test(text[at] ?? '') && !(text[at] === '$' && !/[\p{L}_{$:]/u.test(text[at + 1] ?? ''))) return this.set('op', 'cast', at - 1, at);
    // Variable spéciale : $_ passe par named(), restent $1, $!, $^W, @-…
    const special = this.match(/\{\^\w+\}|\^\w|\d+|[^\s\w]/y, at);
    if (!special || (sigil !== '$' && !/^(?:[-+!^]|\{)/.test(special[0]))) return this.set('op', sigil, pos, at);
    this.set('variable', sigil, pos, at + special[0].length);
  }

  /** nom, ou {nom} ; `start` et `end` bornent le nom, `end` suit l'accolade. */
  private named(at: number): { name: string; start: number; end: number } | undefined {
    const plain = this.match(NAME, at);
    if (plain) return { name: plain[0], start: at, end: at + plain[0].length };
    const braced = this.match(BRACED, at);
    if (!braced || braced[2] !== '}') return undefined;
    return { name: braced[1], start: at + braced[0].indexOf(braced[1], 1), end: at + braced[0].length };
  }

  private declares(): boolean {
    const { prev, declaring } = this;
    if (this.signature && this.frames.length === 0) return prev.type === 'start' || prev.text === ',';
    if (!declaring) return false;
    // my $x, my ($x, $y), my Classe $x.
    if (this.frames.length > declaring.depth) return true;
    this.declaring = undefined;
    return prev.type === 'word';
  }

  private use(sigil: string, name: string, start: number, declare = false): void {
    const key = sigil + name;
    const end = start + name.length;
    // Seul le dernier élément de « $A::B::x » est le nom de la variable.
    const from = name.lastIndexOf('::') < 0 ? start : start + name.lastIndexOf('::') + 2;
    if (declare && !name.includes('::')) {
      const word = this.signature ? 'my' : (this.declaring?.word ?? this.lastDeclaring);
      const lexical: Lexical = { id: start };
      if (word === 'our') lexical.global = `${sigil}${this.scope.pkg}::${name}`;
      if (this.signature) this.scope.vars.set(key, lexical);
      else this.statement.pending.push([key, lexical]);
      if (lexical.global) this.emit({ start, end, kind: 'global', name: lexical.global, decl: true });
      else this.emit({ start, end, kind: 'lexical', name: key, id: start, decl: true });
      return;
    }
    const lexical = name.includes('::') ? undefined : this.lookup(key);
    if (lexical && !lexical.global) return this.emit({ start, end, kind: 'lexical', name: key, id: lexical.id });
    const full = lexical?.global ?? `${sigil}${name.startsWith('::') ? `main${name}` : name.includes('::') ? name : `${SPECIAL.has(name) ? 'main' : this.scope.pkg}::${name}`}`;
    this.emit({ start: from, end, kind: 'global', name: full });
  }
  private lastDeclaring = 'my';

  /** @ISA, @EXPORT… : les chaînes de la même instruction nomment des classes ou des fonctions. */
  private containers(sigil: string, name: string, end: number): void {
    const m = /^(?:(.*)::)?(ISA|EXPORT|EXPORT_OK|EXPORT_TAGS)$/.exec(name);
    if (!m || sigil === '$' || this.context) return;
    if (!/^\s*(?:\)\s*)?=(?![=~])/.test(this.text.slice(end, end + 40)) && !/\b(?:push|unshift)[\s(]*$/.test(this.text.slice(Math.max(0, this.pos - 20), this.pos))) return;
    this.context = { kind: m[2] === 'ISA' ? 'parent' : 'export', depth: this.frames.length, target: m[1] || this.scope.pkg, byDefault: m[2] === 'EXPORT' };
  }

  /** &nom, \&nom, *nom. */
  private ampersand(): void {
    const { text, pos } = this;
    const m = this.match(NAME, pos + 1);
    if (!m) {
      const braced = text[pos] === '&' ? this.match(BRACED, pos + 1) : null;
      if (braced?.[2] !== '}') return this.set('op', 'cast', pos, pos + 1);
    }
    const found = this.named(pos + 1)!;
    const decl = text[pos] === '*' && /^\s*=(?![=~])/.test(text.slice(found.end, found.end + 20));
    this.sub(found.name, found.start, decl);
    this.set('value', '&', pos, found.end);
  }

  private sub(name: string, start: number, decl = false, more: Partial<Occurrence> = {}): void {
    const full = name.startsWith('::') ? `main${name}` : name;
    const at = name.lastIndexOf('::');
    this.emit({ start: at < 0 ? start : start + at + 2, end: start + name.length, kind: 'sub', name: decl && at < 0 ? `${this.scope.pkg}::${full}` : full, ...(decl && { decl }), ...more });
    // Le paquet d'un nom complet est aussi une référence à ce paquet.
    if (at > 0) this.emit({ start, end: start + at, kind: 'package', name: name.slice(0, at) });
  }

  // ---- mots ----
  /** Vrai à la fin du code (__END__). */
  private word(): boolean {
    const { text, pos, prev } = this;
    let w = this.match(WORD)![0];
    let end = pos + w.length;
    // Ancien séparateur : « isn't(…) » de Test::More.
    if (text[end] === "'" && /[\p{L}_]/u.test(text[end + 1] ?? '') && !BUILTIN.has(w) && !QUOTES.has(w)) {
      const m = this.match(WORD, end + 1)!;
      if (text[end + 1 + m[0].length] !== "'") {
        this.set('word', w, pos, end + 1 + m[0].length);
        return false;
      }
    }
    const next = this.skip(end);
    const follows = (s: string) => text.startsWith(s, next);
    if (prev.text === '->') {
      this.method(w, pos);
      this.set('value', w, pos, end);
      return false;
    }
    if (follows('=>')) {
      this.key(w, pos);
      this.set('value', w, pos, end);
      return false;
    }
    const frame = this.frames.at(-1);
    if (follows('}') && frame?.brace === 'subscript' && (prev.text === '{' || prev.text === '-')) {
      this.set('value', w, pos, end);
      return false;
    }
    if (w === '__END__' || w === '__DATA__') return true;
    if (QUOTES.has(w) && this.quoteStarts(end, next)) {
      this.quoted(w, pos, text[end] === '#' ? end : next);
      return false;
    }
    const fresh = prev.type === 'start';
    if (fresh && text[next] === ':' && text[next + 1] !== ':' && !w.includes('::')) {
      this.pos = next + 1; // étiquette de boucle
      return false;
    }
    if (/^(?:my|our|state|field)$/.test(w) && /[$@%(\p{L}]/u.test(text[next] ?? '')) {
      this.declaring = { word: w, depth: this.frames.length };
      this.lastDeclaring = w;
      this.set('word', w, pos, end);
      return false;
    }
    // my Classe $x
    if (this.declaring && prev.type === 'word' && text[next] === '$') {
      this.emit({ start: pos, end, kind: 'package', name: w });
      this.set('word', w, pos, end);
      return false;
    }
    if (w === 'sub' || (w === 'method' && /[\p{L}_]/u.test(text[next] ?? '') && /^[\p{L}\p{N}_]+\s*[({:]/u.test(text.slice(next, next + 200)))) {
      this.define(next, w === 'method');
      return false;
    }
    if (fresh && (w === 'package' || ((w === 'class' || w === 'role') && /^[\p{L}\p{N}_:]+[^;{(]*[;{]/u.test(text.slice(next, next + 200))))) {
      this.package(next);
      return false;
    }
    if (fresh && (w === 'use' || w === 'no' || w === 'require')) {
      this.load(w, next, end);
      return false;
    }
    if (fresh && w === 'format' && this.match(/format(?:\s+[\w:]+)?\s*=[ \t]*\r?\n/y)) {
      const stop = this.match(/^\.\r?$/gm);
      const to = stop ? stop.index : this.end;
      this.interpolate(end, to, false);
      this.set('start', '', pos, Math.min(this.end, to + 1));
      return false;
    }
    if (fresh && CONTROL.has(w)) this.header('control');
    if (w === 'catch' && text[next] === '(') {
      this.header('control');
      this.declaring = { word: 'my', depth: this.frames.length };
      this.lastDeclaring = 'my';
    }
    if (fresh && /^(?:has|with|extends|before|after|around|override|augment)$/.test(w) && !/^[=;(]?\s*$/.test(text.slice(next, next + 1))) {
      const kind = w === 'has' ? 'has' : /^(?:with|extends)$/.test(w) ? 'parent' : 'modifier';
      this.context = { kind, depth: this.frames.length, target: this.scope.pkg };
    } else if (follows('->') || prev.text === 'new') {
      if (!BUILTIN.has(w)) this.emit({ start: pos, end, kind: 'package', name: w.replace(/::$/, '') });
    } else if (!BUILTIN.has(w) && !w.endsWith('::')) this.sub(w, pos);
    this.set('word', w, pos, end);
    return false;
  }

  /** « s » et « y » sont aussi des noms ordinaires. */
  private quoteStarts(end: number, next: number): boolean {
    const { text, prev } = this;
    const c = text[next];
    if (prev.text === 'sub' || next >= this.end) return false;
    if (text[end] === '#') return true;
    // Virgule collée : « m,motif, », mais « (s, y) » reste une liste.
    if (c === ',') return next === end && this.termExpected;
    if (c === undefined || /[\s\p{L}\p{N}_;)]/u.test(c)) return false;
    // « y = … », « s => … », « { s } »
    return c !== '=' && c !== '}' && !(next > end && c === '#');
  }

  /** Mot placé avant « => ». */
  private key(w: string, start: number): void {
    const c = this.context;
    const direct = c && this.frames.length === c.depth;
    if (c?.kind === 'constant' && (direct ? !c.option : this.frames.length === c.depth + 1 && this.frames.at(-1)?.open === '{')) {
      c.option = w;
      this.sub(w, start, true);
    } else if (c?.kind === 'has') this.attribute(w, start);
    else if (c?.kind === 'modifier' && direct && !c.option) {
      c.option = w;
      this.emit({ start, end: start + w.length, kind: 'method', name: w, receiver: this.scope.pkg });
    }
  }

  private attribute(w: string, start: number): void {
    const c = this.context!;
    if (c.option === undefined) {
      this.emit({ start, end: start + w.length, kind: 'sub', name: `${this.scope.pkg}::${w}`, decl: true, attribute: true });
      if (this.frames.length === c.depth) c.option = '';
    } else c.option = w;
  }

  private method(w: string, start: number): void {
    const { text } = this;
    const before = text.slice(Math.max(0, this.prev.start - 100), this.prev.start).trimEnd();
    const at = w.lastIndexOf('::');
    const from = at < 0 ? start : start + at + 2;
    const name = at < 0 ? w : w.slice(at + 2);
    let receiver: string | undefined;
    if (at > 0) receiver = w.startsWith('SUPER::') ? this.scope.pkg : w.slice(0, at);
    else {
      const m = /(?:^|[^\p{L}\p{N}_$@%&>:}\]])(\$?[\p{L}_][\p{L}\p{N}_]*(?:::[\p{L}\p{N}_]+)*)(?:::)?$/u.exec(before);
      const left = m?.[1] ?? '';
      if (left.startsWith('$')) {
        const type = this.lookup(left)?.type;
        receiver = type || (type === undefined && /^\$(?:self|class|this|proto)$/.test(left) ? this.scope.pkg : undefined);
      } else if (left === 'shift' || left === '__PACKAGE__') receiver = this.scope.pkg;
      else if (left && !BUILTIN.has(left)) receiver = left;
      // my $x = Classe->new : $x est un objet de Classe.
      if (name === 'new' && receiver) {
        const target = /(\$[\p{L}_][\p{L}\p{N}_]*)\s*=\s*$/u.exec(before.slice(0, before.length - left.length))?.[1];
        const lexical = target && (this.statement.pending.findLast(([k]) => k === target)?.[1] ?? this.lookup(target));
        if (lexical) lexical.type = lexical.type === undefined || lexical.type === receiver ? receiver : '';
      }
    }
    this.emit({ start: from, end: start + w.length, kind: 'method', name, receiver });
  }

  /** sub [nom] [(prototype ou signature)] [:attributs] */
  private define(at: number, isMethod: boolean): void {
    const { text, pos } = this;
    const m = this.match(WORD, at);
    if (m) this.sub(m[0], at, true);
    this.header(m ? 'named' : 'value');
    if (isMethod) this.scope.vars.set('$self', { id: at });
    let i = this.skip(m ? at + m[0].length : at);
    for (;;) {
      if (text[i] === ':') {
        const attribute = this.match(/:\s*(?:[\p{L}_][\p{L}\p{N}_]*)?/uy, i)!;
        i += attribute[0].length;
        if (text[i] === '(') i = Math.max(i, this.closing('(', i + 1)) + 1;
      } else if (text[i] === '(') {
        const close = this.closing('(', i + 1);
        if (close < 0) break;
        if (/[\p{L}_]/u.test(text.slice(i + 1, close).replace(/_/g, ''))) this.parameters(i + 1, close);
        i = close + 1;
      } else break;
      i = this.skip(i);
    }
    this.set('word', 'sub', pos, i);
  }

  private parameters(from: number, to: number): void {
    const saved = { pos: this.pos, end: this.end, prev: this.prev, frames: this.frames, context: this.context, declaring: this.declaring };
    Object.assign(this, { pos: from, end: to, prev: { type: 'start', text: '', start: from }, frames: [], context: undefined, declaring: undefined });
    this.signature = true;
    this.code();
    this.signature = false;
    Object.assign(this, saved);
  }

  private package(at: number): void {
    const m = this.match(WORD, at);
    if (!m) return this.set('word', 'package', this.pos, at);
    const [name] = m;
    this.emit({ start: at, end: at + name.length, kind: 'package', name, decl: true });
    if (!this.out.packages.has(name)) this.out.packages.set(name, new Set());
    const isa = this.match(/[^;{]*?:isa\(\s*([\w:]+)/y, at + name.length);
    if (isa) this.parent(name, isa[1], at + name.length + isa[0].length - isa[1].length);
    const stop = this.match(/[^;{]*/y, at + name.length)!;
    const end = at + name.length + stop[0].length;
    if (this.text[end] === '{') this.header('named', name);
    else this.scope.pkg = name;
    this.set('word', 'package', this.pos, end);
  }

  private parent(child: string, name: string, start: number): void {
    if (!this.out.packages.has(child)) this.out.packages.set(child, new Set());
    this.out.packages.get(child)!.add(name);
    this.emit({ start, end: start + name.length, kind: 'package', name });
  }

  private load(word: string, at: number, end: number): void {
    const { text } = this;
    const m = /[\p{L}_]/u.test(text[at] ?? '') ? this.match(WORD, at) : null;
    if (!m) return this.set('word', word, this.pos, end);
    const [module] = m;
    const after = at + module.length;
    this.emit({ start: at, end: after, kind: 'package', name: module });
    if (word === 'use') {
      const context = (kind: Context['kind'], use?: Context['use']) => (this.context = { kind, depth: this.frames.length, target: module, use });
      if (module === 'constant') context('constant');
      else if (module === 'parent' || module === 'base') context('parent').target = this.scope.pkg;
      else if (module === 'vars') context('vars');
      else if (module === 'overload') context('overload');
      else if (!/^[a-z]/.test(module)) {
        // « use X () » n'importe rien.
        const use = { pkg: this.scope.pkg, module, names: [], bare: /^\s*(?:v?[\d.]+\s*)?;/.test(text.slice(after, after + 40)) };
        this.out.uses.push(use);
        context('use', use);
      }
    }
    this.set('op', module, at, after);
  }

  // ---- chaînes ----
  /** Chaîne sans variable : retient les noms qu'elle contient. Faux si elle doit être interpolée. */
  private literal(from: number, to: number, list = false): boolean {
    const content = this.text.slice(from, to);
    if (!list && /[$@\\]/.test(content) && !/^[$@%&][\p{L}_][\p{L}\p{N}_:]*$/u.test(content)) return false;
    if (!list && /[$@]/.test(content) && !/^(?:use|vars|export)$/.test(this.context?.kind ?? '')) return false;
    for (const m of list ? content.matchAll(/\S+/g) : content ? [Object.assign([content], { index: 0 })] : []) this.name(m[0], from + m.index);
    return true;
  }

  private name(w: string, start: number): void {
    const c = this.context;
    const sigil = /^[$@%&]/.exec(w)?.[0] ?? '';
    const bare = w.slice(sigil.length);
    const at = start + sigil.length;
    if (c?.kind === 'parent') {
      if (/^[\p{L}_][\p{L}\p{N}_:]*$/u.test(w)) this.parent(c.target, w, start);
      return;
    }
    if (c && (c.kind === 'use' || c.kind === 'export' || c.kind === 'vars')) {
      if (c.kind === 'use') c.use!.names.push(w);
      if (!IDENTIFIER.test(bare)) return;
      const target = c.kind === 'vars' ? this.scope.pkg : c.target;
      const more = { start: at, end: at + bare.length };
      if (sigil && sigil !== '&') this.emit({ ...more, kind: 'global', name: `${sigil}${target}::${bare}` });
      else if (c.kind !== 'vars') this.emit({ ...more, kind: 'sub', name: `${target}::${bare}` });
      if (c.kind === 'export') {
        if (!this.out.exports.has(target)) this.out.exports.set(target, { byDefault: new Set(), all: new Set() });
        const e = this.out.exports.get(target)!;
        e.all.add(sigil === '&' ? bare : w);
        if (c.byDefault) e.byDefault.add(sigil === '&' ? bare : w);
      }
      return;
    }
    if (!IDENTIFIER.test(w)) {
      if (/^[\p{L}_][\p{L}\p{N}_]*(?:::[\p{L}\p{N}_]+)+$/u.test(w)) this.emit({ start, end: start + w.length, kind: 'package', name: w });
      return;
    }
    const own = { start, end: start + w.length, kind: 'method' as const, name: w, receiver: this.scope.pkg };
    if (c?.kind === 'constant' && !c.option && this.frames.length === c.depth) {
      c.option = w;
      return this.sub(w, start, true);
    }
    if (c?.kind === 'has') {
      if (c.option === undefined) {
        this.emit({ start, end: start + w.length, kind: 'sub', name: `${this.scope.pkg}::${w}`, decl: true, attribute: true });
        // has [qw(a b)] : plusieurs attributs d'un coup.
        if (this.frames.length === c.depth) c.option = '';
        return;
      }
      if (/^(?:builder|trigger)$/.test(c.option)) return this.emit(own);
      if (/^(?:reader|writer|accessor|predicate|clearer)$/.test(c.option)) return this.emit({ start, end: start + w.length, kind: 'sub', name: `${this.scope.pkg}::${w}`, decl: true, attribute: true });
    }
    if (c?.kind === 'modifier' && c.option === undefined) return this.emit(own);
    if (c?.kind === 'overload') return this.emit(own);
    if (/->\s*can\s*\(\s*['"]$/.test(this.text.slice(Math.max(0, start - 30), start))) return this.emit({ ...own, receiver: undefined });
    this.out.words.push({ name: w, start });
  }

  private quoted(kind: string, start: number, at: number): void {
    const { text } = this;
    const open = text[at];
    const close = this.closing(open, at + 1);
    if (close < 0) return this.set('op', kind, start, at + 1);
    let end = close + 1;
    const raw = open === "'";
    if (kind === 'qw') this.literal(at + 1, close, true);
    else if (kind === 'q') this.literal(at + 1, close);
    else if (kind === 'qq' || kind === 'qx') raw && kind === 'qx' ? undefined : this.literal(at + 1, close) || this.interpolate(at + 1, close, false);
    else if (kind === 'm' || kind === 'qr') raw || this.interpolate(at + 1, close, true);
    else {
      // s et tr ont deux parties, chacune avec ses crochets ou séparées par le même signe.
      let from = close + 1;
      let sign = open;
      if (PAIRS[open]) {
        from = this.skip(from);
        sign = text[from];
        from++;
      }
      const stop = this.closing(sign, from);
      if (stop < 0) return this.set('op', kind, start, end);
      end = stop + 1;
      if (kind === 's') {
        const flags = this.match(/[a-z]*/y, end)![0];
        if (!raw) this.interpolate(at + 1, close, true);
        if (flags.includes('e')) this.nested(from, stop);
        else if (sign !== "'") this.interpolate(from, stop, false);
      }
    }
    if (/^(?:m|qr|s|tr|y)$/.test(kind)) end += this.match(/[a-z]*/y, end)![0].length;
    this.set('value', kind, start, end);
  }

  private angle(): void {
    const { pos } = this;
    const doc = this.match(/<<(~?)(?:"([^"\n]*)"|'([^'\n]*)'|([\p{L}_][\p{L}\p{N}_]*))/uy);
    // « print $sortie <<FIN » : le mot de fin, présent plus bas, distingue du décalage de bits.
    if (doc && (!/^va/.test(this.prev.type) || /\s/.test(this.text[pos - 1]))) {
      const [all, indent, double, single, plain] = doc;
      const word = double ?? single ?? plain;
      const from = this.heredoc || this.lineEnd(pos) + 1;
      const stop = this.match(new RegExp(`^${indent ? '[ \\t]*' : ''}${word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}\\r?$`, 'gmu'), from);
      if (stop && stop.index < this.end) {
        if (single === undefined) this.interpolate(from, stop.index, false);
        this.heredoc = Math.min(this.end, this.lineEnd(stop.index) + 1);
        return this.set('value', '<<', pos, pos + all.length);
      }
    }
    if (this.termExpected) {
      const m = this.match(/<(\$?)([\p{L}\p{N}_:]*)>/uy) ?? this.match(/<[^<>\s=][^<>\n]*>/y);
      if (m) {
        if (m[1]) this.use('$', m[2], pos + 2);
        else if (m[1] === undefined) this.interpolate(pos + 1, pos + m[0].length - 1, false);
        return this.set('value', '<>', pos, pos + m[0].length);
      }
    }
    const op = this.match(/<=>|<<=?|<=?/y)![0];
    this.set('op', op, pos, pos + op.length);
  }

  /** Variables d'une chaîne ou d'un motif. */
  private interpolate(from: number, to: number, pattern: boolean): void {
    const { text } = this;
    for (let i = from; i < to; i++) {
      const c = text[i];
      if (c === '\\') {
        i++;
        continue;
      }
      if (c !== '$' && c !== '@') continue;
      let at = i + 1;
      const last = c === '$' && text[at] === '#' && /[\p{L}_{$]/u.test(text[at + 1] ?? '');
      if (last) at++;
      let cast = false;
      while (text[at] === '$' && at + 1 < to && /[\p{L}_{$]/u.test(text[at + 1])) {
        at++;
        cast = true;
      }
      const sigil = cast ? '$' : last ? '@' : c;
      const plain = this.match(NAME, at);
      if (plain && at + plain[0].length <= to) {
        const name = plain[0].replace(/::$/, '');
        const end = at + name.length;
        this.use(cast || last ? sigil : this.element(sigil, name, end, to, pattern), name, at);
        i = end - 1;
        continue;
      }
      if (text[at] !== '{') continue;
      const braced = this.match(BRACED, at);
      if (braced && at + braced[0].length <= to) {
        const start = at + braced[0].indexOf(braced[1], 1);
        this.use(cast || last ? sigil : braced[2] === '[' ? '@' : braced[2] === '{' ? '%' : sigil, braced[1], start);
        i = start + braced[1].length - 1;
        continue;
      }
      const close = this.closing('{', at + 1);
      if (close < 0 || close > to || text[at + 1] === '^') continue;
      this.nested(at + 1, close);
      i = close;
    }
  }

  /** « $x[ » et « $x{ » désignent @x et %x, sauf classe de caractères ou répétition dans un motif. */
  private element(sigil: string, name: string, end: number, to: number, pattern: boolean): string {
    const c = end < to ? this.text[end] : '';
    if (c !== '[' && c !== '{') return sigil;
    const real = c === '[' ? '@' : '%';
    if (!pattern) return real;
    const rest = this.text.slice(end, Math.min(to, end + 60));
    if (c === '{' && /^\{\d*,?\d*\}/.test(rest)) return sigil;
    const [scalar, container] = [this.lookup(sigil + name), this.lookup(real + name)];
    if (!!scalar !== !!container) return container ? real : sigil;
    return c === '{' || /^\[(?:-?\d+|\$#?[\p{L}_][\p{L}\p{N}_]*(?:\s*[-+]\s*\d+)?)\]/u.test(rest) ? real : sigil;
  }
}
