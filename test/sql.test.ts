import { expect, test } from 'vitest';
import { rowDiff } from '../src/shared/row-diff';
import { bare, namedTables, qualifier, sqlName, sqlStatementAt, sqlStatements } from '../src/shared/sql';

test('requêtes d’un fichier : chaînes, commentaires, corps de fonction', () => {
  const text = `-- a ; b
select 1;

select ';', E'l\\'été;', "x;y" /* ; /* ; */ ; */ from t;
create function f() returns int as $corps$ begin return 1; end; $corps$ language plpgsql;
select $1, $$;$$
`;
  const all = sqlStatements(text);
  expect(all.map((s) => s.line)).toEqual([2, 4, 5, 6]);
  expect(all.map((s) => s.text)).toEqual(['select 1', `select ';', E'l\\'été;', "x;y" /* ; /* ; */ ; */ from t`, 'create function f() returns int as $corps$ begin return 1; end; $corps$ language plpgsql', 'select $1, $$;$$']);
  expect(bare(text)).toHaveLength(text.length);
  for (const odd of ["'", '"', '$a$', '/* /*', '--', "e'\\", ';;;', '']) expect(bare(odd)).toHaveLength(odd.length);
  expect(sqlStatements(' ;; -- rien\n')).toEqual([]);
});

test('requête sous le curseur', () => {
  const text = 'select 1; select 2;\n\nselect\n  3;\n\n';
  const at = (offset: number) => sqlStatementAt(text, offset)?.text;
  expect(at(0)).toBe('select 1');
  expect(at(9)).toBe('select 1');
  expect(at(12)).toBe('select 2');
  expect(at(19)).toBe('select 2');
  expect(at(20)).toBe('select\n  3');
  expect(at(text.length)).toBe('select\n  3');
  expect(sqlStatementAt('-- rien', 3)).toBeUndefined();
});

test('tables citées, autres noms et qualificatifs', () => {
  expect(namedTables('select * from clients c, compta."Lignes" as l join B on true left join only d where x in (select 1 from e) -- from f')).toEqual([
    { schema: undefined, name: 'clients', alias: 'c' }, { schema: 'compta', name: 'Lignes', alias: 'l' }, { schema: undefined, name: 'b', alias: undefined },
    { schema: undefined, name: 'd', alias: undefined }, { schema: undefined, name: 'e', alias: undefined },
  ]);
  expect(namedTables("select 'from x' from (select 1) y")).toEqual([]);
  expect(qualifier('select c.')).toBe('c');
  expect(qualifier('select "Ma T".no')).toBe('Ma T');
  expect(qualifier('select no')).toBeUndefined();
  expect(['nom', 'Nom', 'user', 'a b', 'x"y'].map(sqlName)).toEqual(['nom', '"Nom"', '"user"', '"a b"', '"x""y"']);
});

test('lignes ajoutées, changées, supprimées', () => {
  const result = (...rows: (string | null)[][]) => ({ columns: ['id', 'nom'], rows, more: false });
  const before = result(['1', 'a'], ['2', 'b'], ['3', null]);
  const now = result(['2', 'b'], ['1', 'A'], ['4', 'd']);
  const keyed = rowDiff(before, now, ['id'], false);
  expect(keyed).toEqual({ rows: [undefined, new Map([[1, 'a']]), 'added'], added: 1, changed: 1, removed: 1 });
  expect(rowDiff(before, now, [], false)).toMatchObject({ added: 2, changed: 0, removed: 2 });
  // Une page : ce qui y entre ou en sort n'a pas forcément changé.
  expect(rowDiff(before, now, ['id'], true)).toMatchObject({ rows: [undefined, new Map([[1, 'a']]), undefined], added: 0, changed: 1, removed: 0 });
  // Deux lignes égales restent deux lignes.
  expect(rowDiff(result(['1', 'a'], ['1', 'a']), result(['1', 'a'], ['1', 'a'], ['1', 'a']), [], false)).toMatchObject({ added: 1, removed: 0 });
  expect(rowDiff({ ...before, columns: ['id', 'autre'] }, now, ['id'], false)).toMatchObject({ added: 0, changed: 0, removed: 0 });
});
