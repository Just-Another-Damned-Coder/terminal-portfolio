import { error } from '@sveltejs/kit';
import { listPosts, loadPost } from '$lib/server/blog';

export const ssr = true;
export const prerender = true;
export const trailingSlash = 'always';

export function entries() {
	return listPosts().map(({ slug }) => ({ slug }));
}

export async function load({ params }) {
	const post = await loadPost(params.slug);
	if (!post) error(404, 'Blog post not found');
	return { post };
}
