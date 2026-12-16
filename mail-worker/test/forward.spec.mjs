import assert from 'node:assert/strict';
import test from 'node:test';
import {
	forwardMessage,
	matchesGlobalPushRule,
	normalizeForwardRules,
	parseForwardRules,
	resolveForwardTargets
} from '../src/email/forward.js';

const OPEN = 0;
const CLOSE = 1;
const RULE_TYPE_ALL = 0;
const RULE_TYPE_RULE = 1;

const sampleRules = [
	{ source: 'a@florin-studio.com', targets: ['flowercard591@gmail.com'], enabled: true },
	{ source: 'b@florin-studio.com', targets: ['strangeralways@foxmail.com'], enabled: true }
];

test('routes distinct source mailboxes to different targets, case-insensitively', () => {
	assert.deepEqual(
		resolveForwardTargets({
			to: 'A@Florin-Studio.com',
			forwardRules: sampleRules,
			forwardStatus: CLOSE,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		}),
		{ mode: 'rule', targets: ['flowercard591@gmail.com'] }
	);

	assert.deepEqual(
		resolveForwardTargets({
			to: 'b@florin-studio.com',
			forwardRules: sampleRules,
			forwardStatus: CLOSE,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		}),
		{ mode: 'rule', targets: ['strangeralways@foxmail.com'] }
	);
});

test('supports one-to-many rule targets and deduplicates', () => {
	const result = resolveForwardTargets({
		to: 'a@florin-studio.com',
		forwardRules: [
			{
				source: 'a@florin-studio.com',
				targets: ['Flowercard591@gmail.com', 'backup@example.com', 'flowercard591@gmail.com'],
				enabled: true
			}
		],
		forwardStatus: OPEN,
		forwardEmail: 'fallback@example.com',
		plusAddress: OPEN
	});
	assert.deepEqual(result, {
		mode: 'rule',
		targets: ['flowercard591@gmail.com', 'backup@example.com']
	});
});

test('global forwarding OFF: matched rules forward, unmatched do not', () => {
	const unmatched = resolveForwardTargets({
		to: 'c@florin-studio.com',
		forwardRules: sampleRules,
		forwardStatus: CLOSE,
		forwardEmail: 'fallback@example.com',
		plusAddress: OPEN
	});
	assert.deepEqual(unmatched, { mode: 'none', targets: [] });
});

test('global forwarding ON: acts as fallback only when no enabled rule matches', () => {
	const matched = resolveForwardTargets({
		to: 'a@florin-studio.com',
		forwardRules: sampleRules,
		forwardStatus: OPEN,
		forwardEmail: 'fallback1@example.com,fallback2@example.com',
		plusAddress: OPEN
	});
	assert.deepEqual(matched, { mode: 'rule', targets: ['flowercard591@gmail.com'] });

	const unmatched = resolveForwardTargets({
		to: 'c@florin-studio.com',
		forwardRules: sampleRules,
		forwardStatus: OPEN,
		forwardEmail: 'fallback1@example.com, fallback2@example.com',
		plusAddress: OPEN
	});
	assert.deepEqual(unmatched, {
		mode: 'global',
		targets: ['fallback1@example.com', 'fallback2@example.com']
	});
});

test('matched rule failure does NOT fall back to global forwarding even when global is ON', async () => {
	const forwarded = [];
	const message = {
		to: 'a@florin-studio.com',
		async forward(target) {
			forwarded.push(target);
			if (target === 'bad@gmail.com') {
				throw new Error('Address not verified');
			}
		}
	};

	const originalError = console.error;
	console.error = () => {};
	try {
		const res = await forwardMessage(message, {
			forwardRules: [
				{ source: 'a@florin-studio.com', targets: ['bad@gmail.com', 'good@gmail.com'], enabled: true }
			],
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		});

		assert.deepEqual(forwarded.sort(), ['bad@gmail.com', 'good@gmail.com']);
		assert.equal(res.mode, 'rule');
		assert.deepEqual(res.failed, ['bad@gmail.com']);
		assert.ok(!forwarded.includes('fallback@example.com'));
	} finally {
		console.error = originalError;
	}

	const allFailForwarded = [];
	const allFailMessage = {
		to: 'a@florin-studio.com',
		async forward(target) {
			allFailForwarded.push(target);
			throw new Error('All failed');
		}
	};

	console.error = () => {};
	try {
		const res = await forwardMessage(allFailMessage, {
			forwardRules: sampleRules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		});
		assert.deepEqual(allFailForwarded, ['flowercard591@gmail.com']);
		assert.equal(res.mode, 'rule');
		assert.deepEqual(res.failed, ['flowercard591@gmail.com']);
	} finally {
		console.error = originalError;
	}
});

test('disabled rule is treated as unmatched and falls back to global only if global is ON', () => {
	const rules = [{ source: 'a@florin-studio.com', targets: ['flowercard591@gmail.com'], enabled: false }];

	assert.deepEqual(
		resolveForwardTargets({
			to: 'a@florin-studio.com',
			forwardRules: rules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		}),
		{ mode: 'global', targets: ['fallback@example.com'] }
	);

	assert.deepEqual(
		resolveForwardTargets({
			to: 'a@florin-studio.com',
			forwardRules: rules,
			forwardStatus: CLOSE,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		}),
		{ mode: 'none', targets: [] }
	);
});

test('plus addressing matches base rule when enabled, and exact rule takes priority', () => {
	const rules = [
		{ source: 'a@florin-studio.com', targets: ['base@gmail.com'], enabled: true },
		{ source: 'a+vip@florin-studio.com', targets: ['vip@gmail.com'], enabled: true }
	];

	assert.deepEqual(
		resolveForwardTargets({
			to: 'a+shop@florin-studio.com',
			forwardRules: rules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		}),
		{ mode: 'rule', targets: ['base@gmail.com'] }
	);

	assert.deepEqual(
		resolveForwardTargets({
			to: 'a+vip@florin-studio.com',
			forwardRules: rules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN
		}),
		{ mode: 'rule', targets: ['vip@gmail.com'] }
	);

	assert.deepEqual(
		resolveForwardTargets({
			to: 'a+shop@florin-studio.com',
			forwardRules: rules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: CLOSE
		}),
		{ mode: 'global', targets: ['fallback@example.com'] }
	);
});

test('global push whitelist gates fallback only, not designated rules', () => {
	assert.equal(matchesGlobalPushRule(RULE_TYPE_ALL, '', 'a@florin-studio.com'), true);
	assert.equal(matchesGlobalPushRule(RULE_TYPE_RULE, 'other@florin-studio.com', 'a@florin-studio.com'), false);
	assert.equal(matchesGlobalPushRule(RULE_TYPE_RULE, 'A@Florin-Studio.com,other@florin-studio.com', 'a@florin-studio.com'), true);

	const passA = matchesGlobalPushRule(RULE_TYPE_RULE, 'other@florin-studio.com', 'a@florin-studio.com');
	assert.deepEqual(
		resolveForwardTargets({
			to: 'a@florin-studio.com',
			forwardRules: sampleRules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN,
			allowGlobalFallback: passA
		}),
		{ mode: 'rule', targets: ['flowercard591@gmail.com'] }
	);

	const passC = matchesGlobalPushRule(RULE_TYPE_RULE, 'other@florin-studio.com', 'c@florin-studio.com');
	assert.deepEqual(
		resolveForwardTargets({
			to: 'c@florin-studio.com',
			forwardRules: sampleRules,
			forwardStatus: OPEN,
			forwardEmail: 'fallback@example.com',
			plusAddress: OPEN,
			allowGlobalFallback: passC
		}),
		{ mode: 'none', targets: [] }
	);
});

test('normalizeForwardRules strict mode validates, normalizes, and rejects duplicates/self-loops', () => {
	const normalized = normalizeForwardRules(
		JSON.stringify([
			{ source: ' A@Florin-Studio.com ', targets: [' Target@Gmail.com ', 'target@gmail.com'], enabled: true }
		]),
		{ strict: true }
	);
	assert.deepEqual(normalized, [
		{ source: 'a@florin-studio.com', targets: ['target@gmail.com'], enabled: true }
	]);

	assert.throws(
		() => normalizeForwardRules('not-json', { strict: true }),
		err => err.code === 'INVALID_FORWARD_RULES'
	);

	assert.throws(
		() => normalizeForwardRules([{ source: 'bad-email', targets: ['target@gmail.com'] }], { strict: true }),
		err => err.code === 'INVALID_FORWARD_RULES'
	);

	assert.throws(
		() => normalizeForwardRules([{ source: 'a@florin-studio.com', targets: [] }], { strict: true }),
		err => err.code === 'INVALID_FORWARD_RULES'
	);

	assert.throws(
		() => normalizeForwardRules([
			{ source: 'a@florin-studio.com', targets: ['x@gmail.com'] },
			{ source: 'A@florin-studio.com', targets: ['y@gmail.com'] }
		], { strict: true }),
		err => err.code === 'DUPLICATE_FORWARD_SOURCE'
	);

	assert.throws(
		() => normalizeForwardRules([
			{ source: 'a@florin-studio.com', targets: ['A@florin-studio.com'] }
		], { strict: true }),
		err => err.code === 'FORWARD_SELF_LOOP'
	);
});

test('parseForwardRules safely handles missing or malformed inputs', () => {
	assert.deepEqual(parseForwardRules(undefined), []);
	assert.deepEqual(parseForwardRules(null), []);
	assert.deepEqual(parseForwardRules(''), []);
	assert.deepEqual(parseForwardRules('bad-json'), []);
	assert.deepEqual(parseForwardRules({}), []);
});
