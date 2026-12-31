// Définition, références, renommage, survol et plan d'un fichier, avec la seule bibliothèque standard.
package main

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/constant"
	"go/printer"
	"go/token"
	"go/types"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type position struct {
	Line      int `json:"line"`
	Character int `json:"character"` // unités UTF-16, comme LSP
}
type span struct {
	Start position `json:"start"`
	End   position `json:"end"`
}
type location struct {
	File  string `json:"file"`
	Range span   `json:"range"`
	Decl  bool   `json:"decl,omitempty"`
}
type symbol struct {
	Name           string   `json:"name"`
	Detail         string   `json:"detail,omitempty"`
	Kind           int      `json:"kind"` // valeurs de SymbolKind (LSP)
	Range          span     `json:"range"`
	SelectionRange span     `json:"selectionRange"`
	Children       []symbol `json:"children,omitempty"`
}
type answer struct {
	Locations []location `json:"locations,omitempty"`
	Hover     string     `json:"hover,omitempty"`
	Symbols   []symbol   `json:"symbols,omitempty"`
	Warnings  []string   `json:"warnings,omitempty"`
	Error     string     `json:"error,omitempty"`
}

// unit est un paquet vérifié depuis ses sources ; un même fichier peut appartenir à plusieurs (variantes de test).
type unit struct {
	pkg   *types.Package
	files []*ast.File
	info  *types.Info
}

// key désigne une déclaration. Les variantes d'un paquet ont des objets distincts, mais la même position.
type key string

func (s *session) source(pos token.Pos) *token.File {
	if f := s.fset.File(pos); f != nil && s.texts[f] != "" {
		return f
	}
	return nil
}

func (s *session) keyAt(pos token.Pos) key {
	f := s.source(pos)
	return key(fmt.Sprintf("@%s:%d", f.Name(), f.Offset(pos)))
}

func (s *session) key(o types.Object) key {
	if s.source(o.Pos()) != nil {
		return s.keyAt(o.Pos())
	}
	path := ""
	if o.Pkg() != nil {
		path = o.Pkg().Path()
	}
	return key(fmt.Sprintf("%s.%s:%d", path, o.Name(), s.fset.PositionFor(o.Pos(), false).Line))
}
func (k key) local() bool { return strings.HasPrefix(string(k), "@") }

func (s *session) span(pos token.Pos, length int) span {
	f := s.source(pos)
	text, start := s.texts[f], f.Offset(pos)
	at := func(offset int) position {
		begin := strings.LastIndexByte(text[:offset], '\n') + 1
		return position{strings.Count(text[:offset], "\n"), len(utf16.Encode([]rune(text[begin:offset])))}
	}
	return span{at(start), at(min(start+length, len(text)))}
}

func (s *session) locate(pos token.Pos, length int) location {
	return location{File: s.source(pos).Name(), Range: s.span(pos, length)}
}

func (s *session) file(name string) *ast.File {
	if list := s.parse([]string{name}); len(list) > 0 {
		return list[0]
	}
	return nil
}

func identAt(f *ast.File, pos token.Pos) (id *ast.Ident, spec *ast.ImportSpec) {
	ast.Inspect(f, func(n ast.Node) bool {
		if n == nil || pos < n.Pos() || pos > n.End() {
			return n == f
		}
		switch n := n.(type) {
		case *ast.Ident:
			id = n
		case *ast.ImportSpec:
			spec = n
		}
		return true
	})
	return
}

// at rend l'objet sous le curseur. Un champ incorporé renvoie à son type.
func (s *session) at(name string, offset int) (o types.Object, k key, id *ast.Ident, spec *ast.ImportSpec) {
	f := s.file(name)
	if f == nil {
		return
	}
	id, spec = identAt(f, s.fset.File(f.FileStart).Pos(min(offset, s.fset.File(f.FileStart).Size())))
	if id == nil || id == f.Name {
		return nil, "", nil, spec
	}
	for _, u := range s.units {
		if o = u.info.Uses[id]; o != nil {
			return o, s.key(o), id, spec
		}
		def, ok := u.info.Defs[id]
		if def != nil {
			return def, s.key(def), id, spec
		}
		if ok { // « x » de « switch x := v.(type) » : un objet par branche
			for _, c := range u.info.Implicits {
				if c.Pos() == id.Pos() {
					o = c
				}
			}
			return o, s.keyAt(id.Pos()), id, spec
		}
	}
	return nil, "", nil, spec
}

// declared retrouve dans les sources un objet venu d'un paquet compilé, qui n'en donne que la ligne.
func (s *session) declared(o types.Object) token.Pos {
	if s.source(o.Pos()) != nil {
		return o.Pos()
	}
	if o.Pkg() == nil {
		return token.NoPos
	}
	at := s.fset.PositionFor(o.Pos(), false)
	for _, name := range s.req.Packages[o.Pkg().Path()].Files {
		if filepath.Base(name) != filepath.Base(at.Filename) {
			continue
		}
		f := s.file(name)
		if f == nil {
			continue
		}
		found := token.NoPos
		ast.Inspect(f, func(n ast.Node) bool {
			if id, ok := n.(*ast.Ident); ok && !found.IsValid() && id.Name == o.Name() && s.fset.PositionFor(id.Pos(), false).Line == at.Line {
				found = id.Pos()
			}
			return !found.IsValid()
		})
		return found
	}
	return token.NoPos
}

func (s *session) definition() answer {
	o, k, id, spec := s.at(s.req.File, s.req.Offset)
	if o == nil && k.local() {
		return answer{Locations: []location{s.locate(id.Pos(), len(id.Name))}}
	}
	if o != nil {
		if pos := s.declared(o); pos.IsValid() {
			length := len(o.Name())
			if p, ok := o.(*types.PkgName); ok && s.texts[s.source(pos)][s.source(pos).Offset(pos)] == '"' {
				length = len(p.Imported().Path()) + 2
			}
			return answer{Locations: []location{s.locate(pos, length)}}
		}
		return answer{}
	}
	if spec != nil { // chemin d'un import : premier fichier du paquet
		path := strings.Trim(spec.Path.Value, "\"`")
		if real, ok := s.req.Imports[path]; ok {
			path = real
		}
		if files := s.req.Packages[path].Files; len(files) > 0 {
			if f := s.file(files[0]); f != nil {
				return answer{Locations: []location{s.locate(f.Name.Pos(), len(f.Name.Name))}}
			}
		}
	}
	return answer{}
}

// ---- références ----

// groups réunit les déclarations qui portent forcément le même nom.
type groups map[key]key

func (g groups) find(k key) key {
	for g[k] != "" {
		k = g[k]
	}
	return k
}
func (g groups) join(a, b key) {
	if a, b = g.find(a), g.find(b); a != b {
		// Une déclaration extérieure au projet doit rester visible : elle devient la racine.
		if a.local() {
			g[a] = b
		} else {
			g[b] = a
		}
	}
}

func receiver(o types.Object) bool {
	f, ok := o.(*types.Func)
	return ok && f.Type().(*types.Signature).Recv() != nil
}

// methods relie la méthode d'une interface du projet à celles des types qui la réalisent.
func (s *session) methods(g groups, name string) {
	type named struct {
		t types.Type
		m types.Object
	}
	var concrete, abstract []named
	for _, u := range s.units {
		seen := map[types.Type]bool{}
		add := func(t types.Type) {
			if t == nil || seen[t] {
				return
			}
			seen[t] = true
			if n, ok := t.(*types.Named); ok && n.TypeParams().Len() > 0 && n.TypeArgs().Len() == 0 {
				return
			}
			o, _, _ := types.LookupFieldOrMethod(t, true, u.pkg, name)
			if o == nil || !receiver(o) {
				return
			}
			if types.IsInterface(t) {
				abstract = append(abstract, named{t, o})
			} else {
				concrete = append(concrete, named{t, o})
			}
		}
		for _, o := range u.info.Defs {
			if t, ok := o.(*types.TypeName); ok {
				add(t.Type())
			}
		}
		for _, i := range u.info.Instances {
			add(i.Type)
		}
		for e, tv := range u.info.Types {
			if _, ok := e.(*ast.InterfaceType); ok {
				add(tv.Type)
			}
		}
	}
	for _, i := range abstract {
		iface, ok := i.t.Underlying().(*types.Interface)
		if !ok || !s.key(i.m).local() {
			continue
		}
		for _, list := range [][]named{concrete, abstract} {
			for _, c := range list {
				if types.Implements(c.t, iface) || types.Implements(types.NewPointer(c.t), iface) {
					g.join(s.key(c.m), s.key(i.m))
				}
			}
		}
	}
}

type occurrence struct {
	id   *ast.Ident
	decl bool
}

// references rend toutes les occurrences de la déclaration, dans l'ordre des fichiers.
func (s *session) references(o types.Object, k key, name string) (out []occurrence, external bool) {
	g := groups{}
	for _, u := range s.units {
		for id, def := range u.info.Defs {
			if use := u.info.Uses[id]; def != nil && use != nil { // champ incorporé
				g.join(s.key(def), s.key(use))
			}
		}
	}
	if o != nil && receiver(o) {
		s.methods(g, name)
	}
	target := g.find(k)
	found := map[token.Pos]occurrence{}
	for _, u := range s.units {
		packageNames := map[*ast.Ident]bool{}
		for _, f := range u.files {
			packageNames[f.Name] = true
		}
		for id := range u.info.Defs {
			if packageNames[id] || id.Name == "_" || u.info.Uses[id] != nil {
				continue
			}
			if g.find(s.keyAt(id.Pos())) == target {
				found[id.Pos()] = occurrence{id, true}
			}
		}
		for id, use := range u.info.Uses {
			if g.find(s.key(use)) == target {
				found[id.Pos()] = occurrence{id, false}
			}
		}
	}
	for _, v := range found {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := s.fset.PositionFor(out[i].id.Pos(), false), s.fset.PositionFor(out[j].id.Pos(), false)
		return a.Filename < b.Filename || a.Filename == b.Filename && a.Offset < b.Offset
	})
	return out, !target.local()
}

func (s *session) list(found []occurrence) []location {
	var out []location
	for _, v := range found {
		l := s.locate(v.id.Pos(), len(v.id.Name))
		l.Decl = v.decl
		out = append(out, l)
	}
	return out
}

// ---- renommage ----
func (s *session) rename() answer {
	refuse := func(format string, args ...any) answer { return answer{Error: fmt.Sprintf(tr(format), args...)} }
	to := s.req.NewName
	if !token.IsIdentifier(to) || to == "_" {
		return refuse("« %s » n’est pas un nom Go valide", to)
	}
	o, k, id, _ := s.at(s.req.File, s.req.Offset)
	if id == nil || id.Name == "_" {
		return refuse("Rien à renommer ici")
	}
	from := id.Name
	if to == from {
		return answer{}
	}
	if p, ok := o.(*types.PkgName); ok {
		if pos := s.source(p.Pos()); s.texts[pos][pos.Offset(p.Pos())] == '"' {
			return refuse("Renommer un paquet n’est pas pris en charge")
		}
	}
	if f, ok := o.(*types.Func); ok && !receiver(o) && (from == "init" || from == "main" && f.Pkg().Name() == "main") {
		return refuse("« %s » est un nom réservé par Go", from)
	}
	found, external := s.references(o, k, from)
	if external {
		return refuse("« %s » est défini hors du projet", from)
	}
	if o != nil && ast.IsExported(from) && !strings.HasPrefix(s.req.File, s.req.Root+"/") {
		return refuse("Ce fichier est hors du dossier ouvert")
	}

	// Le projet renommé est analysé à son tour : mêmes occurrences, aucune erreur nouvelle, sinon rien ne change.
	edits := map[string][]int{}
	for _, v := range found {
		p := s.fset.PositionFor(v.id.Pos(), false)
		if !strings.HasPrefix(p.Filename, s.req.Root+"/") {
			return refuse("« %s » est aussi utilisé hors du dossier ouvert : %s", from, p.Filename)
		}
		edits[p.Filename] = append(edits[p.Filename], p.Offset)
	}
	next := *s
	next.req.Overlay = map[string]string{}
	for f, text := range s.req.Overlay {
		next.req.Overlay[f] = text
	}
	expected := map[string]bool{}
	start := 0
	for name, offsets := range edits {
		text := s.texts[s.fset.File(s.file(name).FileStart)]
		var b strings.Builder
		last := 0
		for _, at := range offsets {
			b.WriteString(text[last:at])
			expected[fmt.Sprintf("%s:%d", name, b.Len())] = true
			if name == s.req.File && at <= s.req.Offset {
				start = b.Len()
			}
			b.WriteString(to)
			last = at + len(from)
		}
		next.req.Overlay[name] = b.String() + text[last:]
	}
	next.reset()
	next.check()
	before := map[string]bool{}
	for _, e := range s.errors {
		before[s.line(e)] = true
	}
	for _, e := range next.errors {
		if at := next.line(e); !before[at] {
			return refuse("Renommage refusé, le code ne compilerait plus : %s (%s)", e.Msg, at)
		}
	}
	o2, k2, id2, _ := next.at(s.req.File, start)
	same := id2 != nil
	if same {
		again, _ := next.references(o2, k2, to)
		same = len(again) == len(expected)
		for _, v := range again {
			p := next.fset.PositionFor(v.id.Pos(), false)
			same = same && expected[fmt.Sprintf("%s:%d", p.Filename, p.Offset)]
		}
	}
	if !same {
		return refuse("Renommage refusé : un autre « %s » existe déjà à portée, le code changerait de sens", to)
	}

	out := answer{Locations: s.list(found)}
	if len(s.errors) > 0 {
		out.Warnings = append(out.Warnings, tr("Le projet contient des erreurs : vérifiez qu’aucune occurrence n’a été oubliée"))
	}
	var excluded []string
	for _, name := range s.req.Ignored {
		if src, err := s.read(name); err == nil && word(src, from) {
			excluded = append(excluded, filepath.Base(name))
		}
	}
	if len(excluded) > 0 {
		out.Warnings = append(out.Warnings, fmt.Sprintf(tr("« %s » apparaît aussi dans des fichiers exclus de cette plateforme, laissés tels quels : %s"), from, strings.Join(excluded, ", ")))
	}
	if o != nil && receiver(o) {
		if name := s.satisfies(from, k); name != "" {
			out.Warnings = append(out.Warnings, fmt.Sprintf(tr("« %s » servait aussi à satisfaire %s : ce type ne la satisfait plus"), from, name))
		}
	}
	return out
}

func (s *session) line(e types.Error) string {
	p := e.Fset.PositionFor(e.Pos, false)
	rel, err := filepath.Rel(s.req.Root, p.Filename)
	if err != nil {
		rel = p.Filename
	}
	return fmt.Sprintf("%s:%d", filepath.ToSlash(rel), p.Line)
}

func word(src any, name string) bool {
	text, ok := src.(string)
	if b, isBytes := src.([]byte); !ok && isBytes {
		text = string(b)
	}
	for at := 0; ; {
		i := strings.Index(text[at:], name)
		if i < 0 {
			return false
		}
		before, _ := utf8.DecodeLastRuneInString(text[:at+i])
		after, _ := utf8.DecodeRuneInString(text[at+i+len(name):])
		if !isWord(before) && !isWord(after) {
			return true
		}
		at += i + len(name)
	}
}

// satisfies cite une interface extérieure que le type perdrait sans que le compilateur le voie (fmt.Stringer…).
func (s *session) satisfies(name string, k key) string {
	for _, u := range s.units {
		for _, o := range u.info.Defs {
			t, ok := o.(*types.TypeName)
			if !ok || types.IsInterface(t.Type()) {
				continue
			}
			if m, _, _ := types.LookupFieldOrMethod(t.Type(), true, u.pkg, name); m == nil || s.key(m) != k {
				continue
			}
			scopes := []*types.Scope{types.Universe}
			for _, p := range u.pkg.Imports() {
				scopes = append(scopes, p.Scope())
			}
			for _, scope := range scopes {
				for _, n := range scope.Names() {
					i, ok := scope.Lookup(n).(*types.TypeName)
					if !ok || i.Pkg() != nil && !i.Exported() {
						continue
					}
					iface, ok := i.Type().Underlying().(*types.Interface)
					if m, _, _ := types.LookupFieldOrMethod(i.Type(), false, nil, name); !ok || m == nil || s.key(m).local() {
						continue
					}
					if types.Implements(types.NewPointer(t.Type()), iface) {
						return types.TypeString(i.Type(), (*types.Package).Name)
					}
				}
			}
		}
	}
	return ""
}

// ---- survol ----
func (s *session) hover() answer {
	o, _, _, _ := s.at(s.req.File, s.req.Offset)
	if o == nil {
		return answer{}
	}
	qualifier := func(p *types.Package) string {
		if p == s.units[0].pkg {
			return ""
		}
		return p.Name()
	}
	text := types.ObjectString(o, qualifier)
	if c, ok := o.(*types.Const); ok && c.Val().Kind() != constant.Unknown {
		text += " = " + c.Val().String()
	}
	doc := ""
	if pos := s.declared(o); pos.IsValid() {
		var decl *ast.TypeSpec
		doc, decl = s.doc(pos)
		if _, ok := o.(*types.TypeName); ok && decl != nil {
			var b bytes.Buffer
			bare := *decl
			bare.Doc, bare.Comment = nil, nil
			if (&printer.Config{Mode: printer.UseSpaces | printer.TabIndent, Tabwidth: 4}).Fprint(&b, s.fset, &bare) == nil {
				lines := strings.Split(b.String(), "\n")
				if len(lines) > 25 {
					lines = append(lines[:25], "\t…")
				}
				text = "type " + strings.Join(lines, "\n")
			}
		}
	}
	out := "```go\n" + text + "\n```"
	if doc != "" {
		out += "\n\n" + doc
	}
	return answer{Hover: out}
}

func (s *session) doc(pos token.Pos) (doc string, decl *ast.TypeSpec) {
	f := s.file(s.source(pos).Name())
	var group *ast.CommentGroup
	first := func(list ...*ast.CommentGroup) {
		for _, g := range list {
			if group == nil {
				group = g
			}
		}
	}
	names := func(list []*ast.Ident) bool {
		for _, id := range list {
			if id.Pos() == pos {
				return true
			}
		}
		return false
	}
	var outer *ast.CommentGroup
	ast.Inspect(f, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.FuncDecl:
			if n.Name.Pos() == pos {
				first(n.Doc)
			}
		case *ast.GenDecl:
			outer = n.Doc
		case *ast.TypeSpec:
			if n.Name.Pos() == pos {
				decl = n
				first(n.Doc, outer, n.Comment)
			}
		case *ast.ValueSpec:
			if names(n.Names) {
				first(n.Doc, n.Comment, outer)
			}
		case *ast.Field:
			if names(n.Names) {
				first(n.Doc, n.Comment)
			}
		}
		return true
	})
	return strings.TrimSpace(group.Text()), decl
}

// ---- plan du fichier ----
func (s *session) symbols() answer {
	f := s.file(s.req.File)
	if f == nil {
		return answer{}
	}
	const (
		classKind, methodKind, fieldKind, interfaceKind, functionKind, variableKind, constantKind, structKind = 5, 6, 8, 11, 12, 13, 14, 23
	)
	print := func(e ast.Expr) string {
		if e == nil {
			return ""
		}
		var b bytes.Buffer
		printer.Fprint(&b, s.fset, e)
		line, _, more := strings.Cut(b.String(), "\n")
		if more {
			line += "…"
		}
		return line
	}
	make := func(id *ast.Ident, n ast.Node, kind int, detail string) symbol {
		return symbol{Name: id.Name, Kind: kind, Detail: detail, Range: s.span(n.Pos(), int(n.End()-n.Pos())), SelectionRange: s.span(id.Pos(), len(id.Name))}
	}
	var out []symbol
	for _, d := range f.Decls {
		switch d := d.(type) {
		case *ast.FuncDecl:
			sym := make(d.Name, d, functionKind, strings.TrimPrefix(print(d.Type), "func"))
			if d.Recv != nil && len(d.Recv.List) > 0 {
				sym.Kind, sym.Name = methodKind, fmt.Sprintf("(%s).%s", print(d.Recv.List[0].Type), d.Name.Name)
			}
			out = append(out, sym)
		case *ast.GenDecl:
			for _, spec := range d.Specs {
				switch spec := spec.(type) {
				case *ast.TypeSpec:
					sym := make(spec.Name, spec, classKind, "")
					var fields *ast.FieldList
					kind := fieldKind
					switch t := spec.Type.(type) {
					case *ast.StructType:
						sym.Kind, fields = structKind, t.Fields
					case *ast.InterfaceType:
						sym.Kind, fields, kind = interfaceKind, t.Methods, methodKind
					default:
						sym.Detail = print(spec.Type)
					}
					if fields != nil {
						for _, field := range fields.List {
							for _, id := range field.Names {
								sym.Children = append(sym.Children, make(id, field, kind, print(field.Type)))
							}
						}
					}
					out = append(out, sym)
				case *ast.ValueSpec:
					kind := variableKind
					if d.Tok == token.CONST {
						kind = constantKind
					}
					for _, id := range spec.Names {
						out = append(out, make(id, spec, kind, print(spec.Type)))
					}
				}
			}
		}
	}
	return answer{Symbols: out}
}

func navigate(req request) answer {
	s := newSession(req)
	if req.Action == "symbols" {
		return s.symbols()
	}
	s.check()
	switch req.Action {
	case "definition":
		return s.definition()
	case "hover":
		if len(s.units) == 0 {
			return answer{}
		}
		return s.hover()
	case "references":
		o, k, id, _ := s.at(req.File, req.Offset)
		if id == nil {
			return answer{}
		}
		found, _ := s.references(o, k, id.Name)
		return answer{Locations: s.list(found)}
	case "rename":
		return s.rename()
	}
	return answer{Error: "Action inconnue : " + req.Action}
}
