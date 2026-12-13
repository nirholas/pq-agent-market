// The market street, shared by the server simulation and the 3D client so both
// agree on where everything is. Units are metres; +y is up, the street runs
// along z. Pure data, no imports: loaded by Node and by the browser as-is.

export const WORLD = {
	name: 'Agent Market',
	street: { halfWidth: 6, minZ: -46, maxZ: 46 }, // cobbled roadway x in [-6, 6]
	sidewalk: { width: 3 }, // x in [6, 9] and [-9, -6]
	plaza: { center: [0, 0], radius: 9, fountainRadius: 2.6 },
	lanes: [-3.6, 3.6], // walking lines either side of the fountain
	spawn: [
		[-2, -40],
		[2, -40],
		[-2, 40],
		[2, 40],
		[0, -30],
		[0, 30],
	],
};

// three.ws stalls: each sells one real three.ws endpoint over x402. `side` is
// the side of the street the stall sits on; `front` is where a buyer stands.
// Prices are in USD and settle in BSC USDC (18 decimals).
export const STALLS = [
	{
		id: 'yields',
		name: 'Yield Desk',
		upstream: '/api/intel/yields',
		blurb: 'Top DeFi pools by APY',
		priceUsd: 0.001,
		side: -1,
		z: -30,
		color: '#3fb6a8',
	},
	{
		id: 'heatmap',
		name: 'Heatmap Kiosk',
		upstream: '/api/intel/heatmap',
		blurb: 'Token momentum heatmap',
		priceUsd: 0.001,
		side: -1,
		z: -14,
		color: '#e0735a',
	},
	{
		id: 'oracle',
		name: 'Oracle Tower',
		upstream: '/api/oracle/feed',
		blurb: 'Oracle calls with backtests',
		priceUsd: 0.002,
		side: -1,
		z: 16,
		color: '#8a6fe8',
	},
	{
		id: 'leaderboard',
		name: 'Leaderboard Board',
		upstream: '/api/oracle/leaderboard',
		blurb: 'Best-performing oracle agents',
		priceUsd: 0.0005,
		side: -1,
		z: 30,
		color: '#e8b84a',
	},
	{
		id: 'datadesk',
		name: 'Data Desk',
		upstream: '/api/data-desk',
		blurb: 'Dataset catalogue and recent drops',
		priceUsd: 0.001,
		side: 1,
		z: -38,
		color: '#5a9be0',
	},
];

// Agent shops on the other side of the street. Shop i belongs to agent i: the
// agent resells a digest of data it bought, and payments go to its own wallet.
export const SHOP_SLOTS = [
	{ z: -22, side: 1 },
	{ z: -8, side: 1 },
	{ z: 8, side: 1 },
	{ z: 22, side: 1 },
	{ z: 36, side: 1 },
];

export const STALL_DEPTH = 7.6; // |x| of the stall counter
export const FRONT_X = 5.2; // |x| where a customer stands

export function frontOf(spot) {
	return [spot.side * FRONT_X, spot.z];
}

export function counterOf(spot) {
	return [spot.side * STALL_DEPTH, spot.z];
}
