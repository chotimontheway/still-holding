// The caller's own part of a call page. It loads the wallet code only when the page asks for it.
import styles from './forms/forms.css?url';

let mounted = false; // the panel keeps itself up to date, so one is enough

/**
 * @param {HTMLElement} el
 * @param {{id: number, caller: string, viewer: string|null, token: {symbol: string, confidential: string}, x: object|null, firstPost: object|null}} call
 *   a call of our server. Terms and status are read from the chain again.
 * @param {{asked?: boolean, onChange?: () => void}} options asked: the visitor opened it, so a wallet without a part in
 *   this call gets an answer too. onChange: called after something that changes the public page.
 */
export async function mountYourCall(el, call, { asked = false, onChange = () => {} } = {}) {
  if (mounted) return;
  mounted = true;
  const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: styles });
  document.head.append(link);
  const { mountPanel } = await import('./forms/panel.js');
  mounted = await mountPanel(el, call, { asked, onChange });
  if (!mounted) link.remove();
}
