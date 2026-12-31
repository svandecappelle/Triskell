/** JSON-RPC 2.0 indépendant du transport. */
import { tr } from './i18n';

type Handler = (params: any) => unknown;

export class RpcClient {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Handler>();
  private closed = false;

  constructor(private readonly send: (msg: unknown) => void) {}

  request<T = any>(method: string, params?: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error(tr`Serveur arrêté`));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** Requête annulable : `onCancel` reçoit la fonction d'annulation. */
  cancellable<T = any>(method: string, params: unknown, onCancel: (cancel: () => void) => void): Promise<T> {
    const promise = this.request<T>(method, params);
    const id = this.seq;
    onCancel(() => {
      if (this.pending.has(id)) this.notify('$/cancelRequest', { id });
    });
    return promise;
  }

  notify(method: string, params?: unknown): void {
    if (!this.closed) this.send({ jsonrpc: '2.0', method, params });
  }

  on(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  async receive(msg: any): Promise<void> {
    if (msg.method === undefined) {
      const waiting = this.pending.get(msg.id);
      if (!waiting) return;
      this.pending.delete(msg.id);
      if (msg.error) waiting.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
      else waiting.resolve(msg.result);
      return;
    }
    const handler = this.handlers.get(msg.method);
    if (msg.id === undefined) {
      handler?.(msg.params);
      return;
    }
    if (!handler) {
      this.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: tr`Méthode inconnue : ${msg.method}` } });
      return;
    }
    try {
      this.send({ jsonrpc: '2.0', id: msg.id, result: (await handler(msg.params)) ?? null });
    } catch (e) {
      this.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }

  close(): void {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error(tr`Serveur arrêté`));
    this.pending.clear();
  }
}
