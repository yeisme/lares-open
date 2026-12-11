import type { PluginHost, PluginItem } from './index.js';
export interface WorkerRunnerOptions { timeoutMs?: number; workerFactory?: (url: string | URL) => Worker; }
export interface PluginContext { id: string; logger: { info: (...args: unknown[]) => void; error: (...args: unknown[]) => void }; storage: { local: StorageLike; workspace: StorageLike; secrets: { get: (ref: string) => string } }; tools: { register: (name: string, handler: unknown) => void }; commands: { register: (name: string, handler: unknown) => void }; events: { on: (name: string, handler: unknown) => void }; ui: { showNotification: (message: string) => void }; httpProxy: unknown }
interface StorageLike { get: (key: string) => unknown; set: (key: string, value: unknown) => void }
const bootstrap = `const makeContext=(base)=>({...base,logger:{info:()=>{},error:()=>{}},storage:{local:{get:()=>undefined,set:()=>{}},workspace:{get:()=>undefined,set:()=>{}},secrets:{get:()=>{throw Error('secret_ref_only')}}},tools:{register:()=>{}},commands:{register:()=>{}},events:{on:()=>{}},ui:{showNotification:()=>{}},httpProxy:undefined}); self.onmessage = async (event) => { const m=event.data; try { if(m.type==='run'){ const fn=eval('('+m.code+')'); const result=await fn(makeContext(m.context)); self.postMessage({id:m.id,result}); } } catch(e){ self.postMessage({id:m.id,error:String(e&&e.message||e)}); } };`;
const storage = (): StorageLike => { const map = new Map<string, unknown>(); return { get: (key) => map.get(key), set: (key, value) => map.set(key, value) }; };
export class WorkerRunner {
  private workers = new Map<string, Worker>(); private next = 0;
  constructor(private readonly host: PluginHost, private readonly options: WorkerRunnerOptions = {}) {}
  async run(plugin: PluginItem, code: string, context: Partial<PluginContext> = {}, timeoutMs = this.options.timeoutMs ?? 5000): Promise<unknown> {
    if (plugin.tier !== 'worker_sandbox') throw new Error('plugin_not_worker');
    const url = URL.createObjectURL(new Blob([bootstrap], { type: 'application/javascript' }));
    const worker = (this.options.workerFactory ?? ((u) => new Worker(u))).call(undefined, url); this.workers.set(plugin.id, worker);
    const id = ++this.next;
    return await new Promise((resolve, reject) => {
      let settled = false; let timer: ReturnType<typeof setTimeout>;
      const finish = (fn: (v?: any) => void, value?: any) => { if (settled) return; settled = true; clearTimeout(timer); worker.onmessage = null; worker.onerror = null; worker.terminate(); this.workers.delete(plugin.id); URL.revokeObjectURL(url); fn(value); };
      timer = setTimeout(() => { this.host.faultPlugin(plugin.owner, plugin.id, 'worker timeout'); finish(reject, new Error('plugin_worker_timeout')); }, timeoutMs);
      worker.onmessage = (event) => { if (event.data?.id !== id) return; if (event.data.error) { this.host.faultPlugin(plugin.owner, plugin.id, event.data.error); finish(reject, new Error(event.data.error)); } else finish(resolve, event.data.result); };
      worker.onerror = (event) => { this.host.faultPlugin(plugin.owner, plugin.id, event.message || 'worker error'); finish(reject, new Error(event.message || 'worker error')); };
      worker.postMessage({ type: 'run', id, code, context: { id: plugin.id, ...Object.fromEntries(Object.entries(context).filter(([key, value]) => key === 'id' || ['string', 'number', 'boolean'].includes(typeof value))) } });
    });
  }
  terminate(pluginId: string) { this.workers.get(pluginId)?.terminate(); this.workers.delete(pluginId); }
}
export default WorkerRunner;
