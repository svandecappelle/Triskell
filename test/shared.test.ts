import { expect, test } from 'vitest';
import { encodeMessage, MessageDecoder } from '../src/shared/framing';
import { RpcClient } from '../src/shared/rpc';
import { fuzzyScore, splitArgs } from '../src/shared/text';
import { merge } from '../src/main/settings';
import { parseStatus } from '../src/main/git';

test('décodage : messages accolés, fragmentés à chaque octet, accents', () => {
  const messages = [{ a: 'é€😀' }, { b: 'x'.repeat(5000) }, { c: 1 }];
  const bytes = Buffer.concat(messages.map(encodeMessage));
  for (const step of [1, 7, bytes.length]) {
    const got: unknown[] = [];
    const d = new MessageDecoder((m) => got.push(m));
    for (let i = 0; i < bytes.length; i += step) d.push(bytes.subarray(i, i + step));
    expect(got).toEqual(messages);
  }
});

test('RPC : réponse, erreur, annulation, requête entrante, fermeture', async () => {
  const sent: any[] = [];
  const rpc = new RpcClient((m) => sent.push(m));
  const a = rpc.request('a');
  await rpc.receive({ id: 1, result: 42 });
  expect(await a).toBe(42);
  let cancel = () => {};
  const b = rpc.cancellable('b', {}, (c) => (cancel = c));
  cancel();
  expect(sent.at(-1)).toMatchObject({ method: '$/cancelRequest', params: { id: 2 } });
  await rpc.receive({ id: 2, error: { code: -32800, message: 'annulée' } });
  await expect(b).rejects.toThrow('annulée');
  rpc.on('q', () => undefined);
  await rpc.receive({ id: 9, method: 'q' });
  expect(sent.at(-1)).toEqual({ jsonrpc: '2.0', id: 9, result: null });
  await rpc.receive({ id: 10, method: 'inconnue' });
  expect(sent.at(-1).error.code).toBe(-32601);
  const c = rpc.request('c');
  rpc.close();
  await expect(c).rejects.toThrow('Serveur arrêté');
  const count = sent.length;
  rpc.notify('d');
  expect(sent.length).toBe(count);
});

test('arguments, recherche floue et fusion des réglages', () => {
  expect(splitArgs(`a "b c" --x='d e' "q\\"r\\""`)).toEqual(['a', 'b c', '--x=d e', 'q"r"']);
  expect(fuzzyScore('mgo', 'main.go')).toBeGreaterThan(0);
  expect(fuzzyScore('zz', 'main.go')).toBe(0);
  expect(fuzzyScore('main', 'main.go')).toBeGreaterThan(fuzzyScore('main', 'src/domain.go'));
  expect(merge({ a: { b: 1, c: 2 }, l: [1] }, { a: { b: 3 }, l: [] })).toEqual({ a: { b: 3, c: 2 }, l: [] });
});

test('statut Git : espaces, renommage, conflit', () => {
  const raw = ['# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', '1 MM N... 100644 100644 100644 aaa bbb un fichier.go', '2 R. N... 100644 100644 100644 aaa bbb R100 neuf.py', 'vieux.py', 'u UU N... 1 2 3 4 a b c conflit.pl', '? nouveau.t', ''].join('\0');
  expect(parseStatus(raw)).toEqual({
    branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1,
    files: [
      { path: 'un fichier.go', status: 'M', staged: true },
      { path: 'un fichier.go', status: 'M', staged: false },
      { path: 'neuf.py', from: 'vieux.py', status: 'R', staged: true },
      { path: 'conflit.pl', status: 'U', staged: false },
      { path: 'nouveau.t', status: '?', staged: false },
    ],
  });
});
