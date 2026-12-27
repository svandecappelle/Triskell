package Devel::TriskellCover;
# Couverture des lignes Perl, chargée par « perl -d:TriskellCover ». Perl tient lui-même la liste
# des lignes où l'on peut s'arrêter : ce sont celles qui portent une instruction.
use strict;
use warnings;

our (%seen, %known, %size, $dir, $cwd);

BEGIN {
    require Cwd;
    $dir = $ENV{TRISKELL_COVER};
    $cwd = Cwd::getcwd();
}

{
    package DB;
    no strict 'refs';
    sub DB {
        my (undef, $file, $line) = caller;
        $Devel::TriskellCover::seen{$file}{$line} = 1;
        # Le tableau du source grandit pendant la compilation.
        my $size = $#{"main::_<$file"};
        Devel::TriskellCover::note($file, $size) if $size > ($Devel::TriskellCover::size{$file} // -1);
    }
}

# Perl oublie les lignes hors fonction dès que le fichier a été exécuté : elles sont relevées avant.
sub note {
    no strict 'refs';
    no warnings;
    my ($file, $size) = @_;
    $size{$file} = $size;
    my $lines = \@{"main::_<$file"};
    # Ni les « use », ni une constante seule comme le « 1; » final.
    $known{$file}{$_} = 1 for grep { defined $lines->[$_] && $lines->[$_] != 0 && $lines->[$_] !~ /^\s*(?:(?:use|no)\s.*|-?\d+|'[^']*'|"[^"\$\@]*")\s*;\s*(?:#.*)?$/ } 1 .. $size;
}

# Dès le chargement : les modules s'exécutent en partie pendant la compilation du test.
$DB::trace = 1;

END {
    $DB::trace = 0;
    # Le code de sortie et les erreurs du test ne doivent pas changer.
    local ($?, $!, $@);
    write_report() if $dir;
}

sub write_report {
    no strict 'refs';
    open my $out, '>', "$dir/$$.txt" or return;
    for my $key (grep { /^_</ } keys %main::) {
        my $file = substr $key, 2;
        next if $file =~ /^\(eval|[\t\n]/;
        my $path = $file =~ m{^(?:[A-Za-z]:)?[/\\]} ? $file : "$cwd/$file";
        next unless -f $path;
        note($file, $#{"main::$key"});
        my $hits = $seen{$file} // {};
        my @known = sort { $a <=> $b } keys %{ $known{$file} };
        my @hit = grep { $hits->{$_} } @known;
        my @miss = grep { !$hits->{$_} } @known;
        if ($^O eq 'MSWin32' && $path =~ /[^\x00-\x7f]/) {
            # Perl y nomme les fichiers dans le codage de la machine.
            require Encode;
            $path = Encode::encode('UTF-8', Encode::decode('cp' . Win32::GetACP(), $path));
        }
        print {$out} join("\t", $path, join(',', @hit), join(',', @miss)), "\n" if @hit || @miss;
    }
    close $out;
}

1;
