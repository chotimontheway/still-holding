// The time between the lock and the open call: Zama answers one yes or no, and somebody posts it on the chain.
import { ABI, ADDR } from '../../../shared/chain.js';
import { STATUS } from '../../../shared/status.js';
import { Problem, refusalOf } from '../errors.js';
import { chain } from '../wallet.js';
import { txStep, zama } from './run.js';

const vault = { address: ADDR.vault, abi: ABI.vault };
export const readCall = (id) => chain.readContract({ ...vault, functionName: 'getCall', args: [BigInt(id)] });
export const readStatus = async (id) => STATUS[await chain.readContract({ ...vault, functionName: 'statusOf', args: [BigInt(id)] })];

/** How many calls there are. They are numbered from 1. */
export const countCalls = async () => Number(await chain.readContract({ ...vault, functionName: 'callCount' }));

const PATIENCE = 60_000; // our server normally posts the answer within seconds

/**
 * Waits until the call is open or refused. When nobody posts the answer, the visitor can do it: it is the same answer.
 * @param {string} text the line
 * @param {() => number|string} idOf
 */
export function openingStep(text, idOf) {
  let post = null;
  return {
    text, sent: true,
    async work(tell) {
      tell({ note: 'This usually takes less than a minute. You can close this tab, the call opens by itself.' });
      if (post) {
        await post.work(tell).catch((error) => { if (refusalOf(error)?.errorName !== 'WrongState') throw error; });
        return;
      }
      for (const end = Date.now() + PATIENCE; Date.now() < end;) {
        if ((await readStatus(idOf())) !== 'Checking') return;
        await new Promise((done) => setTimeout(done, 2_500));
      }
      post = postAnswer(idOf());
      throw new Problem('The answer is not on the chain yet. Wait a little, or post it yourself for a small fee: anybody can, and nobody can change it.', { title: 'This takes longer than usual.', kind: 'slow' });
    },
  };
}

/** Fetches Zama's answer and sends it to the vault. */
function postAnswer(id) {
  return txStep({
    place: `open-${id}`, kind: 'open', text: '',
    async call() {
      const { value, proof } = await (await zama()).publicAnswer((await readCall(id)).meets);
      return { ...vault, functionName: 'finalize', args: [BigInt(id), value, proof] };
    },
  });
}
