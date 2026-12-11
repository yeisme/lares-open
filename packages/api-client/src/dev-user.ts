/**
 * dev_owner 认证模式下随请求带上的用户 ref。session / proxy 模式服务端忽略它，
 * 浏览器靠同源 HttpOnly cookie 认证，客户端不持有令牌。
 */
let devUserRef = 'yeisme'

export function setDevUserRef(ref: string | undefined): void {
  const v = ref?.trim()
  if (v && /^[A-Za-z0-9_.-]{1,64}$/.test(v)) devUserRef = v
}

export function getDevUserRef(): string {
  return devUserRef
}
