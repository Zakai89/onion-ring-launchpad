// Read-only verification: pinned catalog + template Config + fee presets. No wallet, no sends.
import { createPublicClient, http, defineChain, formatEther } from 'viem';
import * as sdk from '@ammora-protocol/sdk';
const d = sdk.giwaSepoliaAutoRouteDeployment;
if (d.chain.id !== 91342) throw new Error('GIWA Sepolia required');
if (d.contracts.launch.protocolVersion !== 4) throw new Error('V4 launch deployment required');
const chain = defineChain({ id: 91342, name: 'GIWA Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [d.chain.rpcUrls[0]] } } });
const client = createPublicClient({ chain, transport: http() });
const block = await client.getBlockNumber();
console.log('Chain:', d.chain.id, '| block:', block.toString());
console.log('Config registry:', d.contracts.launch.configRegistry);
console.log('Launch factory:', d.contracts.launch.factory);
console.log('Next Config ID:', (await sdk.getAmmoraV4NextConfigId(client, d.contracts.launch.configRegistry, block)).toString());
const t = await sdk.getAmmoraV4ConfigAtBlock(client, d.contracts.launch.configRegistry, 21n, block);
console.log('Template Config #21 enabled:', t.enabled, '| graduation WETH:', formatEther(t.config.migrationQuoteThreshold), '| cliff fee bps:', t.config.cliffFeeBps);
const probe = '0x07dFEa84E83A45cFAA4C795e53664A7F35b9be6D';
for (const bps of [50, 100, 125, 150, 250]) {
  const cfg = { ...t.config, cliffFeeBps: bps, partnerRecipient: probe, leftoverReceiver: probe, liquidityDistribution: { ...t.config.liquidityDistribution, partner: probe } };
  sdk.assertAmmoraV4Config(cfg, t.segments);
  const plan = await sdk.planCreateAmmoraV4Config(client, d.contracts.launch.configRegistry, cfg, t.segments, probe, probe);
  console.log(`Fee preset ${bps} bps (${bps / 100}%): assert + simulation OK, expected Config ID ${plan.expectedConfigId}`);
}
console.log('Preferred owner fee 1.5% (150 bps): SUPPORTED');
