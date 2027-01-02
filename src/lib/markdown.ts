import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({
	html: false,
	linkify: true,
	breaks: true,
	typographer: false
});

// Remote images in model output are disabled to avoid privacy leaks/tracking pixels.
markdown.disable('image');

const renderLinkOpen =
	markdown.renderer.rules.link_open ??
	((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
	const token = tokens[idx];
	const href = String(token.attrGet('href') ?? '');
	if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
		token.attrSet('target', '_blank');
		token.attrSet('rel', 'noopener noreferrer');
	}
	return renderLinkOpen(tokens, idx, options, env, self);
};

/** Render trusted assistant Markdown to sanitized HTML (raw HTML is escaped). */
export function renderMarkdown(source: string): string {
	return markdown.render(source ?? '');
}
