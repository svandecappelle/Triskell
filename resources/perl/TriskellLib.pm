package TriskellLib;
# Chargé seulement pendant l'analyse : `use lib "lib"` produit sinon des chemins relatifs,
# que le serveur de langage ne sait pas relier à un fichier.
use strict;
use warnings;
use Cwd ();
use lib ();

my $import = \&lib::import;
{
    no warnings 'redefine';
    *lib::import = sub {
        my $class = shift;
        return $import->($class, map { !ref && !m{^/} && -d $_ ? Cwd::abs_path($_) : $_ } @_);
    };
}
1;
