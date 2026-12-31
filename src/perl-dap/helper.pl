# Chargé dans le programme débogué, à l'intérieur de perl5db.
package Triskell::DB;
use strict;
no strict 'refs';
no warnings;
use B ();
use Cwd ();
use File::Spec ();
use Scalar::Util ();

our (@refs, %want, $r, %hits, $die);
my $LIMIT = 500;

{ my $old = select(STDOUT); $| = 1; select($old); }

sub json {
    my ($v) = @_;
    return 'null' if !defined $v;
    return '[' . join(',', map { json($_) } @$v) . ']' if ref $v eq 'ARRAY';
    return '{' . join(',', map { json("$_") . ':' . json($v->{$_}) } keys %$v) . '}' if ref $v eq 'HASH';
    return $$v if ref $v eq 'SCALAR';    # nombre littéral
    $v = "$v";
    utf8::decode($v) if !utf8::is_utf8($v);
    $v =~ s/(["\\])/\\$1/g;
    $v =~ s/([^\x20-\x7e])/ord($1) > 0xffff
        ? sprintf('\\u%04x\\u%04x', 0xd800 + ((ord($1) - 0x10000) >> 10), 0xdc00 + ((ord($1) - 0x10000) & 0x3ff))
        : sprintf('\\u%04x', ord $1)/ge;
    return "\"$v\"";
}
sub reply { my $s = json($_[0]); print {$DB::OUT} "\x01$s\x02"; return }
sub num { my $n = int($_[0] // 0); return \$n }

# ---- valeurs ----
sub quoted {
    my ($v) = @_;
    return 'undef' if !defined $v;
    return $v if !ref $v && $v =~ /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?\z/;
    $v = substr($v, 0, 1000) . '…' if length $v > 1000;
    return "'$v'";
}
sub describe {    # référence vers le conteneur -> (texte, type, développable)
    my ($ref) = @_;
    my $type = Scalar::Util::reftype($ref) // '';
    return ('(' . scalar(@$ref) . ' éléments)', 'ARRAY', scalar @$ref) if $type eq 'ARRAY';
    return ('(' . scalar(keys %$ref) . ' clés)', 'HASH', scalar keys %$ref) if $type eq 'HASH';
    return ('sub', 'CODE', 0) if $type eq 'CODE';
    return ("$type", $type, 0) if $type !~ /^(?:SCALAR|REF|LVALUE|VSTRING|REGEXP)$/;
    my $v = $$ref;
    return (quoted($v), 'SCALAR', 0) if !ref $v;
    my $t = Scalar::Util::reftype($v);
    my $class = Scalar::Util::blessed($v);
    return ("qr/$v/", 'Regexp', 0) if $t eq 'REGEXP';
    my ($text, undef, $kids) = describe($v);
    $text = "\\ $text" if $t =~ /^(?:SCALAR|REF)$/;
    return (($class ? "$class " : '') . $text, $class // $t, $kids || $t eq 'REF' || $t eq 'SCALAR');
}
sub variable {
    my ($name, $ref) = @_;
    my ($text, $type, $kids) = describe($ref);
    my $id = 0;
    if ($kids) {
        my $inner = Scalar::Util::reftype($ref) =~ /^(?:ARRAY|HASH)$/ ? $ref : $$ref;
        push @refs, $inner;
        $id = 1000 + $#refs;
    }
    return { name => $name, value => $text, type => $type, variablesReference => num($id) };
}
sub children {
    my ($ref) = @_;
    my $t = Scalar::Util::reftype($ref);
    if ($t eq 'ARRAY') {
        my $last = $#$ref < $LIMIT ? $#$ref : $LIMIT;
        return map { variable("[$_]", \$ref->[$_]) } 0 .. $last;
    }
    if ($t eq 'HASH') {
        my @k = sort keys %$ref;
        $#k = $LIMIT if $#k > $LIMIT;
        return map { variable($_, \$ref->{$_}) } @k;
    }
    return variable('$$', $ref);
}
sub vars { reply([ children($refs[ $_[0] - 1000 ]) ]) }

# ---- pile ----
sub frames {
    my @t = DB::dump_trace(0);
    shift @t while @t && $t[0]{sub} ne 'DB::DB';
    shift @t;
    my @out = ({ file => $DB::filename, line => $DB::line });
    for my $f (@t) {
        $out[-1]{sub} = $f->{sub};
        push @out, { file => $f->{file}, line => $f->{line} };
    }
    $out[-1]{sub} = 'main';
    return @out;
}
# Même écriture que Triskell sous Windows : « C:/projet/main.pl ».
sub path {
    my $p = $_[0];
    $p = Cwd::abs_path($p) if -e $p;
    if ($^O eq 'MSWin32') {
        # Perl y nomme les fichiers dans le codage de la machine.
        if ($p =~ /[^\x00-\x7f]/) {
            require Encode;
            $p = Encode::encode('UTF-8', Encode::decode('cp' . Win32::GetACP(), $p));
        }
        $p =~ tr{\\}{/};
        $p =~ s/^([a-z]):/\u$1:/;
    }
    return $p;
}
sub stack {
    @refs = ();
    reply([ map { { name => $_->{sub}, file => path($_->{file}), line => num($_->{line}) } } frames() ]);
}

# ---- variables lexicales, lues dans le pad du sous-programme ----
sub cop_seq {
    my ($root, $line) = @_;
    my ($seq, @todo) = (undef, $root);
    while (my $op = shift @todo) {
        next if !$$op;
        return $op->cop_seq if ref $op eq 'B::COP' && $op->line == $line;
        next if !($op->flags & B::OPf_KIDS());
        for (my $k = $op->first; $$k; $k = $k->sibling) { push @todo, $k }
    }
    return;
}
sub scope {
    my ($index) = @_;
    my @f = frames();
    my $f = $f[$index] or return reply([]);
    my ($cv, $root, $depth) = (undef, undef, 1);
    if ($index == $#f) { ($cv, $root) = (B::main_cv(), B::main_root()) }
    elsif (defined &{ $f->{sub} }) {
        $cv = B::svref_2object(\&{ $f->{sub} });
        $root = $cv->ROOT;
        $depth += grep { $_->{sub} eq $f->{sub} } @f[ $index + 1 .. $#f ];
    }
    return reply({ anon => $f->{sub}, file => $f->{file}, line => num($f->{line}) }) if !$cv;
    my $seq = cop_seq($root, $f->{line});
    my @names = $cv->PADLIST->ARRAYelt(0)->ARRAY;
    my $pad = $cv->PADLIST->ARRAYelt($depth);
    my (%seen, @vars);
    for my $i (reverse 1 .. $#names) {
        my $n = $names[$i];
        next if ref $n eq 'B::SPECIAL' || !$n->can('PV');
        my $name = $n->PV;
        next if !defined $name || $name !~ /^[\$\@%]\w/ || $seen{$name};
        if (!($n->FLAGS & 1) && defined $seq) {
            my ($lo, $hi) = ($n->COP_SEQ_RANGE_LOW, $n->COP_SEQ_RANGE_HIGH);
            next if !($lo < $seq && $seq <= $hi);
        }
        my $sv = $pad->ARRAYelt($i);
        next if !$$sv || ref $sv eq 'B::SPECIAL';
        $seen{$name} = 1;
        push @vars, variable($name, $sv->object_2svref);
    }
    reply([ sort { $a->{name} cmp $b->{name} } @vars ]);
}
# Sous-programme anonyme : les noms viennent du source, les valeurs d'un eval dans la portée courante.
sub given { my @v; while (my ($n, $ref) = splice @_, 0, 2) { push @v, variable($n, $ref) if ref $ref } reply(\@v) }
sub lexical { my ($ref, $name) = @_; my $s = substr($name, 0, 1); my $q = "${DB::package}::" . substr($name, 1);
    my $g = $s eq '$' ? \${$q} : $s eq '@' ? \@{$q} : \%{$q}; return $ref == $g ? undef : $ref }

sub globals {
    reply([ map { variable(@$_) } ['$_', \$main::_], ['@ARGV', \@main::ARGV], ['%ENV', \%main::ENV], ['@INC', \@main::INC], ['%INC', \%main::INC], ['$@', \${"main::\x40"}], ['$!', \"$!"], ['$0', \$main::0] ]);
}

# ---- points d'arrêt ----
sub apply {
    my ($loaded, $path) = @_;
    my $lines = \@{"main::_<$loaded"};
    {
        local *DB::dbline = $main::{"_<$loaded"};
        DB::delete_breakpoint($_) for grep { $DB::dbline{$_} } keys %DB::dbline;
    }
    my %done;
    for my $bp (@{ $want{$path} || [] }) {
        my $l = $bp->[0];
        my $max = $l + 20;
        $l++ while $l < $max && $l <= $#$lines && $lines->[$l] == 0;
        next if $l > $#$lines || $lines->[$l] == 0;
        DB::break_on_filename_line($loaded, $l, length $bp->[1] ? $bp->[1] : 1);
        $done{ $bp->[0] } = $l;
    }
    return \%done;
}
sub set {
    my ($path, @bps) = @_;
    $want{$path} = \@bps;
    my $done = {};
    for my $key (grep { /^_</ } keys %main::) {
        my $name = substr($key, 2);
        next if $name =~ /^\(eval/ || !-e $name || path($name) ne $path;
        $done = apply($name, $path);
    }
    reply([ map { num($done->{ $_->[0] }) } @bps ]);
}
{
    no warnings 'redefine';
    my $orig = \&DB::postponed;
    *DB::postponed = sub {
        if (ref \$_[0] eq 'GLOB') {
            my $name = "$_[0]";
            $name =~ s/^\*(?:main::)?_<//;
            if (-e $name) {
                my $path = path($name);
                if ($want{$path}) {
                    my $done = apply($name, $path);
                    print {$DB::OUT} "\x03" . json({ path => $path, lines => [ map { num($_) } values %$done ] }) . "\x02";
                }
            }
        }
        goto &$orig;
    };
}
# ---- passages et messages, appelés dans la condition d'un point d'arrêt ----
sub hit {
    my ($op, $count, $condition) = @_;
    my $n = ++$hits{ join "\0", $DB::filename, $DB::line, $op, $count, $condition };
    return $op eq '==' ? $n == $count : $op eq '>=' ? $n >= $count : $op eq '<=' ? $n <= $count
        : $op eq '>' ? $n > $count : $op eq '<' ? $n < $count : $n % $count == 0;
}
sub shown {
    my ($values, $error) = @_;
    if ($error) { ($error) = split /\n/, $error; $error =~ s/ at \(eval \d+\).*//; return "<$error>" }
    return join ' ', map { !defined $_ ? 'undef' : ref $_ ? (describe(\$_))[0] : $_ } @$values;
}
sub note { print {$DB::OUT} "\x03" . json({ log => join '', @_ }) . "\x02"; return 0 }

# ---- exceptions ----
sub exceptions {
    my ($which) = @_;
    # Posé seulement s'il sert ; un programme qui a son propre $SIG{__DIE__} le remplace.
    $SIG{__DIE__} = \&DB::triskell_died if $which && !defined $die;
    $die = $which if $which || defined $die;
    reply([]);
}
{
    # Dans ce paquet, le débogueur ne s'arrête pas ; « goto » lui montre la ligne fautive, comme s'il y avait été appelé.
    package DB;
    # Le gestionnaire du débogueur, qui ajoute la pile au message.
    my $previous = $SIG{__DIE__};
    *DB::triskell_died = sub {
        my $wanted = $die && defined $^S && ($die eq 'die' || !$^S);
        # Une expression évaluée pendant un arrêt n'arrête rien.
        for (my $i = 0; $wanted && (my @c = caller $i); $i++) { $wanted = 0 if $c[3] eq 'DB::DB' }
        if ($wanted) {
            my $message = "$_[0]";
            $message =~ s/\s+\z//;
            print {$DB::OUT} "\x03" . Triskell::DB::json({ died => $message }) . "\x02";
            $DB::single = 1;
            @_ = ();
            goto &DB::DB;
        }
        goto &$previous if ref $previous eq 'CODE' && defined &$previous;
    };
}

sub result {
    my ($v) = @_;
    my @list = @$v;
    return reply(variable('', @list == 1 ? \$list[0] : $v));
}
1;
