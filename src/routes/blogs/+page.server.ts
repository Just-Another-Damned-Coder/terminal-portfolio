import { archivePage } from '$lib/server/blog';

export const ssr = true;
export const prerender = true;
export const trailingSlash = 'always';

export function load() {
	return archivePage(1)!;
}
