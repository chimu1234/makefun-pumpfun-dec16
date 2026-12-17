// Entrypoint: wire the whale-flow strategy to the vendored make.fun SDK shim.
import { runBot } from './vendor/makefun-bot.ts';
import { WhaleFlowStrategy } from './strategy.ts';

const strategy = new WhaleFlowStrategy();

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
