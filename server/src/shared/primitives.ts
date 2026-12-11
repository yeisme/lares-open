/** 控制面共享的无依赖原语：拆出的服务（teams/、bots/）与 core.ts 共用，避免运行时循环依赖。 */
export const id = (p: string) => p + '_' + crypto.randomUUID().replaceAll('-', '');
export const now = () => new Date().toISOString();

export function computeDigest(input: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(input);
  return 'sha256:' + hasher.digest('hex').slice(0, 16);
}
