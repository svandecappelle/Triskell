// Génération de code : squelette de test d'une fonction, méthodes manquantes d'une interface.
package main

import (
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type choice struct {
	Name    string `json:"name"` // tel qu'on l'écrit : « io.Reader »
	Path    string `json:"path"` // vide : le paquet du fichier
	Methods int    `json:"methods"`
}
type generated struct {
	File       string    `json:"file,omitempty"`
	Text       string    `json:"text,omitempty"` // nouveau fichier
	Edit       *textEdit `json:"edit,omitempty"` // fichier existant
	Line       int       `json:"line,omitempty"`
	Note       string    `json:"note,omitempty"`
	Error      string    `json:"error,omitempty"`
	Interfaces []choice  `json:"interfaces,omitempty"`
}

func refuse(format string, args ...any) generated {
	return generated{Error: fmt.Sprintf(tr(format), args...)}
}

func generate(req request) generated {
	s := newSession(req)
	pkg, file, info := s.analyze()
	if file == nil {
		return refuse("Ce fichier n’a pas pu être analysé : corrigez d’abord ses erreurs de syntaxe")
	}
	switch req.Action {
	case "test":
		return s.test(pkg, file, info)
	case "interfaces":
		return s.interfaces(pkg)
	}
	return s.implement(pkg, file)
}

func (s *session) text(file string) string {
	switch src, _ := s.read(file); src := src.(type) {
	case string:
		return src
	case []byte:
		return string(src)
	}
	return ""
}

// names écrit les types vus d'un fichier, et retient les paquets à importer.
type names struct {
	home  *types.Package    // paquet dont les noms s'écrivent seuls
	alias map[string]string // chemin → nom, d'après les imports du fichier
	used  map[string]bool
}

func newNames(home *types.Package, text string) *names {
	n := &names{home: home, alias: map[string]string{}, used: map[string]bool{}}
	if s := parseImports(text); s != nil {
		for _, spec := range s.file.Imports {
			if spec.Name != nil && spec.Name.Name != "_" {
				n.alias[pathOf(spec)] = spec.Name.Name
			}
		}
	}
	return n
}
func (n *names) of(p *types.Package) string {
	if n.home != nil && p.Path() == n.home.Path() {
		return ""
	}
	n.used[p.Path()] = true
	switch name := n.alias[p.Path()]; name {
	case "":
		return p.Name()
	case ".":
		return ""
	default:
		return name
	}
}
func (n *names) write(t types.Type) string { return types.TypeString(t, n.of) }
func (n *names) imports(text string) string {
	paths := make([]string, 0, len(n.used))
	for p := range n.used {
		if _, ok := n.alias[p]; !ok { // sous un autre nom : déjà importé
			paths = append(paths, p)
		}
	}
	slices.Sort(paths)
	for _, p := range paths {
		text = addImport(text, p, nil)
	}
	return text
}

// result compare le nouveau texte à l'ancien ; first repère la ligne à montrer.
func (s *session) result(file, before, after, first string) generated {
	out := generated{File: file, Line: strings.Count(after[:max(strings.Index(after, first), 0)], "\n") + 1}
	if before == "" {
		out.Text = after
	} else {
		edit := difference(before, after)
		out.Edit = &edit
	}
	return out
}

// ---- test d'une fonction ----

func (s *session) test(pkg *types.Package, file *ast.File, info *types.Info) generated {
	if strings.HasSuffix(s.req.File, "_test.go") {
		return refuse("Ce fichier contient déjà des tests")
	}
	at := s.fset.File(file.FileStart).Pos(s.req.Offset)
	var fn *types.Func
	for _, d := range file.Decls {
		if d, ok := d.(*ast.FuncDecl); ok && s.lineOf(d.Pos()) <= s.lineOf(at) && at <= d.End() {
			fn, _ = info.Defs[d.Name].(*types.Func)
		}
	}
	if fn == nil || fn.Name() == "_" {
		return refuse("Placez le curseur dans la fonction ou la méthode à tester")
	}
	sig := signatureOf(fn)
	if sig.Recv() == nil && (fn.Name() == "main" && pkg.Name() == "main" || fn.Name() == "init") {
		return refuse("« %s » ne peut pas être appelée par un test", fn.Name())
	}
	// Un appel générique demande un type : le premier qui convient, à changer si besoin.
	recv, call, sig, note := concrete(pkg, fn, sig)
	if sig == nil {
		return refuse("« %s » est générique, et aucun type simple ne convient : le test est à écrire à la main", fn.Name())
	}
	var typeName string
	if recv != nil {
		t := types.Unalias(deref(recv))
		named, ok := t.(*types.Named)
		if !ok {
			return refuse("Le type de cette méthode n’est pas connu")
		}
		typeName = named.Obj().Name()
	}
	name := "Test" + separate(fn.Name())
	if typeName != "" {
		name = "Test" + separate(typeName) + "_" + fn.Name()
	}

	target, home, message := s.testFile(pkg, name, internal(pkg, fn, recv, sig))
	if message != "" {
		return generated{File: target, Line: s.testLine(target, name), Note: message}
	}
	before := s.text(target)
	n := newNames(home, before)
	body, err := format.Source([]byte(testBody(n, name, typeName, call, recv, sig)))
	if err != nil {
		return refuse("Test impossible à écrire : %v", err)
	}
	after := before
	if after == "" {
		after = "package " + pkg.Name()
		if home == nil {
			after += "_test"
		}
		after += "\n"
	}
	after = strings.TrimRight(n.imports(after), "\n") + "\n\n" + strings.TrimSpace(string(body)) + "\n"
	out := s.result(target, before, after, "func "+name+"(")
	out.Note = note
	return out
}

// L'assistant est compilé avec le Go du projet : pas de méthode plus récente que Go 1.22.
func signatureOf(f *types.Func) *types.Signature { return f.Type().(*types.Signature) }

func (s *session) lineOf(pos token.Pos) int { return s.fset.Position(pos).Line }

// separate écrit « _f » pour un nom privé : « Testf » ne serait pas un test.
func separate(name string) string {
	if r, _ := utf8.DecodeRuneInString(name); name != "" && !unicode.IsUpper(r) {
		return "_" + name
	}
	return name
}

// internal : la fonction, ou un type de sa signature, n'est visible que dans le paquet.
func internal(pkg *types.Package, fn *types.Func, recv types.Type, sig *types.Signature) bool {
	if pkg.Name() == "main" || !fn.Exported() {
		return true
	}
	private := false
	see := func(p *types.Package) string { return p.Path() + "\x00" }
	check := func(t types.Type) {
		for _, part := range strings.Split(types.TypeString(t, see), pkg.Path()+"\x00.")[1:] {
			r, _ := utf8.DecodeRuneInString(part)
			private = private || !unicode.IsUpper(r)
		}
	}
	if recv != nil {
		check(recv)
	}
	check(sig)
	return private
}

// testFile choisit le fichier et le paquet du test ; home est nul pour un paquet externe (« p_test »).
func (s *session) testFile(pkg *types.Package, name string, private bool) (target string, home *types.Package, message string) {
	dir := filepath.ToSlash(filepath.Dir(s.req.File))
	stem := strings.TrimSuffix(s.req.File, ".go")
	kinds := map[string]string{} // fichier → paquet
	external := 0
	var files []string
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		files = append(files, dir+"/"+e.Name())
	}
	for f := range s.req.Overlay {
		if filepath.ToSlash(filepath.Dir(f)) == dir && !slices.Contains(files, f) {
			files = append(files, f)
		}
	}
	for _, f := range files {
		if !strings.HasSuffix(f, "_test.go") {
			continue
		}
		tree, _ := parser.ParseFile(token.NewFileSet(), "", s.text(f), parser.SkipObjectResolution)
		if tree == nil || tree.Name == nil {
			continue
		}
		kinds[f] = tree.Name.Name
		if !strings.HasSuffix(f, "_internal_test.go") {
			if tree.Name.Name == pkg.Name()+"_test" {
				external++
			} else {
				external--
			}
		}
		for _, d := range tree.Decls {
			if d, ok := d.(*ast.FuncDecl); ok && d.Recv == nil && d.Name.Name == name {
				return f, nil, fmt.Sprintf(tr("« %s » existe déjà"), name)
			}
		}
	}
	for _, candidate := range []string{stem + "_test.go", stem + "_internal_test.go", stem + "_external_test.go"} {
		kind, exists := kinds[candidate]
		outside := kind == pkg.Name()+"_test"
		if !exists {
			// L'usage du paquet décide ; le nom « _internal_test.go » est celui qu'admet le linter testpackage.
			outside = external > 0 && !private
			if candidate == stem+"_internal_test.go" {
				outside = false
			} else if private && external > 0 {
				continue
			}
		}
		if outside && private {
			continue
		}
		if outside {
			return candidate, nil, ""
		}
		return candidate, pkg, ""
	}
	return stem + "_internal_test.go", pkg, ""
}

func (s *session) testLine(file, name string) int {
	text := s.text(file)
	return strings.Count(text[:max(strings.Index(text, "func "+name+"("), 0)], "\n") + 1
}

// concrete remplace les paramètres de type par des types simples, et rend la façon d'appeler la fonction.
func concrete(pkg *types.Package, fn *types.Func, sig *types.Signature) (recv types.Type, call func(*names) string, out *types.Signature, note string) {
	simple := []types.Type{types.Typ[types.Int], types.Typ[types.String], types.Typ[types.Float64], types.NewSlice(types.Typ[types.Int])}
	with := func(params *types.TypeParamList, try func([]types.Type) bool) string {
		for _, t := range simple {
			args := make([]types.Type, params.Len())
			for i := range args {
				args[i] = t
			}
			if try(args) {
				return fmt.Sprintf(tr("Fonction générique testée avec %s : changez-le si besoin"), t)
			}
		}
		return ""
	}
	if sig.Recv() == nil {
		plain := func(n *names) string {
			if q := n.of(pkg); q != "" {
				return q + "." + fn.Name()
			}
			return fn.Name()
		}
		if sig.TypeParams().Len() == 0 {
			return nil, plain, sig, ""
		}
		note = with(sig.TypeParams(), func(args []types.Type) bool {
			t, err := types.Instantiate(nil, sig, args, true)
			if err != nil {
				return false
			}
			out = t.(*types.Signature)
			call = func(n *names) string {
				list := make([]string, len(args))
				for i, a := range args {
					list[i] = n.write(a)
				}
				return plain(n) + "[" + strings.Join(list, ", ") + "]"
			}
			return true
		})
		return nil, call, out, note
	}
	call = func(*names) string { return fn.Name() }
	recv = sig.Recv().Type()
	if sig.RecvTypeParams().Len() == 0 {
		return recv, call, sig, ""
	}
	named, ok := types.Unalias(deref(recv)).(*types.Named)
	if !ok {
		return nil, nil, nil, ""
	}
	_, pointer := types.Unalias(recv).(*types.Pointer)
	note = with(named.Origin().TypeParams(), func(args []types.Type) bool {
		t, err := types.Instantiate(nil, named.Origin(), args, true)
		if err != nil {
			return false
		}
		recv = t
		if pointer {
			recv = types.NewPointer(t)
		}
		m, _, _ := types.LookupFieldOrMethod(recv, true, pkg, fn.Name())
		method, ok := m.(*types.Func)
		if ok {
			out = signatureOf(method)
		}
		return ok
	})
	return recv, call, out, note
}

func isError(t types.Type) bool { return types.Identical(t, types.Universe.Lookup("error").Type()) }
func isContext(t types.Type) bool {
	n, ok := types.Unalias(t).(*types.Named)
	return ok && n.Obj().Pkg() != nil && n.Obj().Pkg().Path() == "context" && n.Obj().Name() == "Context"
}

// simple : « != » compare bien les valeurs, et pas des adresses.
func simple(t types.Type) bool {
	switch u := t.Underlying().(type) {
	case *types.Basic:
		return true
	case *types.Array:
		return simple(u.Elem())
	case *types.Struct:
		for i := range u.NumFields() {
			if !simple(u.Field(i).Type()) {
				return false
			}
		}
		return true
	}
	return false
}

func testBody(n *names, name, typeName string, call func(*names) string, recv types.Type, sig *types.Signature) string {
	taken := map[string]bool{"name": true, "_": true, "": true}
	field := func(wanted, other string) string {
		if taken[wanted] || token.IsKeyword(wanted) {
			wanted = other
		}
		for base, i := wanted, 2; taken[wanted]; i++ {
			wanted = fmt.Sprint(base, i)
		}
		taken[wanted] = true
		return wanted
	}
	results := sig.Results()
	failing := results.Len() > 0 && isError(results.At(results.Len()-1).Type())
	count := results.Len()
	if failing {
		count--
		taken["wantErr"] = true
	}
	want := make([]string, count)
	got := make([]string, count)
	for i := range count {
		want[i], got[i] = "want", "got"
		if i > 0 {
			want[i], got[i] = fmt.Sprint("want", i+1), fmt.Sprint("got", i+1)
		}
		taken[want[i]] = true
	}
	n.used["testing"] = true

	var fields, args strings.Builder
	fields.WriteString("name string\n")
	target := call(n)
	shown := target
	if recv != nil {
		r := field(sig.Recv().Name(), "recv")
		fmt.Fprintf(&fields, "%s %s\n", r, n.write(recv))
		target, shown = "tt."+r+"."+target, typeName+"."+target
	}
	params := sig.Params()
	for i := range params.Len() {
		p := params.At(i)
		if i > 0 {
			args.WriteString(", ")
		}
		if isContext(p.Type()) {
			n.used["context"] = true
			args.WriteString(n.of(types.Unalias(p.Type()).(*types.Named).Obj().Pkg()) + ".Background()")
			continue
		}
		f := field(p.Name(), fmt.Sprint("arg", i+1))
		fmt.Fprintf(&fields, "%s %s\n", f, n.write(p.Type()))
		args.WriteString("tt." + f)
		if sig.Variadic() && i == params.Len()-1 {
			args.WriteString("...")
		}
	}
	for i := range count {
		fmt.Fprintf(&fields, "%s %s\n", want[i], n.write(results.At(i).Type()))
	}
	if failing {
		fields.WriteString("wantErr bool\n")
	}
	invoke := target + "(" + args.String() + ")"

	var b strings.Builder
	testing := n.of(types.NewPackage("testing", "testing"))
	if testing != "" {
		testing += "."
	}
	fmt.Fprintf(&b, "func %s(t *%sT) {\ntests := []struct {\n%s}{\n%s\n}\nfor _, tt := range tests {\nt.Run(tt.name, func(t *%sT) {\n", name, testing, fields.String(), tr("// TODO: ajouter les cas à tester."), testing)
	switch {
	case count == 0 && failing:
		fmt.Fprintf(&b, "if err := %s; (err != nil) != tt.wantErr {\nt.Errorf(\"%s() error = %%v, wantErr %%v\", err, tt.wantErr)\n}\n", invoke, shown)
	case count == 0:
		b.WriteString(invoke + "\n")
	default:
		left := strings.Join(got, ", ")
		if failing {
			left += ", err"
		}
		fmt.Fprintf(&b, "%s := %s\n", left, invoke)
		if failing {
			fmt.Fprintf(&b, "if (err != nil) != tt.wantErr {\nt.Fatalf(\"%s() error = %%v, wantErr %%v\", err, tt.wantErr)\n}\n", shown)
		}
		for i := range count {
			differs := got[i] + " != tt." + want[i]
			if !simple(results.At(i).Type()) {
				reflect := n.of(types.NewPackage("reflect", "reflect"))
				if reflect != "" {
					reflect += "."
				}
				differs = fmt.Sprintf("!%sDeepEqual(%s, tt.%s)", reflect, got[i], want[i])
			}
			fmt.Fprintf(&b, "if %s {\nt.Errorf(\"%s() %s = %%v, want %%v\", %s, tt.%s)\n}\n", differs, shown, got[i], got[i], want[i])
		}
	}
	b.WriteString("})\n}\n}\n")
	return b.String()
}

// ---- méthodes d'une interface ----

// usable : une interface que l'on peut implémenter soi-même.
func usable(o types.Object, home *types.Package) *types.Interface {
	t, ok := o.(*types.TypeName)
	if !ok {
		return nil
	}
	if named, ok := t.Type().(*types.Named); ok && named.TypeParams().Len() > 0 {
		return nil
	}
	i, ok := t.Type().Underlying().(*types.Interface)
	if !ok || !i.IsMethodSet() || i.NumMethods() == 0 {
		return nil
	}
	for k := range i.NumMethods() {
		if m := i.Method(k); !m.Exported() && m.Pkg().Path() != home.Path() {
			return nil
		}
	}
	return i
}

func (s *session) interfaces(pkg *types.Package) generated {
	out := generated{Interfaces: []choice{}}
	add := func(p *types.Package, path, prefix string) {
		for _, name := range p.Scope().Names() {
			o := p.Scope().Lookup(name)
			if prefix != "" && !o.Exported() {
				continue
			}
			if i := usable(o, pkg); i != nil {
				out.Interfaces = append(out.Interfaces, choice{prefix + name, path, i.NumMethods()})
			}
		}
	}
	add(pkg, "", "")
	for _, path := range s.req.Add {
		if p, err := s.load(path); err == nil && p != nil && p.Path() != pkg.Path() {
			add(p, path, p.Name()+".")
		}
	}
	out.Interfaces = append(out.Interfaces, choice{"error", "", 1})
	return out
}

// shape compare deux signatures sans leurs noms de paramètres, même si leurs paquets ont été lus séparément.
func shape(sig *types.Signature) string {
	full := func(p *types.Package) string { return p.Path() }
	list := func(t *types.Tuple) string {
		var all []string
		for i := range t.Len() {
			all = append(all, types.TypeString(bare(t.At(i).Type()), full))
		}
		return strings.Join(all, ", ")
	}
	return fmt.Sprint("(", list(sig.Params()), ") (", list(sig.Results()), ") ", sig.Variadic())
}

// bare écarte les noms des paramètres d'un type fonction, et les alias.
func bare(t types.Type) types.Type {
	t = types.Unalias(t)
	f, ok := t.(*types.Signature)
	if !ok {
		return t
	}
	strip := func(t *types.Tuple) *types.Tuple {
		var all []*types.Var
		for i := range t.Len() {
			all = append(all, types.NewVar(token.NoPos, nil, "", bare(t.At(i).Type())))
		}
		return types.NewTuple(all...)
	}
	return types.NewSignatureType(nil, nil, nil, strip(f.Params()), strip(f.Results()), f.Variadic())
}

func (s *session) implement(pkg *types.Package, file *ast.File) generated {
	o := s.wanted(pkg, file)
	if o == nil {
		return refuse("Placez le curseur sur le type à compléter")
	}
	named, ok := o.Type().(*types.Named)
	if !ok || o.IsAlias() {
		return refuse("« %s » est un alias : placez-vous sur le type d’origine", o.Name())
	}
	switch named.Underlying().(type) {
	case *types.Interface, *types.Pointer:
		return refuse("« %s » ne peut pas recevoir de méthodes", o.Name())
	}

	// L'interface, dans ce paquet, un autre, ou prédéfinie.
	from, short := pkg, s.req.NewName[strings.LastIndexByte(s.req.NewName, '.')+1:]
	if len(s.req.Add) > 0 {
		p, err := s.load(s.req.Add[0])
		if err != nil || p == nil {
			return refuse("Paquet illisible : %s", s.req.Add[0])
		}
		from = p
	}
	found := from.Scope().Lookup(short)
	if found == nil && from == pkg {
		found = types.Universe.Lookup(short)
	}
	if found == nil {
		return refuse("Interface introuvable : %s", s.req.NewName)
	}
	want := usable(found, pkg)
	if want == nil {
		return refuse("« %s » n’est pas une interface que l’on peut implémenter", s.req.NewName)
	}

	target := s.fset.Position(o.Pos()).Filename
	before := s.text(target)
	n := newNames(pkg, before)
	receiver, pointer := receiverStyle(named)
	params := ""
	if list := named.TypeParams(); list.Len() > 0 {
		var all []string
		for i := range list.Len() {
			all = append(all, list.At(i).Obj().Name())
		}
		params = "[" + strings.Join(all, ", ") + "]"
	}
	var b strings.Builder
	var conflicts []string
	first := ""
	for k := range want.NumMethods() {
		m := want.Method(k)
		sig := signatureOf(m)
		have, _, _ := types.LookupFieldOrMethod(types.NewPointer(named), true, pkg, m.Name())
		if have != nil {
			if f, ok := have.(*types.Func); !ok || shape(signatureOf(f)) != shape(sig) {
				conflicts = append(conflicts, m.Name())
			}
			continue
		}
		taken := map[string]bool{}
		for i := range sig.Params().Len() {
			taken[sig.Params().At(i).Name()] = true
		}
		for i := range sig.Results().Len() {
			taken[sig.Results().At(i).Name()] = true
		}
		r := receiver
		if taken[r] {
			r = "recv"
		}
		star := ""
		if pointer {
			star = "*"
		}
		head := fmt.Sprintf("func (%s %s%s%s) %s(", r, star, o.Name(), params, m.Name())
		if first == "" {
			first = head
		}
		fmt.Fprintf(&b, "\n\n// %s\n%s%s {\n\tpanic(%q)\n}", fmt.Sprintf(tr("%s implémente %s."), m.Name(), s.req.NewName), head, strings.TrimPrefix(signatureText(n, sig), "("), tr("à écrire"))
	}
	if len(conflicts) > 0 {
		return refuse("« %s » a déjà %s, avec une autre signature que %s", o.Name(), strings.Join(conflicts, ", "), s.req.NewName)
	}
	if first == "" {
		return generated{Note: fmt.Sprintf(tr("« %s » implémente déjà %s"), o.Name(), s.req.NewName)}
	}
	at := s.after(o, target, before)
	return s.result(target, before, n.imports(before[:at]+b.String()+before[at:]), first)
}

// wanted : le type nommé par la requête, celui sous le curseur, ou celui de la méthode sous le curseur.
func (s *session) wanted(pkg *types.Package, file *ast.File) *types.TypeName {
	name := s.req.Type
	if name == "" {
		at := s.fset.File(file.FileStart).Pos(s.req.Offset)
		for _, d := range file.Decls {
			if at < d.Pos() && s.lineOf(at) != s.lineOf(d.Pos()) || at > d.End() {
				continue
			}
			switch d := d.(type) {
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					if t, ok := spec.(*ast.TypeSpec); ok && s.lineOf(t.Pos()) <= s.lineOf(at) && at <= t.End() {
						name = t.Name.Name
					}
				}
			case *ast.FuncDecl:
				if d.Recv != nil && len(d.Recv.List) == 1 {
					ast.Inspect(d.Recv.List[0].Type, func(x ast.Node) bool {
						if id, ok := x.(*ast.Ident); ok && name == "" {
							name = id.Name
						}
						return true
					})
				}
			}
		}
	}
	o, _ := pkg.Scope().Lookup(name).(*types.TypeName)
	return o
}

// receiverStyle suit les méthodes existantes ; sans elles, un pointeur.
func receiverStyle(named *types.Named) (name string, pointer bool) {
	pointer = named.NumMethods() == 0
	for i := range named.NumMethods() {
		r := signatureOf(named.Method(i)).Recv()
		if _, ok := types.Unalias(r.Type()).(*types.Pointer); ok {
			pointer = true
		}
		if name == "" && r.Name() != "_" {
			name = r.Name()
		}
	}
	if name == "" {
		r, _ := utf8.DecodeRuneInString(named.Obj().Name())
		name = string(unicode.ToLower(r))
	}
	return name, pointer
}

// signatureText écrit « (p []byte) (n int, err error) », en nommant les paramètres qui ne le sont pas.
func signatureText(n *names, sig *types.Signature) string {
	var all []*types.Var
	params := sig.Params()
	for i := range params.Len() {
		p := params.At(i)
		name := p.Name()
		if name == "" {
			name = fmt.Sprint("arg", i+1)
			if isContext(p.Type()) {
				name = "ctx"
			}
		}
		all = append(all, types.NewVar(token.NoPos, nil, name, p.Type()))
	}
	return strings.TrimPrefix(n.write(types.NewSignatureType(nil, nil, nil, types.NewTuple(all...), sig.Results(), sig.Variadic())), "func")
}

// after rend la fin de la dernière méthode du type dans son fichier, ou celle de sa déclaration.
func (s *session) after(o *types.TypeName, target, text string) int {
	end := 0
	for _, f := range s.parse([]string{target}) {
		for _, d := range f.Decls {
			mine := d.Pos() <= o.Pos() && o.Pos() < d.End()
			if d, ok := d.(*ast.FuncDecl); ok && d.Recv != nil && len(d.Recv.List) == 1 {
				t := d.Recv.List[0].Type
				if x, ok := t.(*ast.StarExpr); ok {
					t = x.X
				}
				switch x := t.(type) {
				case *ast.IndexExpr:
					t = x.X
				case *ast.IndexListExpr:
					t = x.X
				}
				id, ok := t.(*ast.Ident)
				mine = ok && id.Name == o.Name()
			}
			if mine {
				end = max(end, s.offset(d.End()))
			}
		}
	}
	if i := strings.IndexByte(text[end:], '\n'); i >= 0 {
		return end + i
	}
	return len(text)
}
