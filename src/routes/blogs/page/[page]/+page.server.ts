import { error } from '@sveltejs/kit';
import { archivePage, listPosts, PAGE_SIZE } from '$lib/server/blog';

export const ssr = true;
export const prerender = true;
export const trailingSlash = 'always';

export function entries() {
	return Array.from({ length: Math.max(0, Math.ceil(listPosts().length / PAGE_SIZE) - 1) },
		(_, index) => ({ page: String(index + 2) }));
}

export function load({ params }) {
	if (!/^[1-9]\d*$/.test(params.page) || params.page === '1') error(404, 'Page not found');
	const data = archivePage(Number(params.page));
	if (!data) error(404, 'Page not found');
	return data;
}
