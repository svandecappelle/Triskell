import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from '../src/main/paths';
import { expect, test } from 'vitest';
import { Project } from '../src/perl-lsp/project';
import { scan } from '../src/perl-lsp/scan';
import { tempDir } from './fixture';

/** Le repère | marque le curseur. Rend le texte de chaque ligne où la variable est trouvée, avec ses crochets. */
function refs(marked: string): string {
  const at = marked.indexOf('|');
  const text = marked.slice(0, at) + marked.slice(at + 1);
  const places = new Project([['a.pl', text]]).references('a.pl', at);
  return [...places].reverse().reduce((t, p) => `${t.slice(0, p.start)}[${t.slice(p.start, p.end)}]${t.slice(p.end)}`, text);
}

test('variables : portée, sigles et chaînes', () => {
  for (const [marked, expected] of [
    ['my $|x = 1; { my $x = $x + 1; print $x } print $x;', 'my $[x] = 1; { my $x = $[x] + 1; print $x } print $[x];'],
    ['my ($x, @|x, %x); $x; $x[0]; @x[1]; $x{a}; @x{a}; $#x; $#{x}; %x', 'my ($x, @[x], %x); $x; $[x][0]; @[x][1]; $x{a}; @x{a}; $#[x]; $#{[x]}; %x'],
    ['my ($x, %|x); "$x $x{a} @x{qw(a)} $x->{b} ${x}"; $x{x}; %$x', 'my ($x, %[x]); "$x $[x]{a} @[x]{qw(a)} $x->{b} ${x}"; $[x]{x}; %$x'],
    ['my $|x; $$x[0]; @$x; @{$x}; ${$x}{a}; $x->[0]; "$$x[0] @{$x} @{[ $x ]} \\$x"; \'$x\'', 'my $[x]; $$[x][0]; @$[x]; @{$[x]}; ${$[x]}{a}; $[x]->[0]; "$$[x][0] @{$[x]} @{[ $[x] ]} \\$x"; \'$x\''],
    ['for my $|i (@l) { $i } $i', 'for my $[i] (@l) { $[i] } $i'],
    ['if ((my $|n = f()) > 1) { $n } elsif ($n) { } else { $n } $n', 'if ((my $[n] = f()) > 1) { $[n] } elsif ($[n]) { } else { $[n] } $n'],
    ['my $f = 1; my $|f = sub { $f }; $f', 'my $f = 1; my $[f] = sub { $f }; $[f]'],
    ['sub a($|x, $y = $x) { $x } $x', 'sub a($[x], $y = $[x]) { $[x] } $x'],
    ['my $|x; s/$x/$x + 1/e; m{$x$}; $x =~ s,a,$x,; tr/$x//; qw($x); q($x); qq($x)', 'my $[x]; s/$[x]/$[x] + 1/e; m{$[x]$}; $[x] =~ s,a,$[x],; tr/$x//; qw($x); q($x); qq($[x])'],
    ['my $|x; print <<A, <<\'B\'; $x;\n$x\nA\n$x\nB\n$x', 'my $[x]; print <<A, <<\'B\'; $[x];\n$[x]\nA\n$x\nB\n$[x]'],
    ['my $|x; # $x\n\n=pod\n\n$x\n\n=cut\n\n$x;\n__END__\n$x', 'my $[x]; # $x\n\n=pod\n\n$x\n\n=cut\n\n$[x];\n__END__\n$x'],
    ['my $|x; $h{s} / $x; time / 2; $x; { y => $x }; -s $x; $x ? 1 : 2', 'my $[x]; $h{s} / $[x]; time / 2; $[x]; { y => $[x] }; -s $[x]; $[x] ? 1 : 2'],
    ['package A; our $|v = 1; $v; package B; $v; $A::v; $B::v', 'package A; our $[v] = 1; $[v]; package B; $[v]; $A::[v]; $B::v'],
  ]) expect(refs(marked)).toBe(expected);
});

test('texte incomplet : jamais d’erreur ni de blocage', () => {
  const text = 'my $x = "a$x"; if ($x) { s/a/$x/e; print <<E;\n$x\nE\nsub f($y) { map { $_ => $y } @{$x} } } package A { has b => (is => 1); }';
  const start = Date.now();
  for (let i = 0; i <= text.length; i++) for (const t of [text.slice(0, i), text.slice(i)]) scan(t);
  for (const c of ['(', '{', '$', '"', 's{', '<<A;\n', '=pod\n', '$x{', 'sub ', '@{[']) scan(c.repeat(3000));
  expect(Date.now() - start).toBeLessThan(5000);
});

const FILES: Record<string, string> = {
  'lib/Forme.pm': `package Forme;
use strict; use warnings;
use constant { COTES => 4, NOM => 'forme' };
our $Total = 0;
sub new { my ($class, %args) = @_; my $self = bless {%args}, $class; $Total++; return $self; }
sub decrire { my $self = shift; return $self->nom . ':' . $self->aire . ':' . COTES; }
sub nom { return NOM }
sub aire { 0 }
1;
`,
  'lib/Forme/Carre.pm': `package Forme::Carre;
use strict; use warnings;
use parent 'Forme';
sub aire { my ($self) = @_; return $self->{cote} ** 2 }
sub nom { my $self = shift; return 'carre ' . $self->SUPER::nom() }
1;
`,
  'lib/Outils.pm': `package Outils;
use strict; use warnings;
use Exporter 'import';
our @EXPORT = ('doubler');
our @EXPORT_OK = qw(tripler $Pas);
our %EXPORT_TAGS = (tout => [qw(doubler tripler)]);
our $Pas = 2;
sub doubler { return $_[0] * 2 }
sub tripler { return doubler($_[0]) + $_[0] }
sub autre { return &doubler(1) + Outils::tripler(1) }
1;
`,
  'main.pl': `use strict; use warnings;
use lib 'lib';
use Outils;
use Outils qw(tripler $Pas);
use Forme::Carre;
my $c = Forme::Carre->new(cote => 3);
sub aide { return "aide $Pas" }
print join(',', doubler(2), tripler(2), Outils::autre(), $c->decrire, $c->aire, $Forme::Total, aide(), Forme::COTES), "\\n";
my $f = Outils->can('doubler');
print $f->(4), ' ', join('/', map { $_->aire } $c), "\\n";
`,
  'autre.pl': `use strict; use warnings; use lib 'lib'; use Outils ':tout';\nsub aide { 'autre' }\nprint aide(), doubler(1), tripler(1), "\\n";\n`,
};
const write = (files: Record<string, string>) => {
  const root = tempDir('triskell-perl-');
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), t);
  }
  return root;
};
const run = (files: Record<string, string>) => {
  const cwd = write(files);
  return ['main.pl', 'autre.pl'].map((f) => execFileSync('perl', [f], { cwd, encoding: 'utf8', stdio: 'pipe' })).join('');
};
function rename(where: string, newName: string, more: Record<string, string> = {}) {
  const files = { ...FILES, ...more };
  const space = where.indexOf(' ');
  const [name, marked] = [where.slice(0, space), where.slice(space + 1)];
  const at = files[name].indexOf(marked.replace('|', ''));
  if (at < 0) throw new Error(`introuvable : ${marked}`);
  const texts = new Map(Object.entries(files));
  const { places, warnings } = new Project(texts).rename(name, at + marked.indexOf('|'), newName, texts, (p) => `${p.path}:${files[p.path].slice(0, p.start).split('\n').length}`);
  const result = { ...files };
  for (const p of [...places].reverse()) result[p.path] = result[p.path].slice(0, p.start) + newName.replace(/^[$@%]/, '') + result[p.path].slice(p.end);
  return { result, warnings, count: places.length };
}

test('renommages : les scripts affichent toujours la même chose', () => {
  const before = run(FILES);
  expect(before).toContain('4,6,5,carre forme:9:4,9,1,aide 2,4');
  for (const [where, newName, count] of [
    ['lib/Outils.pm sub doub|ler', 'fois_deux', 8],
    ['main.pl trip|ler(2)', 'fois_trois', 7],
    ['main.pl $Pa|s"', '$Intervalle', 4],
    ['main.pl $c->ai|re', 'surface', 5],
    ['lib/Forme.pm $self->no|m', 'titre', 4],
    ['lib/Forme.pm COT|ES =>', 'BORDS', 3],
    ['lib/Forme.pm $To|tal++', 'Nombre', 3],
    ['main.pl sub ai|de', 'secours', 2],
    ['main.pl my $|c', 'carre', 4],
    ['lib/Forme.pm de|crire', 'texte', 2],
    ['lib/Forme/Carre.pm ($se|lf)', 'moi', 2],
  ] as const) {
    const r = rename(where, newName);
    expect.soft([where, r.count]).toEqual([where, count]);
    expect([where, run(r.result)]).toEqual([where, before]);
  }
});

test('renommages refusés', () => {
  for (const [where, newName, reason] of [
    ['main.pl my $|c', 'f', 'changerait le sens'],
    ['main.pl my $|c', '@c', 'sigle'],
    ['main.pl my $|c', '1c', 'pas un nom'],
    ['lib/Outils.pm sub doub|ler', 'tripler', 'changerait le sens'],
    ['lib/Outils.pm sub doub|ler', 'print', 'fonction de Perl'],
    ['main.pl Forme::Car|re->', 'Rond', 'paquet'],
    ['lib/Forme.pm ble|ss', 'x', 'Rien'],
    ['lib/Outils.pm @EXP|ORT_OK', 'X', 'réservé'],
    ['x.pl $u->ge|t', 'lire', 'hors du projet'],
    ['x.pl has cou|leur', 'teinte', 'attribut'],
  ] as const) {
    expect(() => rename(where, newName, { 'x.pl': 'package X; use LWP::UserAgent; my $u = LWP::UserAgent->new; $u->get(1); has couleur => (is => "ro");\n' }), where).toThrow(reason);
  }
  // Une variable intérieure capturerait l'occurrence.
  const capture = { 'x.pl': 'my $dehors = 1;\nsub f { my $dedans = 2; return $dehors + $dedans }\n' };
  expect(() => rename('x.pl my $deh|ors', 'dedans', capture)).toThrow('changerait le sens');
  expect(() => rename('x.pl my $ded|ans', 'dehors', capture)).toThrow('changerait le sens');
});

test('avertissements quand Perl ne permet pas de conclure', () => {
  const alone = rename('lib/Forme.pm de|crire', 'texte', { 'x.pl': 'sub g { my $o = shift; $o->decrire; my $m = "decrire"; $o->$m }\n' });
  expect(alone.count).toBe(3);
  expect(alone.warnings).toEqual([expect.stringContaining('à vérifier : x.pl:1'), expect.stringContaining('sans lien certain : x.pl:1')]);
  const two = rename('lib/Forme.pm de|crire', 'texte', { 'x.pm': 'package Autre; sub decrire { 1 } sub g { my $o = shift; my $p = Forme->new; $p->decrire; $_[0]->decrire }\n' });
  expect(two.warnings).toEqual([expect.stringContaining('laissés tels quels')]);
  expect(two.result['x.pm']).toBe('package Autre; sub decrire { 1 } sub g { my $o = shift; my $p = Forme->new; $p->texte; $_[0]->decrire }\n');
  expect(rename('x.pm sub ca|ll', 'appel', { 'x.pm': "package App; use parent 'Plack::Component'; sub call { 1 }\n" }).warnings).toEqual([expect.stringContaining('Plack::Component')]);
});
