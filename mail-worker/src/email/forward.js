import verifyUtils from '../utils/verify-utils.js';

const OPEN = 0;
const CLOSE = 1;
const RULE_TYPE_RULE = 1;
const VALID_CHANNELS = new Set(['cloudflare', 'api']);

export function sanitizeDisplayName(name, fallback = '') {
	const clean = (val) => String(val ?? '')
		.replace(/[\r\n<>@"\\,;:]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return clean(name) || clean(fallback) || 'Mail';
}

function createRuleError(code, message) {
	const error = new Error(message || code);
	error.code = code;
	return error;
}

export function normalizeEmail(value) {
	return String(value ?? '').trim().toLowerCase();
}

export function getBaseEmail(email) {
	const normalized = normalizeEmail(email);
	const parts = normalized.split('@');
	if (parts.length !== 2) return '';
	const localPart = parts[0].split('+')[0];
	return `${localPart}@${parts[1]}`;
}

export function parseTargets(rawTargets) {
	const rawList = Array.isArray(rawTargets)
		? rawTargets
		: typeof rawTargets === 'string'
			? rawTargets.split(/[,，]/)
			: [];
	const result = [];
	const seen = new Set();
	for (const item of rawList) {
		const email = normalizeEmail(item);
		if (!email || seen.has(email)) continue;
		seen.add(email);
		result.push(email);
	}
	return result;
}

export function normalizeForwardRules(raw, { strict = false } = {}) {
	let list = raw;

	if (raw === undefined || raw === null || raw === '') {
		return [];
	}

	if (typeof raw === 'string') {
		try {
			list = JSON.parse(raw);
		} catch {
			if (strict) throw createRuleError('INVALID_FORWARD_RULES', 'Invalid forwardRules JSON');
			return [];
		}
	}

	if (!Array.isArray(list)) {
		if (strict) throw createRuleError('INVALID_FORWARD_RULES', 'forwardRules must be an array');
		return [];
	}

	const normalized = [];
	const seenSources = new Set();

	for (const item of list) {
		if (!item || typeof item !== 'object') {
			if (strict) throw createRuleError('INVALID_FORWARD_RULES', 'Forward rule must be an object');
			continue;
		}

		const source = normalizeEmail(item.source);
		if (!verifyUtils.isEmail(source)) {
			if (strict) throw createRuleError('INVALID_FORWARD_RULES', 'Invalid source email');
			continue;
		}

		if (seenSources.has(source)) {
			if (strict) throw createRuleError('DUPLICATE_FORWARD_SOURCE', `Duplicate source: ${source}`);
			continue;
		}

		const rawEntries = Array.isArray(item.targets)
			? item.targets
			: typeof item.targets === 'string'
				? item.targets.split(/[,，]/)
				: null;

		if (!rawEntries) {
			if (strict) throw createRuleError('INVALID_FORWARD_RULES', 'Invalid targets');
			continue;
		}

		const targets = [];
		const seenTargets = new Set();

		for (const entry of rawEntries) {
			const target = normalizeEmail(entry);
			if (!target) continue;
			if (!verifyUtils.isEmail(target)) {
				if (strict) throw createRuleError('INVALID_FORWARD_RULES', `Invalid target email: ${target}`);
				continue;
			}
			if (target === source) {
				if (strict) throw createRuleError('FORWARD_SELF_LOOP', `Cannot forward ${source} to itself`);
				continue;
			}
			if (!seenTargets.has(target)) {
				seenTargets.add(target);
				targets.push(target);
			}
		}

		if (targets.length === 0) {
			if (strict) throw createRuleError('INVALID_FORWARD_RULES', 'Targets cannot be empty');
			continue;
		}

		const rawChannel = item.channel;
		let channel = 'cloudflare';
		if (rawChannel !== undefined && rawChannel !== null && rawChannel !== '') {
			channel = String(rawChannel).trim().toLowerCase();
			if (!VALID_CHANNELS.has(channel)) {
				if (strict) throw createRuleError('INVALID_FORWARD_RULES', `Invalid forward channel: ${rawChannel}`);
				channel = 'cloudflare';
			}
		}

		seenSources.add(source);
		normalized.push({
			source,
			targets,
			channel,
			enabled: item.enabled !== false
		});
	}

	return normalized;
}

export function parseForwardRules(raw) {
	return normalizeForwardRules(raw, { strict: false });
}

export function matchesGlobalPushRule(ruleType, ruleEmail, to) {
	if (Number(ruleType) !== RULE_TYPE_RULE) {
		return true;
	}
	const recipient = normalizeEmail(to);
	if (!recipient) return false;
	return String(ruleEmail || '')
		.split(',')
		.map(normalizeEmail)
		.filter(Boolean)
		.includes(recipient);
}

function collectRuleTargets(rules, excludedAddresses) {
	const result = [];
	const seen = new Set(excludedAddresses.filter(Boolean));
	for (const rule of rules) {
		for (const target of rule.targets) {
			if (seen.has(target)) continue;
			seen.add(target);
			result.push(target);
		}
	}
	return result;
}

export function resolveForwardTargets({
	to,
	forwardRules,
	forwardStatus,
	forwardEmail,
	plusAddress,
	allowGlobalFallback = true
}) {
	const recipient = normalizeEmail(to);
	if (!recipient) {
		return { mode: 'none', channel: 'none', targets: [] };
	}

	const activeRules = parseForwardRules(forwardRules).filter(r => r.enabled && r.targets.length > 0);

	const exactMatches = activeRules.filter(r => r.source === recipient);
	if (exactMatches.length > 0) {
		return {
			mode: 'rule',
			channel: exactMatches[0].channel || 'cloudflare',
			targets: collectRuleTargets(exactMatches, [recipient])
		};
	}

	if (plusAddress !== CLOSE) {
		const base = getBaseEmail(recipient);
		if (base && base !== recipient) {
			const baseMatches = activeRules.filter(r => r.source === base);
			if (baseMatches.length > 0) {
				return {
					mode: 'rule',
					channel: baseMatches[0].channel || 'cloudflare',
					targets: collectRuleTargets(baseMatches, [recipient, base])
				};
			}
		}
	}

	if (allowGlobalFallback && Number(forwardStatus) === OPEN && forwardEmail) {
		const targets = parseTargets(forwardEmail).filter(t => t !== recipient);
		if (targets.length > 0) {
			return { mode: 'global', channel: 'cloudflare', targets };
		}
	}

	return { mode: 'none', channel: 'none', targets: [] };
}

export async function forwardMessage(message, options) {
	const { mode, channel, targets } = resolveForwardTargets({
		...options,
		to: message.to
	});

	if (targets.length === 0) {
		return { mode, channel, targets: [], failed: [] };
	}

	const failed = [];
	if (channel === 'api') {
		if (typeof options.sendViaApi !== 'function') {
			console.error('通过发信 API 转发失败：未提供 sendViaApi 实现');
			return { mode, channel, targets, failed: [...targets] };
		}
		await Promise.all(targets.map(async (target) => {
			try {
				await options.sendViaApi(target);
			} catch (e) {
				console.error(`通过发信 API 转发邮箱 ${target} 失败：`, e);
				failed.push(target);
			}
		}));
		return { mode, channel, targets, failed };
	}

	await Promise.all(targets.map(async (target) => {
		try {
			await message.forward(target);
		} catch (e) {
			console.error(`转发邮箱 ${target} 失败：`, e);
			failed.push(target);
		}
	}));

	return { mode, channel, targets, failed };
}
