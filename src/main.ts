import {
  AMMORA_FEE_POLICY_VERSION, AmmoraV4LaunchCurveClient, ammoraLaunchFactoryV4Abi, ammoraLaunchPoolV4Abi,
  buildCreateAmmoraV4Launch, getAmmoraV4ConfigAtBlock, giwaSepoliaAutoRoute, giwaSepoliaAutoRouteDeployment as dep,
  parseAmmoraV4LaunchCreatedReceipt, resolveAmmoraFinalizedHead, verifyAmmoraV4CoreAtBlock,
} from "@ammora-protocol/sdk";
import {
  createPublicClient, createWalletClient, custom, defineChain, encodeFunctionData, erc20Abi, formatEther,
  formatUnits, http, getAddress, parseAbi, parseUnits, zeroAddress, type Address, type Hex, type TransactionReceipt,
} from "viem";

const PREFERRED_BPS = 150;
const WETH: Address = "0x4200000000000000000000000000000000000006";
const chain = defineChain({ id: dep.chain.id, name: dep.chain.name, nativeCurrency: dep.chain.nativeCurrency, rpcUrls: { default: { http: [dep.chain.rpcUrls[0]!] } } });
if (chain.id !== 91342) throw new Error("Unexpected SDK catalog chain");
const client = createPublicClient({ chain, transport: http() });
const c = dep.contracts.launch;
const core = { configRegistry: c.configRegistry, launchFactory: c.factory, graduationAdapter: c.graduationAdapter, feePolicy: c.feePolicy };
const eth = () => (window as any).ethereum;
const el = (id: string) => document.getElementById(id) as HTMLInputElement;
const out = (v: unknown) => { el("out").textContent = typeof v === "string" ? v : JSON.stringify(v, (_, x) => typeof x === "bigint" ? x.toString() : x, 2); };

type Plan = { account: Address; to: Address; data: Hex; value: bigint; made: number; done?: (r: TransactionReceipt) => string };
let account: Address | undefined;
let pending: Plan | undefined;
let version = 0; // bumps on any edit so an in-flight preview cannot become signable
const clear = () => { version++; pending = undefined; el("confirm").disabled = true; };

const snapshot = async () => {
  const block = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  await verifyAmmoraV4CoreAtBlock(client, core, block);
  return block;
};
const me = () => { if (!account) throw new Error("Connect your wallet first."); return account; };

async function propose(v: number, summary: Record<string, unknown>, tx: { to: Address; data: Hex; value?: bigint }, done?: Plan["done"]) {
  const from = me(), value = tx.value ?? 0n;
  await client.call({ account: from, to: tx.to, data: tx.data, value });
  const [gas, price] = await Promise.all([client.estimateGas({ account: from, to: tx.to, data: tx.data, value }), client.getGasPrice()]);
  if (v !== version) return;
  pending = { account: from, to: tx.to, data: tx.data, value, made: Date.now(), done };
  out({ ...summary, to: tx.to, valueETH: formatEther(value), gas, estimatedExecutionFeeETH: formatEther(gas * price), note: "L1 data fee is extra. Preview expires in 60 seconds." });
  el("confirm").disabled = false;
}

async function curveAt() {
  const curve = getAddress(el("curve").value.trim()), block = await snapshot();
  const sdk = new AmmoraV4LaunchCurveClient(client, curve, core);
  const state = await sdk.getStateAtBlock(block);
  const token = await client.readContract({ address: c.factory, abi: ammoraLaunchFactoryV4Abi, functionName: "tokenForCurve", args: [curve], blockNumber: block });
  if (token === zeroAddress || token.toLowerCase() !== state.baseToken.toLowerCase() || state.feePolicy.toLowerCase() !== c.feePolicy.toLowerCase() || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION)
    throw new Error("This curve is not from the reviewed Ammora factory.");
  return { curve, block, sdk, state };
}

async function trade(v: number, sell: boolean) {
  const from = me(), { curve, block, sdk, state } = await curveAt();
  if (state.status !== 1) throw new Error("Curve is not active. Check graduation.");
  const tokenIn = sell ? state.baseToken : state.quoteToken, tokenOut = sell ? state.quoteToken : state.baseToken;
  const read = (address: Address) => Promise.all([
    client.readContract({ address, abi: erc20Abi, functionName: "symbol" }),
    client.readContract({ address, abi: erc20Abi, functionName: "decimals" })]);
  const [[inSym, inDec], [outSym, outDec]] = await Promise.all([read(tokenIn), read(tokenOut)]);
  const amount = parseUnits(el("amount").value.trim(), inDec), slip = Math.round(Number(el("slip").value) * 100);
  if (amount <= 0n || !(slip >= 0 && slip <= 1000)) throw new Error("Enter a positive amount and slippage from 0 to 10%.");
  const { quote, fill, wouldLeaveTerminalDust } = await sdk.inspectExactInputAtBlock(amount, sell, block);
  if (fill.kind === "terminal-dust" || wouldLeaveTerminalDust) throw new Error("This amount hits the terminal-dust case. Do not send; try a smaller amount or the exact final buy.");
  if (fill.kind !== "full" && !(fill.kind === "graduation-boundary" && !sell)) throw new Error(`Unsupported fill: ${fill.kind}`);
  const [balance, allowance] = await Promise.all([
    client.readContract({ address: tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [from] }),
    client.readContract({ address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [from, curve] })]);
  if (balance < quote.amountIn) throw new Error(`Not enough ${inSym}.`);
  const min = quote.amountOut * BigInt(10000 - slip) / 10000n || 1n;
  const summary = { action: sell ? "Sell" : "Buy", pay: `${formatUnits(quote.amountIn, inDec)} ${inSym}`, unused: formatUnits(quote.amountLeft, inDec),
    expected: `${formatUnits(quote.amountOut, outDec)} ${outSym}`, minimum: `${formatUnits(min, outDec)} ${outSym}`, tradingFeeRawUnits: quote.fee, fill: fill.kind, quotedAtBlock: block };
  if (allowance < quote.amountIn) return propose(v, { ...summary, step: "1 of 2: approve this exact amount, then preview the trade again" },
    { to: tokenIn, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [curve, quote.amountIn] }) });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  return propose(v, summary, { to: curve, data: encodeFunctionData({ abi: ammoraLaunchPoolV4Abi, functionName: "swapExactInput", args: [amount, min, sell, fill.allowPartialFill, from, deadline] }) });
}

const actions: Record<string, (v: number) => Promise<unknown>> = {
  async connect() {
    if (!eth()) throw new Error("Install a browser wallet such as MetaMask.");
    const [a] = await eth().request({ method: "eth_requestAccounts" });
    const wallet = createWalletClient({ chain, transport: custom(eth()) });
    try { await wallet.switchChain({ id: chain.id }); } catch { await wallet.addChain({ chain }); await wallet.switchChain({ id: chain.id }); }
    account = getAddress(a); el("connect").textContent = account; out("Wallet connected.");
  },
  async create(v) {
    const name = el("name").value.trim(), symbol = el("symbol").value.trim(), uri = el("uri").value.trim();
    if (!el("config").value || !name || !symbol || !uri) throw new Error("Choose a fee preset and fill in all token fields.");
    const id = BigInt(el("config").value), block = await snapshot();
    const s = await getAmmoraV4ConfigAtBlock(client, c.configRegistry, id, block);
    if (!s.enabled) throw new Error("This Config is disabled.");
    const tx = buildCreateAmmoraV4Launch({ name, symbol, metadataURI: uri, creatorMetadataURI: uri, tokenDecimals: s.config.tokenDecimals }, id, s.config.poolCreationFee);
    await propose(v, { action: "Create token", name, symbol, configId: id, configHash: s.configHash, tradingFeePercent: Number(s.config.cliffFeeBps) / 100,
      creationFeeETH: formatEther(tx.value), feeClaimer: s.identity.feeClaimer, graduationThresholdRaw: s.config.migrationQuoteThreshold },
      { to: c.factory, data: tx.data, value: tx.value },
      (r) => { const made = parseAmmoraV4LaunchCreatedReceipt(r, c.factory); el("curve").value = made.curve; return `Token ${made.token}\nCurve ${made.curve}\nWait for 13 confirmations before trading.`; });
  },
  async status() {
    const { sdk, state, block } = await curveAt();
    let progress: unknown = "unavailable";
    try { progress = await (sdk as any).getMigrationProgressAtBlock(block); } catch { /* optional view */ }
    out({ stage: ({ 1: "Active on the bonding curve", 2: "Ready to migrate", 3: "Graduated" } as Record<number, string>)[Number(state.status)] ?? `Status ${state.status}`,
      progress, canonicalPool: Number(state.status) === 3 ? state.canonicalPool : null, block });
  },
  async wrap(v) {
    const { state } = await curveAt();
    if (state.quoteToken.toLowerCase() !== WETH.toLowerCase()) throw new Error("This curve's quote token is not the expected WETH.");
    const value = parseUnits(el("amount").value.trim(), 18);
    if (value <= 0n) throw new Error("Enter a positive amount.");
    await propose(v, { action: "Wrap ETH to WETH" }, { to: WETH, value, data: encodeFunctionData({ abi: parseAbi(["function deposit() payable"]), functionName: "deposit" }) });
  },
  buy: (v) => trade(v, false),
  sell: (v) => trade(v, true),
  async migrate(v) {
    const { sdk, state, block } = await curveAt();
    if (state.status !== 2) throw new Error("Migration is only possible when the curve is ready.");
    const plan = await sdk.planMigrateAtBlock(block);
    await propose(v, { action: "Migrate to liquidity pool" }, plan.transaction);
  },
  async confirm() {
    const p = pending; clear();
    if (!p || Date.now() - p.made > 60_000) throw new Error("Preview expired. Preview again.");
    const wallet = createWalletClient({ account: p.account, chain, transport: custom(eth()) });
    const [live] = await wallet.getAddresses();
    if (await wallet.getChainId() !== chain.id || live?.toLowerCase() !== p.account.toLowerCase()) throw new Error("Wallet account or network changed. Reconnect and preview again.");
    await client.call({ account: p.account, to: p.to, data: p.data, value: p.value });
    const hash = await wallet.sendTransaction({ to: p.to, data: p.data, value: p.value });
    out(`Submitted ${hash}\nWaiting. Do not resend.`);
    try {
      const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== "success") throw new Error("Transaction reverted.");
      out(`Confirmed ${hash}\n${p.done?.(r) ?? "Preview the next step when ready."}`);
    } catch (e) { out(`Check ${hash} in the explorer before retrying.\n${(e as Error).message}`); }
  },
};

let busy = false;
for (const [id, run] of Object.entries(actions)) el(id).onclick = async () => {
  if (busy) return;
  busy = true;
  if (id !== "confirm") { clear(); out("Working…"); }
  try { await run(version); } catch (e) { out((e as Error).message); }
  busy = false;
};
document.querySelectorAll("input,select").forEach((n) => n.addEventListener("input", clear));
eth()?.on?.("accountsChanged", () => { account = undefined; clear(); el("connect").textContent = "Connect wallet"; });
eth()?.on?.("chainChanged", clear);

// Fee presets = the on-chain fees of the Configs the operator approved.
(async () => {
  const ids = String(import.meta.env.VITE_CONFIG_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!ids.length) return out("Operator: set VITE_CONFIG_IDS in .env.local (see README).");
  const block = await snapshot();
  const found = (await Promise.all(ids.map((i) => getAmmoraV4ConfigAtBlock(client, c.configRegistry, BigInt(i), block)))).filter((s) => s.enabled);
  const match = found.find((s) => Number(s.config.cliffFeeBps) === PREFERRED_BPS);
  const select = el("config") as unknown as HTMLSelectElement;
  if (!match) select.add(new Option("1.5% not available: choose a preset", ""));
  for (const s of found) select.add(new Option(`${Number(s.config.cliffFeeBps) / 100}% trading fee (Config #${s.configId})`, String(s.configId), s === match, s === match));
})().catch((e) => out(e.message));
