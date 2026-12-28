import { useEffect, useMemo, useState } from 'react';
import {
  createPublicClient, createWalletClient, custom, defineChain, http,
  parseUnits, formatUnits, formatEther, isAddress, erc20Abi,
  type Address, type Hex, type PublicClient,
} from 'viem';
import {
  giwaSepoliaAutoRouteDeployment as deployment,
  getAmmoraV4ConfigAtBlock, getAmmoraV4NextConfigId,
  planCreateAmmoraV4Config, assertAmmoraV4Config,
  buildCreateAmmoraV4Launch, getAmmoraV4PredictedLaunchAtBlock,
  parseAmmoraV4ConfigCreatedReceipt, parseAmmoraV4LaunchCreatedReceipt,
  AmmoraV4LaunchCurveClient, classifyAmmoraV4ExactInputFill,
  previewAmmoraLaunchFeeDistribution,
} from '@ammora-protocol/sdk';

const PROJECT = { name: 'ONION RING', preferredOwnerFeePercent: 1.5 } as const;
// Fee presets validated against the SDK (assertAmmoraV4Config + planCreateAmmoraV4Config
// simulation on GIWA Sepolia). Only these may be selected; no free-form fee input.
const FEE_PRESETS_BPS = [50, 100, 125, 150, 250] as const;
const TEMPLATE_CONFIG_ID = 21n; // 6.5 WETH graduation economics template (not adopted as-is: recipients are replaced)
const ZERO = '0x0000000000000000000000000000000000000000' as Address;

export const giwaSepolia = defineChain({
  id: deployment.chain.id, name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: [import.meta.env.VITE_GIWA_RPC_URL || deployment.chain.rpcUrls[0]] } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: deployment.chain.blockExplorerUrl } },
  testnet: true,
});
const publicClient = createPublicClient({ chain: giwaSepolia, transport: http() }) as PublicClient;
const launch = deployment.contracts.launch;

type Tx = { to: Address; data: Hex; value?: bigint };
type Plan = { title: string; lines: string[]; txs: Tx[]; onDone?: (hashes: Hex[], lastReceipt: any) => Promise<string> };
type CurveState = Awaited<ReturnType<AmmoraV4LaunchCurveClient['getState']>>;
type ConfigSnap = Awaited<ReturnType<typeof getAmmoraV4ConfigAtBlock>>;

const short = (a?: string) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : '—');
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const statusLabel = (s: number) => ['Pending/Inactive', 'Active', 'ReadyToMigrate', 'Migrated'][s] ?? `Status ${s}`;

export default function App() {
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [block, setBlock] = useState<bigint | null>(null);
  const [nextConfigId, setNextConfigId] = useState<bigint | null>(null);
  const [template, setTemplate] = useState<ConfigSnap | null>(null);
  const preferredBps = Math.round(PROJECT.preferredOwnerFeePercent * 100);
  const preferredSupported = (FEE_PRESETS_BPS as readonly number[]).includes(preferredBps);
  const [feeBps, setFeeBps] = useState<number>(preferredSupported ? preferredBps : FEE_PRESETS_BPS[1]);
  const [configIdInput, setConfigIdInput] = useState<string>(import.meta.env.VITE_AMMORA_CONFIG_ID || '');
  const [activeConfig, setActiveConfig] = useState<ConfigSnap | null>(null);
  const [tokenName, setTokenName] = useState('ONION RING');
  const [symbol, setSymbol] = useState('ONION');
  const [metadataURI, setMetadataURI] = useState('');
  const [curveInput, setCurveInput] = useState('');
  const [curveState, setCurveState] = useState<CurveState | null>(null);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('0.01');
  const [slippageBps, setSlippageBps] = useState(100);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState('');

  const say = (m: string) => setLog((l) => [`${new Date().toLocaleTimeString()}  ${m}`, ...l].slice(0, 30));
  const fail = (e: unknown) => { const m = e instanceof Error ? e.message : String(e); setError(m); say(`ERROR: ${m}`); };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(''); }
  };

  useEffect(() => {
    (async () => {
      try {
        if (deployment.chain.id !== 91342 || launch.protocolVersion !== 4) throw new Error('Pinned catalog is not GIWA Sepolia V4');
        const b = await publicClient.getBlockNumber(); setBlock(b);
        setNextConfigId(await getAmmoraV4NextConfigId(publicClient, launch.configRegistry, b));
        setTemplate(await getAmmoraV4ConfigAtBlock(publicClient, launch.configRegistry, TEMPLATE_CONFIG_ID, b));
        say(`Deployment catalog verified locally: chain 91342, registry ${launch.configRegistry}, factory ${launch.factory}, block ${b}`);
      } catch (e) { fail(e); }
    })();
  }, []);

  const eth = () => (window as any).ethereum as any;
  async function connect() {
    if (!eth()) throw new Error('No injected wallet found. Install MetaMask (or open in a wallet browser), then connect.');
    const accounts = await eth().request({ method: 'eth_requestAccounts' });
    setAccount(accounts[0] as Address);
    setChainId(parseInt(await eth().request({ method: 'eth_chainId' }), 16));
    eth().on?.('accountsChanged', (a: string[]) => setAccount((a[0] as Address) || null));
    eth().on?.('chainChanged', (c: string) => setChainId(parseInt(c, 16)));
    say(`Wallet connected: ${accounts[0]}`);
  }
  async function switchChain() {
    try { await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x164ce' }] }); }
    catch (e: any) {
      if (e?.code === 4902) await eth().request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x164ce', chainName: 'GIWA Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: [deployment.chain.rpcUrls[0]], blockExplorerUrls: [deployment.chain.blockExplorerUrl] }] });
      else throw e;
    }
    setChainId(91342);
  }
  const wallet = () => {
    if (!account) throw new Error('Connect a wallet first.');
    if (chainId !== 91342) throw new Error('Switch the wallet to GIWA Sepolia (91342) first.');
    return createWalletClient({ account, chain: giwaSepolia, transport: custom(eth()) });
  };
  async function executePlan() {
    if (!plan || !confirmed) return;
    const wc = wallet(); const hashes: Hex[] = []; let lastReceipt: any = null;
    for (const tx of plan.txs) {
      say(`Requesting signature: ${plan.title} → ${tx.to} value ${formatEther(tx.value ?? 0n)} ETH`);
      const hash = await wc.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0n });
      hashes.push(hash); say(`Submitted ${hash} — waiting for receipt…`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
      say(`Confirmed in block ${receipt.blockNumber}: ${hash}`);
      lastReceipt = receipt;
    }
    if (plan.onDone) say(await plan.onDone(hashes, lastReceipt));
    setPlan(null); setConfirmed(false);
  }
  const showPlan = (p: Plan) => { setPlan(p); setConfirmed(false); say(`Preview ready (nothing sent): ${p.title}`); };

  // ---- Operator: register own Config from the 6.5 WETH template economics ----
  async function previewRegisterConfig() {
    if (!account || !template) throw new Error('Connect the operator wallet and wait for the template Config to load.');
    const cfg = {
      ...template.config, cliffFeeBps: feeBps,
      partnerRecipient: account, leftoverReceiver: account,
      liquidityDistribution: { ...template.config.liquidityDistribution, partner: account },
    };
    assertAmmoraV4Config(cfg, template.segments);
    const p = await planCreateAmmoraV4Config(publicClient, launch.configRegistry, cfg, template.segments, account, account);
    const feeOn1 = previewAmmoraLaunchFeeDistribution((10n ** 18n) * BigInt(feeBps) / 10000n, cfg.creatorShareOfNonProtocolBps, false);
    showPlan({
      title: 'Register ONION RING launch Config',
      lines: [
        `Operator / partner recipient / leftover receiver: ${account}`,
        `Template economics: Config #${TEMPLATE_CONFIG_ID} (hash ${template.configHash}) — recipients replaced, nothing else copied blindly`,
        `Owner (cliff) fee preset: ${pct(feeBps)} (${feeBps} bps)${feeBps === preferredBps ? ' — your preferred fee' : ''}`,
        `Creator share of non-protocol fee: ${pct(cfg.creatorShareOfNonProtocolBps)}; post-migration fee ${pct(cfg.postMigrationFeeBps)}`,
        `Example fee split on a 1 WETH trade: total ${formatEther(feeOn1.totalFee)} WETH = protocol ${formatEther(feeOn1.protocolFeeNet)} + creator ${formatEther(feeOn1.creatorFee)} + partner/owner ${formatEther(feeOn1.partnerFee)}`,
        `Graduation target: ${formatEther(cfg.migrationQuoteThreshold)} WETH net quote reserve; supply ${formatUnits(cfg.totalSupply, cfg.tokenDecimals)} tokens (${cfg.tokenDecimals} decimals)`,
        `Pool creation fee: ${formatEther(cfg.poolCreationFee)} ETH (native, paid at token creation)`,
        `Simulated at block ${p.asOfBlock}; expected Config ID ${p.expectedConfigId} (final ID comes from the receipt)`,
        `Registry: ${launch.configRegistry}`,
      ],
      txs: [{ to: p.transaction.to, data: p.transaction.data, value: p.transaction.value ?? 0n }],
      onDone: async (_h, receipt) => {
        const parsed = parseAmmoraV4ConfigCreatedReceipt(receipt, launch.configRegistry);
        setConfigIdInput(parsed.configId.toString());
        return `Config registered: ID ${parsed.configId}, hash ${parsed.configHash}. It is now selected below — save VITE_AMMORA_CONFIG_ID=${parsed.configId} in .env.`;
      },
    });
  }

  async function loadActiveConfig() {
    const id = BigInt(configIdInput.trim());
    const b = await publicClient.getBlockNumber();
    const snap = await getAmmoraV4ConfigAtBlock(publicClient, launch.configRegistry, id, b);
    if (!snap.enabled) throw new Error(`Config #${id} is disabled on-chain.`);
    setActiveConfig(snap); setBlock(b);
    say(`Config #${id} loaded at block ${b}: fee ${pct(snap.config.cliffFeeBps)}, graduation ${formatEther(snap.config.migrationQuoteThreshold)} WETH, owner ${snap.identity.owner}`);
  }

  // ---- Creator: launch a token under the selected Config ----
  async function previewCreateToken() {
    if (!account || !activeConfig) throw new Error('Connect a wallet and load a Config first.');
    if (!tokenName.trim() || !symbol.trim()) throw new Error('Token name and symbol are required.');
    const built = buildCreateAmmoraV4Launch(
      { name: tokenName.trim(), symbol: symbol.trim().toUpperCase(), metadataURI: metadataURI.trim(), creatorMetadataURI: '', tokenDecimals: activeConfig.config.tokenDecimals },
      activeConfig.configId, activeConfig.config.poolCreationFee,
    );
    const b = await publicClient.getBlockNumber();
    const predicted = await getAmmoraV4PredictedLaunchAtBlock(publicClient, launch.factory, account, activeConfig.configId, metadataURI.trim(), b).catch(() => null);
    showPlan({
      title: `Create token ${symbol.toUpperCase()} under Config #${activeConfig.configId}`,
      lines: [
        `Creator (signer): ${account}`,
        `Config hash: ${activeConfig.configHash}; owner fee ${pct(activeConfig.config.cliffFeeBps)}; graduation ${formatEther(activeConfig.config.migrationQuoteThreshold)} WETH`,
        `Supply ${formatUnits(activeConfig.config.totalSupply, activeConfig.config.tokenDecimals)} (${activeConfig.config.tokenDecimals} decimals), quote token ${activeConfig.config.quoteToken} (WETH)`,
        `Native value sent: ${formatEther(built.value)} ETH (pool creation fee) + gas`,
        predicted ? `Predicted token ${predicted.token}, curve ${predicted.curve} (nonce-sensitive; receipt is final)` : 'Prediction unavailable; receipt will identify token/curve',
        `Factory: ${launch.factory}`,
      ],
      txs: [{ to: launch.factory, data: built.data, value: built.value }],
      onDone: async (_h, receipt) => {
        const parsed = parseAmmoraV4LaunchCreatedReceipt(receipt, launch.factory);
        setCurveInput(parsed.curve);
        return `Token live: ${parsed.token} · curve ${parsed.curve} · Config #${parsed.configId}. Curve address filled in below.`;
      },
    });
  }

  // ---- Trader: quote + plan bonding-curve buy/sell ----
  const curveClient = () => {
    if (!isAddress(curveInput.trim())) throw new Error('Enter a valid curve address.');
    return new AmmoraV4LaunchCurveClient(publicClient, curveInput.trim() as Address, { launchFactory: launch.factory, feePolicy: launch.feePolicy });
  };
  async function loadCurve() {
    const state = await curveClient().getState(); setCurveState(state);
    say(`Curve loaded: ${statusLabel(state.status)}, quote reserve ${formatEther(state.quoteReserve)} WETH / target ${formatEther(state.migrationQuoteThreshold)} WETH, current fee ${pct(state.currentFeeBps)}`);
  }
  async function previewTrade() {
    if (!account) throw new Error('Connect a wallet first.');
    const client = curveClient();
    const state = curveState ?? await client.getState(); setCurveState(state);
    const buy = side === 'buy';
    const inDecimals = buy ? 18 : (activeConfig?.config.tokenDecimals ?? 9);
    const amountIn = parseUnits(amount, inDecimals);
    if (amountIn <= 0n) throw new Error('Amount must be positive.');
    const quote = await client.quoteExactInput(amountIn, !buy);
    const fill = classifyAmmoraV4ExactInputFill(quote, !buy);
    if (fill.kind === 'terminal-dust' || quote.amountOut === 0n) throw new Error('Quote returns zero (terminal dust). Do not approve; choose a different amount or see Graduation.');
    const planned = await client.planSwapExactInput({
      includedAmountIn: amountIn, baseForQuote: !buy, allowPartialFill: fill.allowPartialFill,
      slippageBps, recipient: account, deadline: BigInt(Math.floor(Date.now() / 1000) + 1200),
    });
    const req = planned.approvalRequirement;
    const allowance = await publicClient.readContract({ address: req.token, abi: erc20Abi, functionName: 'allowance', args: [account, req.spender] }) as bigint;
    const txs: Tx[] = [];
    if (allowance < req.amount) {
      if (req.resetToZero && allowance > 0n) txs.push({ to: req.token, data: encodeApprove(req.spender, 0n) });
      txs.push({ to: req.token, data: encodeApprove(req.spender, req.amount) }); // exact amount, never unlimited
    }
    txs.push({ to: planned.transaction.to, data: planned.transaction.data, value: planned.transaction.value ?? 0n });
    const outDecimals = buy ? (activeConfig?.config.tokenDecimals ?? 9) : 18;
    showPlan({
      title: `${buy ? 'Buy' : 'Sell'} on bonding curve ${short(curveInput)}`,
      lines: [
        `You pay: ${amount} ${buy ? 'WETH' : symbol.toUpperCase()} (raw ${amountIn})`,
        `Expected receive: ${formatUnits(quote.amountOut, outDecimals)} ${buy ? symbol.toUpperCase() : 'WETH'}; minimum after ${pct(slippageBps)} slippage: ${formatUnits(planned.quote.minimumAmountOut, outDecimals)}`,
        `Curve fee in quote: ${formatUnits(quote.fee, inDecimals)} ${buy ? 'WETH' : symbol.toUpperCase()} (current fee ${pct(state.currentFeeBps)})`,
        fill.allowPartialFill ? `Graduation-boundary fill: curve consumes part, ${formatUnits(fill.refundableAmountIn, inDecimals)} refunded; migration is a separate transaction` : 'Full fill expected; no partial fill allowed',
        allowance < req.amount ? `Approval needed first: exact ${formatUnits(req.amount, inDecimals)} to spender ${req.spender} (separate signature, then swap)` : 'Existing allowance covers this trade; no approval transaction',
        `Quote at block ${quote.asOfBlock}; deadline +20 min; recipient ${account}`,
      ],
      txs,
      onDone: async () => { await loadCurve(); return 'Trade confirmed and curve state refreshed. Verify received amount in your wallet / explorer.'; },
    });
  }

  // ---- Graduation ----
  async function previewMigrate() {
    const client = curveClient();
    const progress = await client.getMigrationProgressAtBlock(await publicClient.getBlockNumber());
    if (progress.migrated) throw new Error(`Already migrated. Canonical pool: ${progress.canonicalPool}`);
    if (!progress.ready) throw new Error(`Not ready to migrate: ${formatEther(progress.current)} / ${formatEther(progress.target)} WETH (${(progress.progressBps / 100).toFixed(2)}%).`);
    const p = await client.planMigrate();
    showPlan({
      title: 'Graduate: migrate curve liquidity to pool',
      lines: [
        `Progress: ${formatEther(progress.current)} / ${formatEther(progress.target)} WETH — ReadyToMigrate`,
        'Migration is a separate permissionless transaction after the final buy; anyone may submit it.',
        `Planned at block ${p.asOfBlock}; target ${p.transaction.to}`,
      ],
      txs: [{ to: p.transaction.to, data: p.transaction.data, value: p.transaction.value ?? 0n }],
      onDone: async () => { await loadCurve(); return 'Migration confirmed. Reload the curve to read the canonical pool address.'; },
    });
  }

  const progressPct = useMemo(() => {
    if (!curveState || curveState.migrationQuoteThreshold === 0n) return 0;
    return Math.min(100, Number(curveState.quoteReserve * 10000n / curveState.migrationQuoteThreshold) / 100);
  }, [curveState]);

  return (
    <>
      <header>
        <div><h1>🧅 {PROJECT.name}</h1><div>Token launchpad · GIWA Sepolia (91342) · Ammora SDK 0.4.4 · testnet only</div></div>
        <div className="row">
          {account ? <span className="mono">{short(account)} · chain {chainId ?? '?'}</span> : null}
          {account && chainId !== 91342
            ? <button onClick={() => run('switch', switchChain)}>Switch to GIWA Sepolia</button>
            : <button onClick={() => run('connect', connect)} disabled={!!busy}>{account ? 'Reconnect wallet' : 'Connect wallet'}</button>}
        </div>
      </header>
      <main>
        {error && <div className="err">{error}</div>}
        <section className="card">
          <h2>Deployment (pinned SDK catalog)</h2>
          <table><tbody>
            <tr><td>Chain</td><td>GIWA Sepolia · 91342 · RPC {deployment.chain.rpcUrls[0]}</td></tr>
            <tr><td>Config registry</td><td className="mono">{launch.configRegistry}</td></tr>
            <tr><td>Launch factory (V4)</td><td className="mono">{launch.factory}</td></tr>
            <tr><td>Fee policy</td><td className="mono">{launch.feePolicy}</td></tr>
            <tr><td>Latest block / next Config ID</td><td>{block?.toString() ?? '…'} / {nextConfigId?.toString() ?? '…'}</td></tr>
          </tbody></table>
          <p className="muted">Every transaction stays in preview below until you tick the confirmation box and press “Sign &amp; send”. Nothing is sent automatically.</p>
        </section>

        <div className="grid">
          <section className="card">
            <h2>1 · Operator — launch policy &amp; owner fee</h2>
            {!preferredSupported && <div className="warn">Preferred owner fee {PROJECT.preferredOwnerFeePercent}% is not a supported preset. Choose one below.</div>}
            {preferredSupported && <div className="ok">Preferred owner fee {PROJECT.preferredOwnerFeePercent}% is supported — preselected. You can still choose another preset.</div>}
            <label>Supported owner-fee presets (cliff fee)</label>
            <div className="presets">
              {FEE_PRESETS_BPS.map((b) => (
                <button key={b} className={`preset ${feeBps === b ? 'sel' : ''}`} onClick={() => setFeeBps(b)}>{pct(b)}{b === preferredBps ? ' ★ preferred' : ''}</button>
              ))}
            </div>
            {template && <p className="muted">Template Config #{TEMPLATE_CONFIG_ID.toString()}: graduation {formatEther(template.config.migrationQuoteThreshold)} WETH, supply {formatUnits(template.config.totalSupply, template.config.tokenDecimals)}, creator share {pct(template.config.creatorShareOfNonProtocolBps)}. Registering clones these economics with <b>your</b> wallet as partner/leftover/LP partner — the template owner receives nothing from your Config.</p>}
            <button disabled={!account || !template || !!busy} onClick={() => run('preview-config', previewRegisterConfig)}>Preview Config registration</button>
            <label>…or load an existing Config ID
              <span className="row"><input value={configIdInput} onChange={(e) => setConfigIdInput(e.target.value)} placeholder="e.g. 231" inputMode="numeric" />
              <button className="secondary" disabled={!configIdInput || !!busy} onClick={() => run('load-config', loadActiveConfig)}>Load Config</button></span>
            </label>
            {activeConfig && <table><tbody>
              <tr><td>Active Config</td><td>#{activeConfig.configId.toString()} · {activeConfig.enabled ? 'enabled' : 'disabled'}</td></tr>
              <tr><td>Owner / partner</td><td className="mono">{activeConfig.identity.owner}<br />{activeConfig.config.partnerRecipient}</td></tr>
              <tr><td>Owner fee / creator share</td><td>{pct(activeConfig.config.cliffFeeBps)} / {pct(activeConfig.config.creatorShareOfNonProtocolBps)} of non-protocol</td></tr>
              <tr><td>Graduation / creation fee</td><td>{formatEther(activeConfig.config.migrationQuoteThreshold)} WETH / {formatEther(activeConfig.config.poolCreationFee)} ETH</td></tr>
            </tbody></table>}
          </section>

          <section className="card">
            <h2>2 · Creator — launch a token</h2>
            <label>Token name<input value={tokenName} onChange={(e) => setTokenName(e.target.value)} /></label>
            <label>Symbol<input value={symbol} onChange={(e) => setSymbol(e.target.value)} /></label>
            <label>Metadata URI (optional, ipfs://… or https://…)<input value={metadataURI} onChange={(e) => setMetadataURI(e.target.value)} placeholder="ipfs://…" /></label>
            <button disabled={!account || !activeConfig || !!busy} onClick={() => run('preview-create', previewCreateToken)}>Preview token creation</button>
            {!activeConfig && <p className="muted">Register your Config (step 1) or load an existing Config ID first. No Config is silently adopted.</p>}
          </section>

          <section className="card">
            <h2>3 · Trade the bonding curve</h2>
            <label>Curve address<input value={curveInput} onChange={(e) => setCurveInput(e.target.value)} placeholder="0x…" className="mono" /></label>
            <button className="secondary" disabled={!!busy} onClick={() => run('load-curve', loadCurve)}>Load curve state</button>
            {curveState && <table><tbody>
              <tr><td>Status</td><td>{statusLabel(curveState.status)} · Config #{curveState.configId.toString()}</td></tr>
              <tr><td>Base / quote token</td><td className="mono">{curveState.baseToken}<br />{curveState.quoteToken} (WETH)</td></tr>
              <tr><td>Reserves</td><td>{formatUnits(curveState.baseReserve, activeConfig?.config.tokenDecimals ?? 9)} base · {formatEther(curveState.quoteReserve)} WETH</td></tr>
              <tr><td>Current fee</td><td>{pct(curveState.currentFeeBps)}</td></tr>
            </tbody></table>}
            <div className="row">
              <button className={side === 'buy' ? '' : 'secondary'} onClick={() => setSide('buy')}>Buy with WETH</button>
              <button className={side === 'sell' ? '' : 'secondary'} onClick={() => setSide('sell')}>Sell for WETH</button>
            </div>
            <label>Amount in ({side === 'buy' ? 'WETH' : symbol.toUpperCase()})<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" /></label>
            <label>Slippage tolerance (bps)<input type="number" value={slippageBps} min={0} max={5000} onChange={(e) => setSlippageBps(Number(e.target.value))} /></label>
            <button disabled={!account || !!busy} onClick={() => run('preview-trade', previewTrade)}>Quote &amp; preview {side}</button>
            <p className="muted">Quote comes from the configured curve market via the SDK. Buys spend WETH — wrap native ETH first if your WETH balance is low.</p>
          </section>

          <section className="card">
            <h2>4 · Graduation</h2>
            {curveState ? <>
              <div className="bar"><div style={{ width: `${progressPct}%` }} /></div>
              <p>{formatEther(curveState.quoteReserve)} / {formatEther(curveState.migrationQuoteThreshold)} WETH net quote reserve ({progressPct.toFixed(2)}%) · {statusLabel(curveState.status)}</p>
              {curveState.canonicalPool !== ZERO && <p>Canonical pool: <span className="mono">{curveState.canonicalPool}</span></p>}
            </> : <p className="muted">Load a curve in step 3 to see graduation progress.</p>}
            <button disabled={!!busy} onClick={() => run('preview-migrate', previewMigrate)}>Preview migration</button>
            <p className="muted">Reaching the target only makes the curve ReadyToMigrate. Migration is its own transaction; the token is graduated only after its receipt confirms and the canonical pool is read back.</p>
          </section>
        </div>

        {plan && (
          <section className="card">
            <h2>Transaction plan — preview only</h2>
            <h3>{plan.title}</h3>
            <ul>{plan.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            <pre>{plan.txs.map((t, i) => `tx ${i + 1}: to=${t.to} value=${formatEther(t.value ?? 0n)} ETH data=${t.data.slice(0, 66)}… (${(t.data.length - 2) / 2} bytes)`).join('\n')}</pre>
            <label className="row"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I reviewed this plan, the fees and the recipients. Request my wallet signature.</label>
            <button disabled={!confirmed || !!busy} onClick={() => run('send', executePlan)}>Sign &amp; send ({plan.txs.length} tx)</button>
            <button className="secondary" onClick={() => { setPlan(null); setConfirmed(false); }}>Discard preview</button>
          </section>
        )}

        <section className="card"><h2>Activity</h2><pre>{log.join('\n') || '—'}</pre></section>
      </main>
    </>
  );
}

function encodeApprove(spender: Address, amount: bigint): Hex {
  // ERC20 approve(address,uint256) — exact amount only
  const pad = (v: string) => v.padStart(64, '0');
  return `0x095ea7b3${pad(spender.slice(2).toLowerCase())}${pad(amount.toString(16))}` as Hex;
}
