/** Stop generation when the model explicitly finishes a delivered reply (finish_turn true), unless it was a progress
 * note. The model often leaves purpose out: requiring purpose chat meant finish_turn did nothing and she sent three or
 * four versions of one reply (Nov 8). No text inference, automatic send or limit on additive bubbles.
 */
export function chatCompletion() {
  let finished = false;
  return {
    delivered(purpose?: string, finishTurn?: boolean) {
      if (purpose !== 'progress' && finishTurn === true) finished = true;
    },
    canStop(pendingWork: boolean) { return finished && !pendingWork; },
  };
}
