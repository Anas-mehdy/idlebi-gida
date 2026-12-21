export const customerOrigin = 'https://www.idelbigida.work';

export function customerLink(kind: 'access' | 'statement' | 'invoice', id: string) {
  return customerOrigin + '/' + kind + '/' + encodeURIComponent(id);
}
