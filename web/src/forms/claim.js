// Proves that an X account belongs to the caller: the post shows the code of the call, the wallet signs the link to it.
import { claimLine, parsePostUrl, typedData } from '../../../shared/claim.js';
import { esc, percent, utc, utcDay } from '../../../shared/format.js';
import { LEVEL_BPS, linkUntil } from '../../../shared/status.js';
import { api } from '../ui/api.js';
import { copyButton, notice } from '../ui/parts.js';
import { Problem, explain } from '../errors.js';
import { sign, wallet } from '../wallet.js';

/** The link carries the status, so that X makes a new preview picture after a change. */
const postText = ({ id, caller, symbol, level, deadline }) =>
  `I locked my $${symbol} until ${utcDay(deadline)}: at least ${percent(LEVEL_BPS[level], 10_000)} of supply. The exact amount is hidden. If I leave early, you get a warning first.\n\n${location.origin}/c/${id}?s=holding\n\n${claimLine(id, caller)}`;

/** A late link would let a caller name only the calls that went well, so it is shown but does not count. */
function timeLeft(call) {
  const until = linkUntil(call);
  return Date.now() / 1000 <= until
    ? `Do this before <b>${utc(until)}</b>, so that the call counts on your profile.`
    : 'It is too late to make this call count on your profile, unless your wallet is already linked to this account. You can still show your name on it.';
}

/**
 * @param {HTMLElement} el
 * @param {{id: number, caller: string, symbol: string, level: number, lockedAt: number, deadline: number, exitAt: number, notice: number}} call
 * @param {{first?: boolean, onDone: (call: object) => void}} options
 *   first: for the earlier post about the token, which needs no code. onDone gets the changed call of our server.
 */
export function mountClaim(el, call, { first = false, onDone }) {
  const text = postText(call), field = first ? 'Link to your first post' : 'Link to your post';
  el.innerHTML = `${first ? '' : `<p class="read">${timeLeft(call)}</p><label class="ask"><b>Post this on X</b><span class="box"><textarea readonly rows="7">${esc(text)}</textarea></span>
<span class="note">You can change the words, but keep the link and the whole last line. It says that this is your call.</span></label>
<div class="actions"><a class="btn" href="https://x.com/intent/post?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Post on X</a>${copyButton(text, 'the post')}</div>`}
<form novalidate><label class="ask"><b>${field}</b><span class="box"><input name="url" type="url" inputmode="url" autocomplete="off" placeholder="https://x.com/you/status/123"></span></label>
<p data-part="hint" class="note">Your wallet then signs this link. It costs nothing.</p>
<div class="actions"><button class="btn${first ? ' line' : ''}">${first ? 'Add my first post' : 'Confirm my X account'}</button></div></form>`;

  const form = el.querySelector('form'), input = form.elements.url, hint = form.querySelector('[data-part="hint"]'), button = form.querySelector('button');
  const say = (message, bad = false) => { hint.className = bad ? 'error' : 'note'; hint.textContent = message; input.setAttribute('aria-invalid', bad); };

  input.addEventListener('input', () => say('Your wallet then signs this link. It costs nothing.'));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const post = parsePostUrl(input.value);
    if (!post) { say('Paste the full link to the post. It looks like https://x.com/you/status/123', true); input.focus(); return; }
    button.disabled = true;
    try {
      if (wallet?.address.toLowerCase() !== call.caller.toLowerCase()) throw new Problem(`Connect the wallet that made this call first: ${call.caller}`);
      say('Waiting for your wallet. Open it and sign.');
      const signature = await sign(typedData(call.id, post.url));
      say('Reading your post on X.');
      const { call: changed } = await (first ? api.firstPost : api.claim)(call.id, { postUrl: post.url, signature });
      el.innerHTML = notice({ kind: 'done', ...confirmed(changed, first) });
      onDone(changed);
    } catch (error) {
      const { title, text: reason } = explain(error);
      say(`${title} ${reason}`.trim(), true);
    } finally {
      button.disabled = false;
    }
  });
}

function confirmed({ x }, first) {
  if (first) return { title: 'First post added.', text: 'The call page now shows when you first talked about this token, and when you locked.' };
  if (x.late) return { title: `This call is linked to @${x.handle}.`, text: 'It was linked late, so it is shown on your profile but not counted.' };
  return { title: `This call is linked to @${x.handle}.`, text: 'It counts on your profile from now on.' };
}
