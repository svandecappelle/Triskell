// Aide sur les paramètres et gestion des imports, avec la seule bibliothèque standard.
package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// importable est un paquet que le fichier pourrait importer.
type importable struct {
	Name string
	Path string
	Std  bool
}
type textEdit struct {
	Range   span   `json:"range"`
	NewText string `json:"newText"`
}
type signature struct {
	Label  string   `json:"label"`
	Doc    string   `json:"doc,omitempty"`
	Params [][2]int `json:"params"` // unités UTF-16 dans Label
	Active int      `json:"active"`
}
type missing struct {
	Name    string   `json:"name"`
	Members []string `json:"members"`
}
type assistance struct {
	Signature  *signature          `json:"signature,omitempty"`
	Edits      map[string]textEdit `json:"edits,omitempty"` // une par import demandé
	Edit       *textEdit           `json:"edit,omitempty"`  // toutes ensemble
	Unresolved []missing           `json:"unresolved,omitempty"`
	Unused     []string            `json:"unused,omitempty"`
	Error      string              `json:"error,omitempty"`
}

func assist(req request) assistance {
	text := req.Overlay[req.File]
	switch req.Action {
	case "signature":
		return assistance{Signature: signatureAt(req, text)}
	case "organize":
		return unresolved(req)
	}
	std := map[string]bool{}
	for _, p := range req.Importable {
		std[p.Path] = p.Std
	}
	out := assistance{Edits: map[string]textEdit{}}
	all := removeImports(text, req.Remove)
	for _, p := range req.Add {
		if next := addImport(text, p, std); next != text {
			out.Edits[p] = difference(text, next)
		}
		all = addImport(all, p, std)
	}
	if all != text {
		edit := difference(text, all)
		out.Edit = &edit
	}
	return out
}

// ---- aide sur les paramètres ----

var builtins = map[string]string{
	"append": "append(slice []T, elems ...T) []T", "cap": "cap(v T) int", "clear": "clear(t T)", "close": "close(c chan<- T)",
	"complex": "complex(r, i FloatType) ComplexType", "copy": "copy(dst, src []T) int", "delete": "delete(m map[K]V, key K)", "imag": "imag(c ComplexType) FloatType",
	"len": "len(v T) int", "make": "make(t T, size ...int) T", "max": "max(x T, y ...T) T", "min": "min(x T, y ...T) T", "new": "new(T) *T",
	"panic": "panic(v any)", "print": "print(args ...T)", "println": "println(args ...T)", "real": "real(c ComplexType) FloatType", "recover": "recover() any",
}

func signatureAt(req request, text string) *signature {
	if req.Offset < 0 || req.Offset > len(text) {
		return nil
	}
	before, after := text[:req.Offset], text[req.Offset:]
	// Un argument manquant est remplacé par un nom ; une parenthèse ou un bloc absents sont ajoutés.
	tries := []string{"", ")", ") {}"}
	if t := strings.TrimRight(before, " \t\r\n"); strings.HasSuffix(t, "(") || strings.HasSuffix(t, ",") {
		tries = []string{marker, marker + ",", marker + ")", marker + ") {}"}
	}
	s := newSession(req)
	for _, insert := range tries {
		s.reset()
		s.req.Overlay[req.File] = before + insert + after
		if found := s.signature(text); found != nil {
			return found
		}
		// Code complet : il n'y a rien à réparer, le curseur n'est dans aucun appel.
		if _, err := parser.ParseFile(token.NewFileSet(), "", s.req.Overlay[req.File], parser.SkipObjectResolution); err == nil {
			break
		}
	}
	return nil
}

func (s *session) signature(text string) *signature {
	pkg, file, info := s.analyze()
	if file == nil {
		return nil
	}
	at := s.fset.File(file.FileStart).Pos(s.req.Offset)
	var call *ast.CallExpr
	ast.Inspect(file, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CallExpr:
			if n.Lparen < at && at <= n.Rparen {
				call = n
			}
		case *ast.FuncLit: // le corps d'une fonction passée en argument n'est plus un argument
			if n.Body.Lbrace < at && at <= n.Body.Rbrace {
				call = nil
			}
		}
		return true
	})
	if call == nil {
		return nil
	}
	active := 0
	for _, a := range call.Args {
		if a.End() <= at && strings.Contains(text[s.offset(a.End()):s.req.Offset], ",") {
			active++
		}
	}
	fun := ast.Unparen(call.Fun)
	switch x := fun.(type) { // f[int](…)
	case *ast.IndexExpr:
		fun = x.X
	case *ast.IndexListExpr:
		fun = x.X
	}
	var id *ast.Ident
	switch x := fun.(type) {
	case *ast.Ident:
		id = x
	case *ast.SelectorExpr:
		id = x.Sel
	}
	tv := info.Types[call.Fun]
	var object types.Object
	if id != nil {
		object = info.Uses[id]
	}
	if b, ok := object.(*types.Builtin); ok {
		return builtinSignature(builtins[b.Name()], active)
	}
	if tv.IsType() {
		return nil
	}
	t := tv.Type
	if t == nil && object != nil {
		t = object.Type()
	}
	if t == nil {
		return nil
	}
	sig, ok := t.Underlying().(*types.Signature)
	if !ok {
		return nil
	}
	name := "func"
	if id != nil {
		name = id.Name
	}
	out := describe(name, sig, (&builder{pkg: pkg}).qualifier, active)
	if object != nil {
		if pos := s.declared(object); pos.IsValid() {
			out.Doc, _ = s.doc(pos)
		}
	}
	return out
}

func (s *session) offset(pos token.Pos) int { return s.fset.File(pos).Offset(pos) }

func describe(name string, sig *types.Signature, q types.Qualifier, active int) *signature {
	out := &signature{Label: name, Params: [][2]int{}, Active: active}
	size := func() int { return len(utf16.Encode([]rune(out.Label))) }
	if tp := sig.TypeParams(); tp.Len() > 0 {
		var list []string
		for i := range tp.Len() {
			list = append(list, tp.At(i).Obj().Name()+" "+types.TypeString(tp.At(i).Constraint(), q))
		}
		out.Label += "[" + strings.Join(list, ", ") + "]"
	}
	out.Label += "("
	params := sig.Params()
	for i := range params.Len() {
		if i > 0 {
			out.Label += ", "
		}
		start := size()
		p := params.At(i)
		if p.Name() != "" {
			out.Label += p.Name() + " "
		}
		if list, ok := p.Type().(*types.Slice); ok && sig.Variadic() && i == params.Len()-1 {
			out.Label += "..." + types.TypeString(list.Elem(), q)
		} else {
			out.Label += types.TypeString(p.Type(), q)
		}
		out.Params = append(out.Params, [2]int{start, size()})
	}
	out.Label += ")"
	switch r := sig.Results(); {
	case r.Len() == 1 && r.At(0).Name() == "":
		out.Label += " " + types.TypeString(r.At(0).Type(), q)
	case r.Len() > 0:
		out.Label += " " + types.TypeString(r, q)
	}
	if sig.Variadic() {
		out.Active = min(active, params.Len()-1)
	}
	return out
}

func builtinSignature(label string, active int) *signature {
	if label == "" {
		return nil
	}
	out := &signature{Label: label, Params: [][2]int{}, Active: active}
	open, end := strings.Index(label, "("), strings.Index(label, ")")
	start := open + 1
	for _, p := range strings.Split(label[start:end], ", ") {
		if p != "" {
			out.Params = append(out.Params, [2]int{start, start + len(p)})
		}
		start += len(p) + 2
	}
	if strings.Contains(label, "...") {
		out.Active = min(active, len(out.Params)-1)
	}
	return out
}

// ---- imports ----

// unresolved cherche les paquets utilisés sans être importés, et l'inverse.
func unresolved(req request) assistance {
	if _, err := parser.ParseFile(token.NewFileSet(), "", req.Overlay[req.File], parser.SkipObjectResolution); err != nil {
		return assistance{Error: tr("Le fichier contient une erreur de syntaxe : corrigez-la avant d’organiser les imports")}
	}
	s := newSession(req)
	_, file, info := s.analyze()
	if file == nil {
		return assistance{}
	}
	out := assistance{}
	used := map[types.Object]bool{}
	for _, o := range info.Uses {
		used[o] = true
	}
	ast.Inspect(file, func(n ast.Node) bool {
		sel, ok := n.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		x, ok := sel.X.(*ast.Ident)
		if !ok || info.Uses[x] != nil || info.Defs[x] != nil {
			return true
		}
		i := slices.IndexFunc(out.Unresolved, func(m missing) bool { return m.Name == x.Name })
		if i < 0 {
			i = len(out.Unresolved)
			out.Unresolved = append(out.Unresolved, missing{Name: x.Name})
		}
		if !slices.Contains(out.Unresolved[i].Members, sel.Sel.Name) {
			out.Unresolved[i].Members = append(out.Unresolved[i].Members, sel.Sel.Name)
		}
		return true
	})
	for _, spec := range file.Imports {
		o := info.Implicits[spec]
		if spec.Name != nil {
			o = info.Defs[spec.Name]
		}
		// Le vrai nom d'un paquet introuvable est inconnu : dans le doute, son import reste.
		if p, ok := o.(*types.PkgName); ok && p.Name() != "_" && p.Name() != "." && !used[p] && p.Imported().Complete() {
			out.Unused = append(out.Unused, importKey(spec))
		}
	}
	return out
}

// importKey désigne un import par son nom et son chemin, tels qu'ils sont écrits.
func importKey(spec *ast.ImportSpec) string {
	if spec.Name != nil {
		return spec.Name.Name + " " + spec.Path.Value
	}
	return spec.Path.Value
}

type source struct {
	text string
	fset *token.FileSet
	file *ast.File
}

func parseImports(text string) *source {
	fset := token.NewFileSet()
	f, _ := parser.ParseFile(fset, "", text, parser.ImportsOnly|parser.ParseComments)
	if f == nil || f.Name == nil || f.Name.Name == "_" {
		return nil
	}
	return &source{text, fset, f}
}
func (s *source) at(pos token.Pos) int   { return s.fset.File(pos).Offset(pos) }
func (s *source) line(pos token.Pos) int { return s.fset.Position(pos).Line }
func (s *source) lineStart(offset int) int {
	return strings.LastIndexByte(s.text[:offset], '\n') + 1
}
func (s *source) lineEnd(offset int) int {
	if i := strings.IndexByte(s.text[offset:], '\n'); i >= 0 {
		return offset + i
	}
	return len(s.text)
}
func (s *source) insert(offset int, added string) string {
	return s.text[:offset] + added + s.text[offset:]
}

func pathOf(spec *ast.ImportSpec) string {
	p, _ := strconv.Unquote(spec.Path.Value)
	return p
}

// addImport ajoute un import là où gofmt et goimports l'attendent : dans le groupe de même origine, à sa place alphabétique.
func addImport(text, added string, std map[string]bool) string {
	s := parseImports(text)
	if s == nil {
		return text
	}
	quoted := strconv.Quote(added)
	isStd := func(p string) bool {
		if known, ok := std[p]; ok {
			return known
		}
		first, _, _ := strings.Cut(p, "/")
		return !strings.Contains(first, ".")
	}
	var group *ast.GenDecl
	var singles []*ast.GenDecl
	var last ast.Decl
	for _, d := range s.file.Decls {
		g, ok := d.(*ast.GenDecl)
		if !ok || g.Tok != token.IMPORT {
			continue
		}
		last = g
		if len(g.Specs) == 1 && pathOf(g.Specs[0].(*ast.ImportSpec)) == "C" {
			continue // son commentaire est du code C : à ne pas toucher
		}
		for _, spec := range g.Specs {
			if spec := spec.(*ast.ImportSpec); spec.Name == nil && pathOf(spec) == added {
				return text
			}
		}
		if !g.Lparen.IsValid() {
			singles = append(singles, g)
		} else if group == nil {
			group = g
		}
	}
	switch {
	case group != nil:
		return s.insertInGroup(group, quoted, isStd)
	case len(singles) == 1:
		spec := singles[0].Specs[0].(*ast.ImportSpec)
		old := text[s.at(spec.Pos()):s.at(spec.Path.End())]
		first, second, gap := quoted, old, "\n\t"
		if isStd(added) != isStd(pathOf(spec)) {
			gap = "\n\n\t"
		}
		if isStd(pathOf(spec)) && !isStd(added) || isStd(added) == isStd(pathOf(spec)) && pathOf(spec) < added {
			first, second = old, quoted
		}
		return text[:s.at(singles[0].Pos())] + "import (\n\t" + first + gap + second + "\n)" + text[s.at(spec.Path.End()):]
	case last != nil:
		end := s.lineEnd(s.at(last.End()))
		if len(singles) > 0 {
			return s.insert(end, "\nimport "+quoted)
		}
		return s.insert(end, "\n\nimport "+quoted)
	}
	end := s.lineEnd(s.at(s.file.Name.End()))
	added = "\n\nimport " + quoted
	if rest := text[min(end+1, len(text)):]; rest != "" && strings.TrimSpace(rest[:firstLine(rest)]) != "" {
		added += "\n"
	}
	return s.insert(end, added)
}

// firstLine rend la longueur de la première ligne.
func firstLine(text string) int {
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		return i
	}
	return len(text)
}

func (s *source) insertInGroup(group *ast.GenDecl, quoted string, isStd func(string) bool) string {
	if s.line(group.Lparen) == s.line(group.Rparen) || len(group.Specs) == 0 {
		return s.insert(s.at(group.Lparen)+1, quoted+"; ")
	}
	added, _ := strconv.Unquote(quoted)
	start := func(spec *ast.ImportSpec) int {
		pos := spec.Pos()
		if spec.Doc != nil {
			pos = spec.Doc.Pos()
		}
		return s.lineStart(s.at(pos))
	}
	// Sections séparées par une ligne vide.
	var sections [][]*ast.ImportSpec
	previous := -2
	for _, spec := range group.Specs {
		spec := spec.(*ast.ImportSpec)
		first := spec.Pos()
		if spec.Doc != nil {
			first = spec.Doc.Pos()
		}
		if s.line(first) > previous+1 {
			sections = append(sections, nil)
		}
		sections[len(sections)-1] = append(sections[len(sections)-1], spec)
		previous = s.line(spec.End())
	}
	for _, section := range sections {
		if !slices.ContainsFunc(section, func(x *ast.ImportSpec) bool { return isStd(pathOf(x)) == isStd(added) }) {
			continue
		}
		for _, spec := range section {
			if isStd(pathOf(spec)) == isStd(added) && pathOf(spec) > added {
				return s.insert(start(spec), "\t"+quoted+"\n")
			}
		}
		return s.insert(s.lineEnd(s.at(section[len(section)-1].End())), "\n\t"+quoted)
	}
	if isStd(added) {
		return s.insert(start(sections[0][0]), "\t"+quoted+"\n\n")
	}
	end := group.Specs[len(group.Specs)-1].End()
	return s.insert(s.lineEnd(s.at(end)), "\n\n\t"+quoted)
}

var (
	afterOpen   = regexp.MustCompile(`^(import\s*\()\s*\n(?:[ \t]*\n)+`)
	beforeClose = regexp.MustCompile(`\n(?:[ \t]*\n)+(\s*\))$`)
	blankLines  = regexp.MustCompile(`\n(?:[ \t]*\n){2,}`)
)

func removeImports(text string, keys []string) string {
	if len(keys) == 0 {
		return text
	}
	s := parseImports(text)
	if s == nil {
		return text
	}
	for i := len(s.file.Decls) - 1; i >= 0; i-- {
		g, ok := s.file.Decls[i].(*ast.GenDecl)
		if !ok || g.Tok != token.IMPORT {
			continue
		}
		unwanted := func(spec ast.Spec) bool { return slices.Contains(keys, importKey(spec.(*ast.ImportSpec))) }
		if !slices.ContainsFunc(g.Specs, unwanted) {
			continue
		}
		from, to := s.at(g.Pos()), s.at(g.End())
		if !slices.ContainsFunc(g.Specs, func(x ast.Spec) bool { return !unwanted(x) }) {
			from, to = s.lineStart(from), min(s.lineEnd(to)+1, len(text))
			// Une seule ligne vide reste entre ce qui précède et ce qui suit.
			if strings.HasSuffix(text[:from], "\n\n") && strings.HasPrefix(text[to:], "\n") {
				to++
			}
			text = text[:from] + text[to:]
			continue
		}
		block := text[from:to]
		for j := len(g.Specs) - 1; j >= 0; j-- {
			spec := g.Specs[j].(*ast.ImportSpec)
			if !unwanted(spec) {
				continue
			}
			a, b := s.at(spec.Pos()), s.at(spec.End())
			begin, end := s.lineStart(a), s.lineEnd(b)
			alone := strings.TrimSpace(text[begin:a]) == "" && !strings.Contains(strings.SplitN(text[b:end], "//", 2)[0], ";")
			if alone {
				a, b = begin, min(end+1, to)
			} else if rest := strings.TrimLeft(text[b:], " \t"); strings.HasPrefix(rest, ";") {
				b = len(text) - len(rest) + 1
			}
			block = block[:a-from] + block[b-from:]
		}
		block = afterOpen.ReplaceAllString(block, "$1\n")
		block = beforeClose.ReplaceAllString(block, "\n$1")
		block = blankLines.ReplaceAllString(block, "\n\n")
		text = text[:from] + block + text[to:]
	}
	return text
}

// difference rend la plus petite modification qui mène d'un texte à l'autre.
func difference(before, after string) textEdit {
	start := 0
	for start < min(len(before), len(after)) && before[start] == after[start] {
		start++
	}
	for start > 0 && start < len(before) && !utf8.RuneStart(before[start]) {
		start--
	}
	end := 0
	for end < min(len(before), len(after))-start && before[len(before)-1-end] == after[len(after)-1-end] {
		end++
	}
	for end > 0 && !utf8.RuneStart(before[len(before)-end]) {
		end--
	}
	at := func(offset int) position {
		begin := strings.LastIndexByte(before[:offset], '\n') + 1
		return position{strings.Count(before[:offset], "\n"), len(utf16.Encode([]rune(before[begin:offset])))}
	}
	return textEdit{span{at(start), at(len(before) - end)}, after[start : len(after)-end]}
}

// packages propose les paquets pas encore importés dont le nom commence comme le mot en cours.
func (b *builder) packages(req request, text, prefix string, file *ast.File) {
	if prefix == "" {
		return
	}
	have := map[string]bool{}
	for _, spec := range file.Imports {
		have[pathOf(spec)] = true
	}
	std := map[string]bool{}
	for _, p := range req.Importable {
		std[p.Path] = p.Std
	}
	first, _ := utf8.DecodeRuneInString(strings.ToLower(prefix))
	for _, p := range req.Importable {
		if r, _ := utf8.DecodeRuneInString(p.Name); r != first || have[p.Path] || b.seen[p.Name] {
			continue
		}
		next := addImport(text, p.Path, std)
		if next == text {
			continue
		}
		rank := "55"
		if !p.Std {
			rank = "54"
		}
		b.items = append(b.items, item{
			Label: p.Name, Kind: kindModule, Detail: "importe " + strconv.Quote(p.Path), Sort: rank + p.Name + path.Dir(p.Path),
			Details: &labelDetails{Description: p.Path}, Edits: []textEdit{difference(text, next)},
		})
	}
}
