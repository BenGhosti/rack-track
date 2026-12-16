import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [tailwindcss(), sveltekit()],
	server: {
		port: 5173,
		strictPort: true
	},
	optimizeDeps: {
		// Pre-bundle client libraries (including the lazily loaded scanner) so Vite dev
		// does not trigger a dependency-optimizer reload in the middle of a flow.
		include: ['@lucide/svelte', '@zxing/browser', 'jsqr']
	}
});
