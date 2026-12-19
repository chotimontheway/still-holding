// Follow a call: saved on this device at once, and a notice from the browser if the visitor wants one.
import { esc } from '../../shared/format.js';
import { openSheet } from './sheet.js';
import { ApiError, api } from './ui/api.js';
import { keyOf } from './ui/dom.js';
import { TICK } from './ui/parts.js';

const KEY = keyOf('following');

/** Numbers of the calls this device follows, newest first. */
export function following() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; }
}
const save = (ids) => localStorage.setItem(KEY, JSON.stringify(ids));

const canNotify = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches;

/** This device's push subscription, or undefined. */
async function subscription() {
  if (!canNotify() || Notification.permission !== 'granted') return undefined;
  const worker = await navigator.serviceWorker.getRegistration('/');
  return await worker?.pushManager.getSubscription() ?? undefined;
}

/** Asks the browser and gives the subscription to our server. Only ever called from a tap. */
async function turnOn(id) {
  if (await Notification.requestPermission() !== 'granted') return false;
  await navigator.serviceWorker.register('/sw.js');
  const worker = await navigator.serviceWorker.ready;
  const push = await worker.pushManager.getSubscription()
    ?? await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: (await api.pushKey()).key });
  await api.subscribe(push.toJSON(), id);
  return true;
}

const CLOSE = '<button type="button" class="btn line" data-close>Close</button>';
const STOP = '<button type="button" class="btn line" data-stop>Stop following</button>';
const DONE = '<button type="button" class="btn" data-close>Done</button>';

function askSheet(who, isNew) {
  return {
    title: 'You follow this call',
    html: `<p>It is saved on this device and listed on our home page.</p>
<p>Get a notice if ${esc(who)} announces an exit, breaks the call or keeps it. Nothing else.</p>
<div class="actions"><button type="button" class="btn" data-notify>Turn on notices</button>${isNew ? '<button type="button" class="btn line" data-close>Not now</button>' : STOP}</div>`,
  };
}

/** Our server or the browser did not answer. The errors of our server are sentences, the others are not. */
const failedSheet = (error) => ({
  title: 'Notices are not on',
  html: `<p>${error instanceof ApiError ? esc(error.message) : 'The browser did not answer. Try again in a minute.'} The call is still saved on this device.</p>
<div class="actions"><button type="button" class="btn" data-notify>Try again</button>${CLOSE}</div>`,
});

/** What to say when there is nothing to ask, by what this browser can do. */
function stateSheet(isOn) {
  const say = (text) => ({ title: 'You follow this call', html: `<p>${text}</p><div class="actions">${DONE}${STOP}</div>` });
  if (isOn) return say('Notices are on. You get one if the caller announces an exit, breaks the call or keeps it. Nothing else.');
  if (!canNotify() && isApple() && !isInstalled()) {
    return say('The call is saved on this device. On iPhone, notices work after you add this site to your Home Screen. Tap Share, then Add to Home Screen, then open it from there and tap Follow.');
  }
  if (!canNotify()) return say('The call is saved on this device. This browser cannot show notices.');
  return say('Your browser is blocking notices from this site. The call is still saved on this device. Turn notices on in the browser settings.');
}

/**
 * Makes the Follow buttons of a call page work.
 * @param {() => object} call the call on the page
 * @returns {{paint: () => void}} paint: run it after the buttons were drawn again
 */
export function startFollow(call) {
  const paint = () => {
    const on = following().includes(call()?.id);
    for (const button of document.querySelectorAll('[data-follow]')) {
      button.innerHTML = on ? `${TICK}Following` : 'Follow this call';
      button.classList.toggle('line', on); // done, so it is no longer the main thing to do
      button.setAttribute('aria-haspopup', 'dialog');
    }
  };

  async function open() {
    const { id, x, caller } = call();
    const isNew = !following().includes(id);
    if (isNew) save([id, ...following()]);
    paint();
    const push = await subscription();
    if (push) { // allowed before: no need to ask again
      try {
        await api.subscribe(push.toJSON(), id);
      } catch (error) {
        openSheet(failedSheet(error));
        return;
      }
    }
    const ask = !push && canNotify() && Notification.permission !== 'denied';
    openSheet(ask ? askSheet(x ? `@${x.handle}` : caller, isNew) : stateSheet(Boolean(push)));
  }

  async function notify(button) {
    button.disabled = true;
    button.textContent = 'Turning on';
    try {
      openSheet(stateSheet(await turnOn(call().id)));
    } catch (error) {
      openSheet(failedSheet(error));
    }
  }

  async function stop(sheet) {
    const { id } = call();
    save(following().filter((other) => other !== id));
    paint();
    sheet.close();
    const push = await subscription();
    if (push) await api.unsubscribe(push.toJSON(), id).catch(() => {});
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-follow]')) open();
    const button = event.target.closest('[data-notify]');
    if (button) notify(button);
    if (event.target.closest('[data-stop]')) stop(event.target.closest('dialog'));
  });
  paint();
  return { paint };
}
