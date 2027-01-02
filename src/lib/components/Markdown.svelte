<script lang="ts">
	import { renderMarkdown } from '$lib/markdown';

	let { content, className = '' }: { content: string; className?: string } = $props();

	let html = $derived(renderMarkdown(content));
</script>

<div class="markdown-body {className}">{@html html}</div>

<style>
	.markdown-body {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.markdown-body :global(> :first-child) {
		margin-top: 0;
	}
	.markdown-body :global(> :last-child) {
		margin-bottom: 0;
	}
	.markdown-body :global(p) {
		margin: 0.5em 0;
	}
	.markdown-body :global(h1),
	.markdown-body :global(h2),
	.markdown-body :global(h3),
	.markdown-body :global(h4),
	.markdown-body :global(h5),
	.markdown-body :global(h6) {
		margin: 0.8em 0 0.35em;
		font-weight: 650;
		line-height: 1.25;
	}
	.markdown-body :global(h1) {
		font-size: 1.15em;
	}
	.markdown-body :global(h2) {
		font-size: 1.08em;
	}
	.markdown-body :global(h3) {
		font-size: 1em;
	}
	.markdown-body :global(h4),
	.markdown-body :global(h5),
	.markdown-body :global(h6) {
		font-size: 0.95em;
	}
	.markdown-body :global(ul),
	.markdown-body :global(ol) {
		margin: 0.45em 0;
		padding-left: 1.35em;
	}
	.markdown-body :global(ul) {
		list-style: disc;
	}
	.markdown-body :global(ol) {
		list-style: decimal;
	}
	.markdown-body :global(li) {
		margin: 0.2em 0;
	}
	.markdown-body :global(li > ul),
	.markdown-body :global(li > ol) {
		margin: 0.2em 0;
	}
	.markdown-body :global(a) {
		color: var(--accent);
		text-decoration: underline;
		text-underline-offset: 2px;
		word-break: break-word;
	}
	.markdown-body :global(strong) {
		font-weight: 650;
		color: var(--fg);
	}
	.markdown-body :global(em) {
		font-style: italic;
	}
	.markdown-body :global(del) {
		text-decoration: line-through;
		opacity: 0.75;
	}
	.markdown-body :global(code) {
		font-family: var(--font-mono);
		font-size: 0.86em;
		background: color-mix(in srgb, var(--fg) 8%, transparent);
		border-radius: 0.3rem;
		padding: 0.08em 0.3em;
	}
	.markdown-body :global(pre) {
		margin: 0.55em 0;
		padding: 0.55rem 0.65rem;
		border: 1px solid var(--line);
		border-radius: 0.55rem;
		background: var(--bg-elevated);
		overflow-x: auto;
		max-width: 100%;
		font-size: 0.8em;
		line-height: 1.45;
	}
	.markdown-body :global(pre code) {
		background: none;
		padding: 0;
		border-radius: 0;
		font-size: inherit;
	}
	.markdown-body :global(blockquote) {
		margin: 0.5em 0;
		padding-left: 0.7em;
		border-left: 3px solid color-mix(in srgb, var(--accent) 45%, transparent);
		color: var(--muted);
	}
	.markdown-body :global(hr) {
		margin: 0.7em 0;
		border: none;
		border-top: 1px solid var(--line);
	}
	.markdown-body :global(table) {
		display: block;
		width: max-content;
		max-width: 100%;
		overflow-x: auto;
		margin: 0.55em 0;
		border-collapse: collapse;
		font-size: 0.88em;
	}
	.markdown-body :global(th),
	.markdown-body :global(td) {
		border: 1px solid var(--line);
		padding: 0.3rem 0.5rem;
		text-align: left;
		vertical-align: top;
	}
	.markdown-body :global(th) {
		font-weight: 650;
		background: color-mix(in srgb, var(--surface-2) 65%, transparent);
	}
</style>
