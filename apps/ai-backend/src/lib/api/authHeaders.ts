/** Header Authorization chỉ gắn khi có token: auth tắt hoặc khách chưa đăng nhập thì bỏ hẳn. */
export function authHeaders(authorization: string | undefined): Record<string, string> {
  if (authorization === undefined || authorization === "") {
    return {};
  }
  return { authorization };
}
