package TriskellLib;
# Chargé seulement pendant l'analyse (`perl -c`).
use strict;
use warnings;
use B ();
use Cwd ();
use lib ();

# `use lib "lib"` produit sinon des chemins relatifs, que le serveur de langage
# ne sait pas relier à un fichier.
my $import = \&lib::import;
{
    no warnings 'redefine';
    *lib::import = sub {
        my $class = shift;
        return $import->($class, map { !ref && !m{^(?:[A-Za-z]:)?[/\\]} && -d $_ ? Cwd::abs_path($_) : $_ } @_);
    };
}

# `perl -c` accepte les appels à des fonctions qui n'existent pas. On les cherche dans le code
# compilé, en se taisant dès que le fichier peut définir des fonctions pendant l'exécution.
my (@calls, %skip, $dynamic, $lazy, %seen);

CHECK {
    eval { undefined_subs(); 1 } or print "TriskellLib : $@\n";
}

sub undefined_subs {
    walk(B::main_root(), B::main_cv(), 0);
    each_sub('main::', {});
    return if $dynamic;
    my $unknown = (defined $ENV{TRISKELL_LANG} ? $ENV{TRISKELL_LANG} : '') eq 'en' ? 'Function not found: ' : 'Fonction introuvable : ';
    my %done;
    for (@calls) {
        my ($name, $line) = @$_;
        my ($package) = $name =~ /^(.*)::/;
        no strict 'refs';
        next if $skip{$name} || exists &$name || defined &{"${package}::AUTOLOAD"};
        next if $lazy && !grep { defined &{"${package}::$_"} } keys %{"${package}::"};
        next if $done{"$name $line"}++;
        (my $short = $name) =~ s/^main:://;
        print STDERR "=PerlWarning=$unknown$short at $0 line $line.\n";
    }
}

# Fonctions nommées écrites dans le fichier analysé.
sub each_sub {
    my ($stash, $visited) = @_;
    return if $visited->{$stash}++;
    no strict 'refs';
    for my $name (keys %$stash) {
        if ($name =~ /::\z/) {
            each_sub($stash eq 'main::' ? $name : "$stash$name", $visited) if $name ne 'main::';
        }
        elsif ($name =~ /^\w+\z/ && defined &{"$stash$name"}) {
            my $cv = B::svref_2object(\&{"$stash$name"});
            sub_body($cv) if ($cv->FILE // '') eq $0;
        }
    }
}

sub sub_body {
    my ($cv) = @_;
    return if $seen{$$cv}++ || !$cv->isa('B::CV') || !${ $cv->ROOT };
    walk($cv->ROOT, $cv, 0);
}

# Selon la compilation de perl, l'opération porte sa valeur ou un indice dans le « pad » de la fonction.
sub pad { return $_[0]->PADLIST->ARRAYelt(1)->ARRAYelt($_[1]) }

sub gv_name {
    my ($op, $cv) = @_;
    return unless $$op && $op->name eq 'gv';
    my $gv = $op->isa('B::PADOP') ? pad($cv, $op->padix) : $op->gv;
    return $gv->isa('B::GV') ? $gv->STASH->NAME . '::' . $gv->SAFENAME : undef;
}

sub kids {
    my ($op) = @_;
    my @kids;
    return @kids unless $op->flags & B::OPf_KIDS();
    for (my $k = $op->first; $$k; $k = $k->sibling) { push @kids, $k }
    return @kids;
}

sub walk {
    my ($op, $cv, $line) = @_;
    return unless $$op;
    my $type = $op->name;
    my @kids = kids($op);
    if ($type eq 'entersub') {
        my @args = @kids == 1 ? kids($kids[0]) : @kids;
        my $target = $args[-1];
        if ($target && $target->name eq 'null' && (my ($gv) = kids($target))) {
            my $name = gv_name($gv, $cv);
            push @calls, [$name, $line] if defined $name && $line;
        }
        elsif ($target && $target->name eq 'method_named') {
            my $method = $target->can('meth_sv') ? $target->meth_sv : undef;
            $method = pad($cv, $target->targ) if !$method || !$$method || !$method->can('PV');
            $dynamic = 1 if $method && $method->can('PV') && ($method->PV // '') eq 'import';
        }
    }
    elsif ($type eq 'rv2cv' || $type eq 'rv2gv') {    # defined &f, *f = sub …
        my $last = $op;
        while (my @inner = kids($last)) { $last = $inner[-1] }
        my $name = gv_name($last, $cv);
        $skip{$name} = 1 if defined $name;
    }
    elsif ($type eq 'sassign') {                       # *{"nom"} = sub …
        $dynamic = 1 if @kids && $kids[-1]->name eq 'rv2gv' && !defined gv_name((kids($kids[-1]))[0], $cv);
    }
    elsif ($type eq 'entereval' || $type eq 'dofile') { $dynamic = 1 }
    elsif ($type eq 'require') {
        if (@kids && $kids[0]->name eq 'const' && $kids[0]->private & B::OPpCONST_BARE()) { $lazy = 1 }
        elsif (!@kids || $kids[0]->name ne 'const') { $dynamic = 1 }
        else {
            my $sv = $kids[0]->sv;
            $sv = pad($cv, $kids[0]->targ) unless $$sv;
            $dynamic = 1 if $sv->can('PV') && $sv->POK;    # require "fichier.pl"
        }
    }
    elsif ($type eq 'anoncode') { sub_body(pad($cv, $op->targ)) }

    for my $kid (@kids) {
        if ($kid->isa('B::COP')) { $line = $kid->file eq $0 ? $kid->line : 0 }
        else                     { walk($kid, $cv, $line) }
    }
}
1;
