export type DirectoryEntry = { type: string; href?: string; doc?: string; docPath?: string; target?: string };
export type DirectoryPage = { path: string; entries: Record<string, DirectoryEntry>; page: number; pages: number };

export function directoryId(value: string): string {
	let hash = 14695981039346656037n;
	for (let i = 0; i < value.length; i++) {
		hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(i))) * 1099511628211n);
	}
	return hash.toString(16).padStart(16, '0');
}

export function resolveDirectory(current: string, target: string): string {
	if (!target || target === '~' || target === '~/home') return '~/home';
	const absolute = target.startsWith('~/');
	const parts = absolute ? ['~', 'home'] : current.split('/');
	const relative = absolute ? target.slice(2).replace(/^home(?:\/|$)/, '') : target;
	for (const part of relative.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (parts.length > 2) parts.pop();
		} else {
			parts.push(part);
		}
	}
	return parts.join('/');
}

export async function readDirectory(directory: string, page = 1): Promise<DirectoryPage | null> {
	const response = await fetch(`/terminal/${directoryId(directory)}/${page}.json`);
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`Directory request failed (${response.status})`);
	const result: DirectoryPage = await response.json();
	if (result.path !== directory) throw new Error('Directory response does not match the requested path');
	return result;
}

export async function readEntry(directory: string, name: string): Promise<DirectoryEntry | null> {
	const firstPage = await readDirectory(directory, 1);
	if (!firstPage) return null;
	if (firstPage.pages === 1) {
		return firstPage.entries[name] ?? firstPage.entries[`${name}/`] ?? null;
	}
	const bucket = directoryId(name).slice(0, 2);
	const response = await fetch(`/terminal/${directoryId(directory)}/lookup-${bucket}.json`);
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`Directory lookup failed (${response.status})`);
	const entries: Record<string, DirectoryEntry> = await response.json();
	return entries[name] ?? entries[`${name}/`] ?? null;
}
