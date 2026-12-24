// Complétion Go sans gopls, avec la seule bibliothèque standard.
// Lit une requête JSON sur l'entrée standard, écrit les propositions sur la sortie.
package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

type pkgInfo struct {
	Export    string            // données compilées ; vide si le paquet ne compile pas
	Files     []string          // sources, utilisées à défaut
	ImportMap map[string]string // vendor, variantes de test
}

type request struct {
	File     string
	Offset   int // en octets
	Path     string
	Files    []string
	Imports  map[string]string
	Packages map[string]pkgInfo
	Overlay  map[string]string
}

type item struct {
	Label  string `json:"label"`
	Kind   int    `json:"kind"` // valeurs de CompletionItemKind (LSP)
	Detail string `json:"detail,omitempty"`
	Insert string `json:"insertText,omitempty"`
	Format int    `json:"insertTextFormat,omitempty"`
	Sort   string `json:"sortText"`
}

const (
	kindMethod    = 2
	kindFunction  = 3
	kindField     = 5
	kindVariable  = 6
	kindClass     = 7
	kindInterface = 8
	kindModule    = 9
	kindKeyword   = 14
	kindConstant  = 21
	kindStruct    = 22
)

const marker = "triskellCurseur"

type session struct {
	req    request
	fset   *token.FileSet
	export types.Importer
	loaded map[string]*types.Package
}

func (s *session) read(file string) (any, error) {
	if text, ok := s.req.Overlay[file]; ok {
		return text, nil
	}
	return os.ReadFile(file)
}

func (s *session) parse(files []string) []*ast.File {
	var out []*ast.File
	for _, name := range files {
		src, err := s.read(name)
		if err != nil {
			continue
		}
		if f, _ := parser.ParseFile(s.fset, name, src, parser.SkipObjectResolution); f != nil {
			out = append(out, f)
		}
	}
	return out
}

type importerFunc func(string) (*types.Package, error)

func (f importerFunc) Import(path string) (*types.Package, error) { return f(path) }

func (s *session) importer(names map[string]string) types.Importer {
	return importerFunc(func(path string) (*types.Package, error) {
		if real, ok := names[path]; ok {
			path = real
		}
		return s.load(path)
	})
}

func (s *session) load(path string) (*types.Package, error) {
	if path == "unsafe" {
		return types.Unsafe, nil
	}
	if p, ok := s.loaded[path]; ok {
		if p == nil {
			return nil, fmt.Errorf("cycle : %s", path)
		}
		return p, nil
	}
	info, ok := s.req.Packages[path]
	if !ok {
		return nil, fmt.Errorf("paquet inconnu : %s", path)
	}
	if info.Export != "" {
		return s.export.Import(path)
	}
	// Paquet en cours d'écriture : ses sources suffisent à connaître ses déclarations.
	s.loaded[path] = nil
	conf := types.Config{Importer: s.importer(info.ImportMap), Error: func(error) {}, IgnoreFuncBodies: true, FakeImportC: true}
	p, _ := conf.Check(path, s.fset, s.parse(info.Files), nil)
	s.loaded[path] = p
	return p, nil
}

func isWord(r rune) bool { return r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r) }

func complete(req request) []item {
	text := req.Overlay[req.File]
	if req.Offset < 0 || req.Offset > len(text) {
		return nil
	}
	start := req.Offset
	for start > 0 {
		r, n := utf8.DecodeLastRuneInString(text[:start])
		if !isWord(r) {
			break
		}
		start -= n
	}
	end := req.Offset
	for end < len(text) {
		r, n := utf8.DecodeRuneInString(text[end:])
		if !isWord(r) {
			break
		}
		end += n
	}
	if start < req.Offset && unicode.IsDigit(rune(text[start])) {
		return nil
	}
	next := strings.TrimLeft(text[end:], " \t")
	s := &session{req: req, fset: token.NewFileSet(), loaded: map[string]*types.Package{}}
	s.export = importer.ForCompiler(s.fset, "gc", func(path string) (io.ReadCloser, error) {
		return os.Open(req.Packages[path].Export)
	})
	// Un nom connu à la place du mot en cours rend « p. » analysable. Un en-tête inachevé
	// (« if p. », « for range p. ») ne l'est qu'une fois son bloc ajouté.
	for _, tail := range []string{"", " {}", ")", " {})"} {
		if tail != "" && next != "" && next[0] != '\n' && next[0] != '\r' {
			break
		}
		s.req.Overlay[req.File] = text[:start] + marker + tail + text[end:]
		items, found := s.at(next)
		if len(items) > 0 {
			return items
		}
		if found {
			break
		}
	}
	return nil
}

// at cherche le repère dans le paquet et rend les propositions ; found dit si le repère a un sens là où il est.
func (s *session) at(next string) (items []item, found bool) {
	files := s.parse(s.req.Files)
	info := &types.Info{
		Types: map[ast.Expr]types.TypeAndValue{}, Defs: map[*ast.Ident]types.Object{}, Uses: map[*ast.Ident]types.Object{},
		Scopes: map[ast.Node]*types.Scope{}, Selections: map[*ast.SelectorExpr]*types.Selection{},
	}
	conf := types.Config{Importer: s.importer(s.req.Imports), Error: func(error) {}, FakeImportC: true}
	pkg, _ := conf.Check(s.req.Path, s.fset, files, info)

	var file *ast.File
	for _, f := range files {
		if s.fset.File(f.FileStart).Name() == s.req.File {
			file = f
		}
	}
	if file == nil || pkg == nil {
		return nil, false
	}
	var path []ast.Node // du fichier jusqu'au repère
	var stack []ast.Node
	ast.Inspect(file, func(n ast.Node) bool {
		if n == nil {
			stack = stack[:len(stack)-1]
			return true
		}
		stack = append(stack, n)
		if id, ok := n.(*ast.Ident); ok && id.Name == marker {
			path = append([]ast.Node(nil), stack...)
		}
		return true
	})
	if len(path) < 2 {
		return nil, false
	}
	id := path[len(path)-1].(*ast.Ident)
	b := &builder{pkg: pkg, next: next, seen: map[string]bool{}}
	if sel, ok := path[len(path)-2].(*ast.SelectorExpr); ok && sel.Sel == id {
		if x, ok := sel.X.(*ast.Ident); ok {
			if name, ok := info.Uses[x].(*types.PkgName); ok {
				b.scope(name.Imported().Scope(), true, token.NoPos, 0)
				return b.items, true
			}
		}
		tv := info.Types[sel.X]
		if tv.Type == nil {
			return nil, false
		}
		b.members(tv.Type, tv.IsType())
		return b.items, true
	}
	if obj, defined := info.Defs[id]; defined && obj != nil {
		return nil, true // nom que l'on est en train de choisir
	}
	for _, n := range path {
		if _, ok := n.(*ast.ImportSpec); ok || file.Name == id {
			return nil, true
		}
	}
	if fields, only := b.literal(path, info); fields && only {
		return b.items, true
	}
	b.scopes(file, info, path, id.Pos())
	return b.items, true
}

type builder struct {
	pkg   *types.Package
	next  string
	seen  map[string]bool
	items []item
}

func (b *builder) qualifier(p *types.Package) string {
	if p == b.pkg {
		return ""
	}
	return p.Name()
}

func (b *builder) add(it item, rank int) {
	if b.seen[it.Label] || it.Label == "_" || it.Label == marker {
		return
	}
	b.seen[it.Label] = true
	it.Sort = fmt.Sprintf("%02d%s", rank, it.Label)
	b.items = append(b.items, it)
}

func (b *builder) object(o types.Object, rank int) {
	it := item{Label: o.Name()}
	if t := o.Type(); t != nil {
		it.Detail = types.TypeString(t, b.qualifier)
	}
	switch o := o.(type) {
	case *types.Func:
		it.Kind = kindFunction
		b.call(&it, o.Type())
		if o.Type().(*types.Signature).Recv() != nil {
			it.Kind = kindMethod
		}
	case *types.Builtin:
		it.Kind, it.Detail = kindFunction, "fonction prédéfinie"
	case *types.Var:
		it.Kind = kindVariable
		if o.IsField() {
			it.Kind = kindField
		}
	case *types.Const, *types.Nil:
		it.Kind = kindConstant
	case *types.PkgName:
		it.Kind, it.Detail = kindModule, o.Imported().Path()
	case *types.TypeName:
		it.Kind = kindClass
		switch o.Type().Underlying().(type) {
		case *types.Struct:
			it.Kind, it.Detail = kindStruct, "struct"
		case *types.Interface:
			it.Kind, it.Detail = kindInterface, "interface"
		default:
			it.Detail = types.TypeString(o.Type().Underlying(), b.qualifier)
		}
	}
	b.add(it, rank)
}

// call ajoute les parenthèses, sauf si elles sont déjà écrites.
func (b *builder) call(it *item, t types.Type) {
	if strings.HasPrefix(b.next, "(") {
		return
	}
	if t.(*types.Signature).Params().Len() == 0 {
		it.Insert = it.Label + "()"
	} else {
		it.Insert, it.Format = it.Label+"($0)", 2
	}
}

func (b *builder) visible(o types.Object) bool { return o.Exported() || o.Pkg() == b.pkg }

func deref(t types.Type) types.Type {
	if p, ok := types.Unalias(t).Underlying().(*types.Pointer); ok {
		return p.Elem()
	}
	return t
}

// members propose champs et méthodes, y compris ceux des structures incorporées.
func (b *builder) members(t types.Type, isType bool) {
	base := deref(t)
	if !isType {
		level := []types.Type{base}
		visited := map[types.Type]bool{}
		for depth := 0; len(level) > 0; depth++ {
			var deeper []types.Type
			for _, t := range level {
				st, ok := t.Underlying().(*types.Struct)
				if !ok || visited[t] {
					continue
				}
				visited[t] = true
				for i := 0; i < st.NumFields(); i++ {
					f := st.Field(i)
					if b.visible(f) {
						b.object(f, min(depth, 9))
					}
					if f.Embedded() {
						deeper = append(deeper, types.Unalias(deref(f.Type())))
					}
				}
			}
			level = deeper
		}
	}
	recv := t
	if _, pointer := types.Unalias(t).Underlying().(*types.Pointer); !pointer && !isType && !types.IsInterface(t) {
		recv = types.NewPointer(t)
	}
	set := types.NewMethodSet(recv)
	for i := 0; i < set.Len(); i++ {
		if m := set.At(i).Obj(); b.visible(m) {
			b.object(m, 10)
		}
	}
}

func (b *builder) scope(s *types.Scope, exported bool, before token.Pos, rank int) {
	for _, name := range s.Names() {
		o := s.Lookup(name)
		if exported && !o.Exported() || before.IsValid() && o.Pos() >= before {
			continue
		}
		b.object(o, rank)
	}
}

// literal propose les champs dans « T{…} ». only : des champs sont déjà nommés, rien d'autre n'est permis.
func (b *builder) literal(path []ast.Node, info *types.Info) (fields, only bool) {
	id := path[len(path)-1]
	parent := path[len(path)-2]
	if kv, ok := parent.(*ast.KeyValueExpr); ok && kv.Key == id && len(path) > 2 {
		parent = path[len(path)-3]
	}
	lit, ok := parent.(*ast.CompositeLit)
	if !ok || lit.Type == id {
		return false, false
	}
	t := info.Types[lit].Type
	if t == nil {
		return false, false
	}
	st, ok := deref(t).Underlying().(*types.Struct)
	if !ok {
		return false, false
	}
	used := map[string]bool{}
	for _, e := range lit.Elts {
		if kv, ok := e.(*ast.KeyValueExpr); ok {
			if k, ok := kv.Key.(*ast.Ident); ok && k != id {
				used[k.Name] = true
				only = true
			}
		}
	}
	for i := 0; i < st.NumFields(); i++ {
		f := st.Field(i)
		if used[f.Name()] || !b.visible(f) {
			continue
		}
		it := item{Label: f.Name(), Kind: kindField, Detail: types.TypeString(f.Type(), b.qualifier)}
		if !strings.HasPrefix(b.next, ":") {
			it.Insert = f.Name() + ": "
		}
		b.add(it, 0)
	}
	return true, only
}

// scopes propose les noms visibles, du bloc le plus proche à l'univers, puis les mots-clés.
func (b *builder) scopes(file *ast.File, info *types.Info, path []ast.Node, pos token.Pos) {
	rank := 11
	for i := len(path) - 1; i >= 0; i-- {
		n := path[i]
		if f, ok := n.(*ast.FuncDecl); ok {
			n = f.Type
		} else if f, ok := n.(*ast.FuncLit); ok {
			n = f.Type
		}
		s := info.Scopes[n]
		if s == nil {
			continue
		}
		if n == file {
			b.scope(b.pkg.Scope(), false, token.NoPos, 40)
			b.scope(s, false, token.NoPos, 41)
			break
		}
		b.scope(s, false, pos, min(rank, 39))
		rank++
	}
	b.scope(types.Universe, false, token.NoPos, 50)
	for k := token.BREAK; k <= token.VAR; k++ {
		b.add(item{Label: k.String(), Kind: kindKeyword}, 60)
	}
}

func main() {
	var req request
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	req.File = filepath.Clean(req.File)
	items := complete(req)
	if items == nil {
		items = []item{}
	}
	json.NewEncoder(os.Stdout).Encode(items)
}
